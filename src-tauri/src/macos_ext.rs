use chrono::{DateTime, Datelike, Local, Timelike, Weekday};
use serde::Serialize;
use std::collections::hash_map::DefaultHasher;
use std::ffi::{c_char, c_void, CStr, CString};
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter};

#[repr(C)]
pub struct ObjCObject {
    _priv: [u8; 0],
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct Sel(*const c_void);
unsafe impl Send for Sel {}
unsafe impl Sync for Sel {}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct NSPoint {
    pub x: f64,
    pub y: f64,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct NSSize {
    pub width: f64,
    pub height: f64,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct NSRect {
    pub origin: NSPoint,
    pub size: NSSize,
}

#[link(name = "objc")]
#[link(name = "Foundation", kind = "framework")]
#[link(name = "AppKit", kind = "framework")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> *mut ObjCObject;
    fn sel_registerName(name: *const c_char) -> Sel;
    fn objc_msgSend();
    fn objc_allocateClassPair(
        superclass: *mut ObjCObject,
        name: *const c_char,
        extra_bytes: usize,
    ) -> *mut ObjCObject;
    fn class_addMethod(
        cls: *mut ObjCObject,
        name: Sel,
        imp: *const c_void,
        types: *const c_char,
    ) -> i8;
    fn objc_registerClassPair(cls: *mut ObjCObject);
    fn NSPerformService(item_name: *mut ObjCObject, pboard: *mut ObjCObject) -> i8;
}

unsafe fn cls(name: &str) -> *mut ObjCObject {
    let c = CString::new(name).unwrap();
    objc_getClass(c.as_ptr())
}

unsafe fn sel(name: &str) -> Sel {
    let c = CString::new(name).unwrap();
    sel_registerName(c.as_ptr())
}

unsafe fn nsstring(s: &str) -> *mut ObjCObject {
    let c = match CString::new(s) {
        Ok(v) => v,
        Err(_) => CString::new(s.replace('\0', "")).unwrap(),
    };
    let f: extern "C" fn(*mut ObjCObject, Sel, *const c_char) -> *mut ObjCObject =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(cls("NSString"), sel("stringWithUTF8String:"), c.as_ptr())
}

unsafe fn nsstring_to_rust(ns: *mut ObjCObject) -> String {
    if ns.is_null() {
        return String::new();
    }
    let f: extern "C" fn(*mut ObjCObject, Sel) -> *const c_char =
        std::mem::transmute(objc_msgSend as *const c_void);
    let ptr = f(ns, sel("UTF8String"));
    if ptr.is_null() {
        String::new()
    } else {
        CStr::from_ptr(ptr).to_string_lossy().to_string()
    }
}

unsafe fn nsurl_file(path: &str) -> *mut ObjCObject {
    let ns_path = nsstring(path);
    let f: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) -> *mut ObjCObject =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(cls("NSURL"), sel("fileURLWithPath:"), ns_path)
}

unsafe fn nsarray_single(obj: *mut ObjCObject) -> *mut ObjCObject {
    let f: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) -> *mut ObjCObject =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(cls("NSArray"), sel("arrayWithObject:"), obj)
}

unsafe fn resize_nsimage_16(img: *mut ObjCObject) -> *mut ObjCObject {
    if img.is_null() {
        return std::ptr::null_mut();
    }
    let copy_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
        std::mem::transmute(objc_msgSend as *const c_void);
    let copied = copy_fn(img, sel("copy"));
    if !copied.is_null() {
        let set_sz: extern "C" fn(*mut ObjCObject, Sel, NSSize) =
            std::mem::transmute(objc_msgSend as *const c_void);
        set_sz(
            copied,
            sel("setSize:"),
            NSSize {
                width: 16.0,
                height: 16.0,
            },
        );
    }
    copied
}

static SELECTED_MENU_TAG: AtomicIsize = AtomicIsize::new(0);

extern "C" fn handle_menu_item_click(_this: *mut ObjCObject, _cmd: Sel, sender: *mut ObjCObject) {
    unsafe {
        if !sender.is_null() {
            let tag_fn: extern "C" fn(*mut ObjCObject, Sel) -> isize =
                std::mem::transmute(objc_msgSend as *const c_void);
            let tag = tag_fn(sender, sel("tag"));
            SELECTED_MENU_TAG.store(tag, Ordering::SeqCst);
        }
    }
}

struct TargetPtr(*mut ObjCObject);
unsafe impl Send for TargetPtr {}
unsafe impl Sync for TargetPtr {}

static MENU_TARGET: OnceLock<TargetPtr> = OnceLock::new();
static SHARE_DELEGATE: OnceLock<TargetPtr> = OnceLock::new();
static SHARE_APP_HANDLE: OnceLock<Mutex<Option<AppHandle>>> = OnceLock::new();

fn store_share_app_handle(app: &AppHandle) {
    let lock = SHARE_APP_HANDLE.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = lock.lock() {
        *guard = Some(app.clone());
    }
}

extern "C" fn share_source_window(
    _this: *mut ObjCObject,
    _cmd: Sel,
    _srv: *mut ObjCObject,
    _items: *mut ObjCObject,
    _scope: *mut isize,
) -> *mut ObjCObject {
    unsafe {
        let f: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
            std::mem::transmute(objc_msgSend as *const c_void);
        let ns_app = f(cls("NSApplication"), sel("sharedApplication"));
        let win = f(ns_app, sel("keyWindow"));
        if !win.is_null() {
            return win;
        }
        f(ns_app, sel("mainWindow"))
    }
}

extern "C" fn share_did_share_items(
    _this: *mut ObjCObject,
    _cmd: Sel,
    srv: *mut ObjCObject,
    _items: *mut ObjCObject,
) {
    if let Some(lock) = SHARE_APP_HANDLE.get() {
        if let Ok(guard) = lock.lock() {
            if let Some(app) = guard.as_ref() {
                let _ = app.emit(
                    "native-context-action",
                    NativeContextActionPayload {
                        action: "refresh".to_string(),
                        path: String::new(),
                    },
                );
            }
        }
    }
    unsafe {
        if !srv.is_null() {
            let release_fn: extern "C" fn(*mut ObjCObject, Sel) =
                std::mem::transmute(objc_msgSend as *const c_void);
            release_fn(srv, sel("release"));
        }
    }
}

extern "C" fn share_did_fail_items(
    _this: *mut ObjCObject,
    _cmd: Sel,
    srv: *mut ObjCObject,
    _items: *mut ObjCObject,
    _err: *mut ObjCObject,
) {
    unsafe {
        if !srv.is_null() {
            let release_fn: extern "C" fn(*mut ObjCObject, Sel) =
                std::mem::transmute(objc_msgSend as *const c_void);
            release_fn(srv, sel("release"));
        }
    }
}

unsafe fn get_share_delegate() -> *mut ObjCObject {
    SHARE_DELEGATE
        .get_or_init(|| {
            let c_name = CString::new("NortonMacSharingDelegate").unwrap();
            let mut dcls = objc_getClass(c_name.as_ptr());
            if dcls.is_null() {
                dcls = objc_allocateClassPair(cls("NSObject"), c_name.as_ptr(), 0);
                let win_types = CString::new("@@:@@^q").unwrap();
                class_addMethod(
                    dcls,
                    sel("sharingService:sourceWindowForShareItems:sharingContentScope:"),
                    share_source_window as *const c_void,
                    win_types.as_ptr(),
                );
                let ok_types = CString::new("v@:@@").unwrap();
                class_addMethod(
                    dcls,
                    sel("sharingService:didShareItems:"),
                    share_did_share_items as *const c_void,
                    ok_types.as_ptr(),
                );
                let fail_types = CString::new("v@:@@@").unwrap();
                class_addMethod(
                    dcls,
                    sel("sharingService:didFailToShareItems:error:"),
                    share_did_fail_items as *const c_void,
                    fail_types.as_ptr(),
                );
                objc_registerClassPair(dcls);
            }
            let f: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                std::mem::transmute(objc_msgSend as *const c_void);
            TargetPtr(f(f(dcls, sel("alloc")), sel("init")))
        })
        .0
}

fn discover_shortcuts_quick_actions() -> Vec<String> {
    let mut out = Vec::new();
    let Ok(o) = Command::new("/usr/bin/shortcuts")
        .args(["list", "--action-type", "quick-action"])
        .output()
    else {
        return out;
    };
    if !o.status.success() {
        return out;
    }
    for line in String::from_utf8_lossy(&o.stdout).lines() {
        let trimmed = line.trim();
        if !trimmed.is_empty() && !out.contains(&trimmed.to_string()) {
            out.push(trimmed.to_string());
        }
    }
    out
}

/// Uses AppKit's `sharingServicesForItems:mask:` so that Editor / Action extensions
/// (com.apple.ui-services, e.g. "Crop & Convert Audio", Markup) are included like in Finder.
/// mask 1 = Share extensions, mask 4 = Editor/Action (Quick Action) extensions.
unsafe fn sharing_services_with_mask(items: *mut ObjCObject, mask: usize) -> Vec<*mut ObjCObject> {
    let sharing_cls = cls("NSSharingService");
    if sharing_cls.is_null() {
        return Vec::new();
    }
    let resp_fn: extern "C" fn(*mut ObjCObject, Sel, Sel) -> i8 =
        std::mem::transmute(objc_msgSend as *const c_void);
    let mask_sel = sel("sharingServicesForItems:mask:");
    let arr = if resp_fn(sharing_cls, sel("respondsToSelector:"), mask_sel) != 0 {
        let f: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject, usize) -> *mut ObjCObject =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(sharing_cls, mask_sel, items, mask)
    } else if mask == 1 {
        let f: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) -> *mut ObjCObject =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(sharing_cls, sel("sharingServicesForItems:"), items)
    } else {
        std::ptr::null_mut()
    };
    if arr.is_null() {
        return Vec::new();
    }
    let count_fn: extern "C" fn(*mut ObjCObject, Sel) -> usize =
        std::mem::transmute(objc_msgSend as *const c_void);
    let obj_at_fn: extern "C" fn(*mut ObjCObject, Sel, usize) -> *mut ObjCObject =
        std::mem::transmute(objc_msgSend as *const c_void);
    let retain_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
        std::mem::transmute(objc_msgSend as *const c_void);
    let n = count_fn(arr, sel("count"));
    (0..n)
        .map(|i| retain_fn(obj_at_fn(arr, sel("objectAtIndex:"), i), sel("retain")))
        .collect()
}

/// Reads enabled macOS Services (Automator / Shortcuts services shown in Finder context menu) from pbs.plist
fn discover_context_services() -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let Some(home) = dirs::home_dir() else { return out };
    let plist = home.join("Library/Preferences/pbs.plist");
    let Ok(o) = Command::new("/usr/bin/plutil")
        .args(["-convert", "json", "-o", "-"])
        .arg(&plist)
        .output()
    else {
        return out;
    };
    let Ok(json) = serde_json::from_slice::<serde_json::Value>(&o.stdout) else { return out };
    if let Some(status) = json.get("NSServicesStatus").and_then(|v| v.as_object()) {
        for (key, val) in status {
            let ctx_enabled = val
                .get("presentation_modes")
                .and_then(|p| p.get("ContextMenu"))
                .map(|c| c.as_i64() == Some(1) || c.as_bool() == Some(true))
                .unwrap_or(true);
            let enabled = val.get("enabled_context_menu").and_then(|v| v.as_bool()).unwrap_or(true);
            if !ctx_enabled || !enabled {
                continue;
            }
            let parts: Vec<&str> = key.split(" - ").collect();
            if parts.len() >= 3 {
                let title = parts[1..parts.len() - 1].join(" - ");
                if !title.is_empty() && !out.contains(&title) {
                    out.push(title);
                }
            }
        }
    }
    out.sort_by_key(|s| s.to_lowercase());
    out
}

unsafe fn get_menu_target() -> *mut ObjCObject {
    MENU_TARGET
        .get_or_init(|| {
            let c_name = CString::new("NortonMacNativeMenuTarget").unwrap();
            let mut target_cls = objc_getClass(c_name.as_ptr());
            if target_cls.is_null() {
                target_cls = objc_allocateClassPair(cls("NSObject"), c_name.as_ptr(), 0);
                let types = CString::new("v@:@").unwrap();
                class_addMethod(
                    target_cls,
                    sel("onMenuItem:"),
                    handle_menu_item_click as *const c_void,
                    types.as_ptr(),
                );
                objc_registerClassPair(target_cls);
            }
            let alloc_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                std::mem::transmute(objc_msgSend as *const c_void);
            let obj = alloc_fn(target_cls, sel("alloc"));
            let init_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                std::mem::transmute(objc_msgSend as *const c_void);
            TargetPtr(init_fn(obj, sel("init")))
        })
        .0
}

#[derive(Clone, Serialize)]
pub struct NativeContextActionPayload {
    pub action: String,
    pub path: String,
}

enum MenuAction {
    OpenDefault(String),
    OpenInPanel(String),
    OpenWithApp { file_path: String, app_path: String },
    RevealInFinder(String),
    SharingService(*mut ObjCObject),
    SharingPicker,
    RunWorkflow { file_path: String, workflow_path: String },
    RunShortcutQuickAction { file_path: String, shortcut_name: String },
    OpenExtensionSettings,
    PerformSystemService { file_path: String, service_name: String },
    RotateImage { file_path: String, degrees: u32 },
    ConvertImage { file_path: String, format: &'static str },
    CompressZip(String),
    OpenTerminalAt(String),
    CopyFileToClipboard(String),
    CopyPathString(String),
    FrontendEvent { action: &'static str, path: String },
    MoveToTrash(String),
}

unsafe fn new_nsmenu(title: &str) -> *mut ObjCObject {
    let alloc_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
        std::mem::transmute(objc_msgSend as *const c_void);
    let init_fn: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) -> *mut ObjCObject =
        std::mem::transmute(objc_msgSend as *const c_void);
    let set_auto: extern "C" fn(*mut ObjCObject, Sel, i8) =
        std::mem::transmute(objc_msgSend as *const c_void);
    let m = init_fn(alloc_fn(cls("NSMenu"), sel("alloc")), sel("initWithTitle:"), nsstring(title));
    set_auto(m, sel("setAutoenablesItems:"), 0);
    m
}

unsafe fn add_separator(menu: *mut ObjCObject) {
    let sep_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
        std::mem::transmute(objc_msgSend as *const c_void);
    let add_fn: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) =
        std::mem::transmute(objc_msgSend as *const c_void);
    let sep = sep_fn(cls("NSMenuItem"), sel("separatorItem"));
    add_fn(menu, sel("addItem:"), sep);
}

unsafe fn add_action_item(
    menu: *mut ObjCObject,
    title: &str,
    icon: *mut ObjCObject,
    target: *mut ObjCObject,
    actions: &mut Vec<MenuAction>,
    action: MenuAction,
) {
    actions.push(action);
    let tag = actions.len() as isize;

    let alloc_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
        std::mem::transmute(objc_msgSend as *const c_void);
    let init_fn: extern "C" fn(
        *mut ObjCObject,
        Sel,
        *mut ObjCObject,
        Sel,
        *mut ObjCObject,
    ) -> *mut ObjCObject = std::mem::transmute(objc_msgSend as *const c_void);

    let item = init_fn(
        alloc_fn(cls("NSMenuItem"), sel("alloc")),
        sel("initWithTitle:action:keyEquivalent:"),
        nsstring(title),
        sel("onMenuItem:"),
        nsstring(""),
    );

    let set_target: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) =
        std::mem::transmute(objc_msgSend as *const c_void);
    let set_tag: extern "C" fn(*mut ObjCObject, Sel, isize) =
        std::mem::transmute(objc_msgSend as *const c_void);
    let set_enabled: extern "C" fn(*mut ObjCObject, Sel, i8) =
        std::mem::transmute(objc_msgSend as *const c_void);

    set_target(item, sel("setTarget:"), target);
    set_tag(item, sel("setTag:"), tag);
    set_enabled(item, sel("setEnabled:"), 1);

    if !icon.is_null() {
        let set_img: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) =
            std::mem::transmute(objc_msgSend as *const c_void);
        set_img(item, sel("setImage:"), icon);
    }

    let add_fn: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) =
        std::mem::transmute(objc_msgSend as *const c_void);
    add_fn(menu, sel("addItem:"), item);
}

unsafe fn add_submenu_item(menu: *mut ObjCObject, title: &str, submenu: *mut ObjCObject) {
    let alloc_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
        std::mem::transmute(objc_msgSend as *const c_void);
    let init_fn: extern "C" fn(
        *mut ObjCObject,
        Sel,
        *mut ObjCObject,
        Sel,
        *mut ObjCObject,
    ) -> *mut ObjCObject = std::mem::transmute(objc_msgSend as *const c_void);
    let item = init_fn(
        alloc_fn(cls("NSMenuItem"), sel("alloc")),
        sel("initWithTitle:action:keyEquivalent:"),
        nsstring(title),
        Sel(std::ptr::null()),
        nsstring(""),
    );
    let set_sub: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) =
        std::mem::transmute(objc_msgSend as *const c_void);
    set_sub(item, sel("setSubmenu:"), submenu);
    let add_fn: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) =
        std::mem::transmute(objc_msgSend as *const c_void);
    add_fn(menu, sel("addItem:"), item);
}

fn discover_user_workflows() -> Vec<(String, PathBuf)> {
    let mut results = Vec::new();
    let mut dirs_to_scan = vec![
        PathBuf::from("/Library/Services"),
        PathBuf::from("/System/Library/Services"),
    ];
    if let Some(home) = dirs::home_dir() {
        dirs_to_scan.insert(0, home.join("Library/Services"));
    }
    for dir in dirs_to_scan {
        if let Ok(rd) = fs::read_dir(dir) {
            for entry in rd.flatten() {
                let p = entry.path();
                if p.extension().and_then(|e| e.to_str()) == Some("workflow") {
                    if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                        results.push((stem.to_string(), p));
                    }
                }
            }
        }
    }
    results.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
    results
}

fn is_image_ext(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase()
            .as_str(),
        "jpg" | "jpeg" | "png" | "webp" | "heic" | "tiff" | "tif" | "bmp" | "gif"
    )
}

pub fn show_native_context_menu(app: AppHandle, path: String) -> Result<(), String> {
    let is_local = !path.starts_with("ftp://")
        && !path.starts_with("ftps://")
        && !path.starts_with("sftp://")
        && !path.starts_with("archive://");

    let app_for_closure = app.clone();
    app.run_on_main_thread(move || unsafe {
        let pool_alloc: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
            std::mem::transmute(objc_msgSend as *const c_void);
        let pool_init: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
            std::mem::transmute(objc_msgSend as *const c_void);
        let pool_drain: extern "C" fn(*mut ObjCObject, Sel) =
            std::mem::transmute(objc_msgSend as *const c_void);
        let pool = pool_init(pool_alloc(cls("NSAutoreleasePool"), sel("alloc")), sel("init"));

        let target = get_menu_target();
        let menu = new_nsmenu("ContextMenu");
        let mut actions: Vec<MenuAction> = Vec::new();

        let p_obj = Path::new(&path);
        let is_dir = is_local && p_obj.is_dir();

        if is_local {
            let shared_ws_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                std::mem::transmute(objc_msgSend as *const c_void);
            let workspace = shared_ws_fn(cls("NSWorkspace"), sel("sharedWorkspace"));

            let icon_fn: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) -> *mut ObjCObject =
                std::mem::transmute(objc_msgSend as *const c_void);
            let raw_icon = icon_fn(workspace, sel("iconForFile:"), nsstring(&path));
            let file_icon = resize_nsimage_16(raw_icon);

            let file_url = nsurl_file(&path);
            let url_array = nsarray_single(file_url);

            if is_dir {
                add_action_item(
                    menu,
                    "Apri cartella",
                    file_icon,
                    target,
                    &mut actions,
                    MenuAction::OpenInPanel(path.clone()),
                );
            } else {
                add_action_item(
                    menu,
                    "Apri",
                    file_icon,
                    target,
                    &mut actions,
                    MenuAction::OpenDefault(path.clone()),
                );
            }

            // "Apri con ▸" submenu with all macOS registered apps + icons
            let urls_for_app_fn: extern "C" fn(
                *mut ObjCObject,
                Sel,
                *mut ObjCObject,
            ) -> *mut ObjCObject = std::mem::transmute(objc_msgSend as *const c_void);
            let app_urls = urls_for_app_fn(workspace, sel("URLsForApplicationsToOpenURL:"), file_url);
            if !app_urls.is_null() {
                let count_fn: extern "C" fn(*mut ObjCObject, Sel) -> usize =
                    std::mem::transmute(objc_msgSend as *const c_void);
                let obj_at_fn: extern "C" fn(*mut ObjCObject, Sel, usize) -> *mut ObjCObject =
                    std::mem::transmute(objc_msgSend as *const c_void);
                let path_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                    std::mem::transmute(objc_msgSend as *const c_void);

                let app_count = count_fn(app_urls, sel("count"));
                if app_count > 0 {
                    let open_with_menu = new_nsmenu("Apri con");
                    for idx in 0..app_count.min(25) {
                        let app_url = obj_at_fn(app_urls, sel("objectAtIndex:"), idx);
                        let app_ns_path = path_fn(app_url, sel("path"));
                        let app_path_str = nsstring_to_rust(app_ns_path);
                        if app_path_str.is_empty() {
                            continue;
                        }
                        let app_label = Path::new(&app_path_str)
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or("App")
                            .to_string();
                        let app_icon = resize_nsimage_16(icon_fn(workspace, sel("iconForFile:"), app_ns_path));
                        add_action_item(
                            open_with_menu,
                            &app_label,
                            app_icon,
                            target,
                            &mut actions,
                            MenuAction::OpenWithApp {
                                file_path: path.clone(),
                                app_path: app_path_str,
                            },
                        );
                    }
                    add_submenu_item(menu, "Apri con", open_with_menu);
                }
            }

            add_action_item(
                menu,
                "Mostra nel Finder",
                std::ptr::null_mut(),
                target,
                &mut actions,
                MenuAction::RevealInFinder(path.clone()),
            );

            add_action_item(
                menu,
                "Anteprima Quick Look (Spazio)",
                std::ptr::null_mut(),
                target,
                &mut actions,
                MenuAction::FrontendEvent {
                    action: "quicklook",
                    path: path.clone(),
                },
            );

            add_separator(menu);

            let title_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                std::mem::transmute(objc_msgSend as *const c_void);
            let img_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                std::mem::transmute(objc_msgSend as *const c_void);

            // Editor / Action extensions (Finder "Azioni rapide": Crop & Convert Audio, Markup, ...)
            let editor_services = sharing_services_with_mask(url_array, 6);
            let mut editor_count = 0usize;
            for srv in &editor_services {
                let t = nsstring_to_rust(title_fn(*srv, sel("title")));
                if t.is_empty() || t == "ShareSheet" {
                    continue;
                }
                let img = resize_nsimage_16(img_fn(*srv, sel("image")));
                add_action_item(
                    menu,
                    &format!("✦ {}", t),
                    img,
                    target,
                    &mut actions,
                    MenuAction::SharingService(*srv),
                );
                editor_count += 1;
            }
            if editor_count > 0 {
                add_separator(menu);
            }

            // "Condividi ▸" (all macOS Share extensions incl. third-party)
            let share_menu = new_nsmenu("Condividi");
            let share_services = sharing_services_with_mask(url_array, 1);
            for srv in &share_services {
                let t = nsstring_to_rust(title_fn(*srv, sel("title")));
                if t.is_empty() {
                    continue;
                }
                let img = resize_nsimage_16(img_fn(*srv, sel("image")));
                add_action_item(
                    share_menu,
                    &t,
                    img,
                    target,
                    &mut actions,
                    MenuAction::SharingService(*srv),
                );
            }
            if !share_services.is_empty() {
                add_separator(share_menu);
            }
            add_action_item(
                share_menu,
                "Altre estensioni di sistema…",
                std::ptr::null_mut(),
                target,
                &mut actions,
                MenuAction::SharingPicker,
            );
            add_submenu_item(menu, "Condividi", share_menu);

            // "Azioni Rapide e Servizi ▸" (Finder Quick Actions, Automator Services, sips, Terminal, Zip)
            let services_menu = new_nsmenu("Azioni Rapide e Servizi");
            for srv in &editor_services {
                let t = nsstring_to_rust(title_fn(*srv, sel("title")));
                if t.is_empty() || t == "ShareSheet" {
                    continue;
                }
                let img = resize_nsimage_16(img_fn(*srv, sel("image")));
                add_action_item(
                    services_menu,
                    &t,
                    img,
                    target,
                    &mut actions,
                    MenuAction::SharingService(*srv),
                );
            }
            let ctx_services = discover_context_services();
            if editor_count > 0 && !ctx_services.is_empty() {
                add_separator(services_menu);
            }
            for svc in ctx_services {
                add_action_item(
                    services_menu,
                    &svc,
                    std::ptr::null_mut(),
                    target,
                    &mut actions,
                    MenuAction::PerformSystemService {
                        file_path: path.clone(),
                        service_name: svc.clone(),
                    },
                );
            }
            add_separator(services_menu);
            if !is_dir && is_image_ext(p_obj) {
                add_action_item(
                    services_menu,
                    "Ruota a sinistra (90°)",
                    std::ptr::null_mut(),
                    target,
                    &mut actions,
                    MenuAction::RotateImage {
                        file_path: path.clone(),
                        degrees: 270,
                    },
                );
                add_action_item(
                    services_menu,
                    "Ruota a destra (90°)",
                    std::ptr::null_mut(),
                    target,
                    &mut actions,
                    MenuAction::RotateImage {
                        file_path: path.clone(),
                        degrees: 90,
                    },
                );
                add_action_item(
                    services_menu,
                    "Converti immagine in PNG",
                    std::ptr::null_mut(),
                    target,
                    &mut actions,
                    MenuAction::ConvertImage {
                        file_path: path.clone(),
                        format: "png",
                    },
                );
                add_action_item(
                    services_menu,
                    "Converti immagine in JPEG",
                    std::ptr::null_mut(),
                    target,
                    &mut actions,
                    MenuAction::ConvertImage {
                        file_path: path.clone(),
                        format: "jpeg",
                    },
                );
                add_separator(services_menu);
            }

            let base_name = p_obj
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("archivio");
            add_action_item(
                services_menu,
                &format!("Comprimi \"{}\" in .zip", base_name),
                std::ptr::null_mut(),
                target,
                &mut actions,
                MenuAction::CompressZip(path.clone()),
            );

            let term_dir = if is_dir {
                path.clone()
            } else {
                p_obj
                    .parent()
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_else(|| "/".to_string())
            };
            add_action_item(
                services_menu,
                "Nuovo Terminale nella cartella",
                std::ptr::null_mut(),
                target,
                &mut actions,
                MenuAction::OpenTerminalAt(term_dir.clone()),
            );
            add_action_item(
                services_menu,
                "Nuova scheda Terminale nella cartella (Servizio macOS)",
                std::ptr::null_mut(),
                target,
                &mut actions,
                MenuAction::PerformSystemService {
                    file_path: term_dir,
                    service_name: "New Terminal Tab at Folder".to_string(),
                },
            );

            let workflows = discover_user_workflows();
            if !workflows.is_empty() {
                add_separator(services_menu);
                for (wf_name, wf_path) in workflows {
                    add_action_item(
                        services_menu,
                        &format!("⚡ {}", wf_name),
                        std::ptr::null_mut(),
                        target,
                        &mut actions,
                        MenuAction::RunWorkflow {
                            file_path: path.clone(),
                            workflow_path: wf_path.to_string_lossy().to_string(),
                        },
                    );
                }
            }
            let quick_shortcuts = discover_shortcuts_quick_actions();
            if !quick_shortcuts.is_empty() {
                add_separator(services_menu);
                for sc_name in quick_shortcuts {
                    add_action_item(
                        services_menu,
                        &format!("⌘ {}", sc_name),
                        std::ptr::null_mut(),
                        target,
                        &mut actions,
                        MenuAction::RunShortcutQuickAction {
                            file_path: path.clone(),
                            shortcut_name: sc_name,
                        },
                    );
                }
            }
            add_separator(services_menu);
            add_action_item(
                services_menu,
                "Personalizza Estensioni di Sistema…",
                std::ptr::null_mut(),
                target,
                &mut actions,
                MenuAction::OpenExtensionSettings,
            );
            add_submenu_item(menu, "Azioni Rapide e Servizi", services_menu);

            add_separator(menu);

            add_action_item(
                menu,
                "Copia elemento negli Appunti macOS",
                std::ptr::null_mut(),
                target,
                &mut actions,
                MenuAction::CopyFileToClipboard(path.clone()),
            );
            add_action_item(
                menu,
                "Copia percorso",
                std::ptr::null_mut(),
                target,
                &mut actions,
                MenuAction::CopyPathString(path.clone()),
            );
        } else {
            add_action_item(
                menu,
                "Copia percorso / URL",
                std::ptr::null_mut(),
                target,
                &mut actions,
                MenuAction::CopyPathString(path.clone()),
            );
        }

        add_separator(menu);

        // Norton Commander integrated actions
        if !is_dir {
            add_action_item(
                menu,
                "Visualizza (F3)",
                std::ptr::null_mut(),
                target,
                &mut actions,
                MenuAction::FrontendEvent {
                    action: "view",
                    path: path.clone(),
                },
            );
            add_action_item(
                menu,
                "Modifica (F4)",
                std::ptr::null_mut(),
                target,
                &mut actions,
                MenuAction::FrontendEvent {
                    action: "edit",
                    path: path.clone(),
                },
            );
        }
        add_action_item(
            menu,
            "Copia nel pannello opposto (F5)",
            std::ptr::null_mut(),
            target,
            &mut actions,
            MenuAction::FrontendEvent {
                action: "copy",
                path: path.clone(),
            },
        );
        if !path.starts_with("archive://") {
            add_action_item(
                menu,
                "Rinomina / Sposta (F6)",
                std::ptr::null_mut(),
                target,
                &mut actions,
                MenuAction::FrontendEvent {
                    action: "move",
                    path: path.clone(),
                },
            );
            add_action_item(
                menu,
                "Duplica",
                std::ptr::null_mut(),
                target,
                &mut actions,
                MenuAction::FrontendEvent {
                    action: "duplicate",
                    path: path.clone(),
                },
            );
            add_separator(menu);
            if is_local {
                add_action_item(
                    menu,
                    "Sposta nel Cestino",
                    std::ptr::null_mut(),
                    target,
                    &mut actions,
                    MenuAction::MoveToTrash(path.clone()),
                );
            } else {
                add_action_item(
                    menu,
                    "Elimina (F8)",
                    std::ptr::null_mut(),
                    target,
                    &mut actions,
                    MenuAction::FrontendEvent {
                        action: "delete",
                        path: path.clone(),
                    },
                );
            }
        }

        // Reset tag and pop up native NSMenu at exact cursor screen position
        SELECTED_MENU_TAG.store(0, Ordering::SeqCst);
        let mouse_loc_fn: extern "C" fn(*mut ObjCObject, Sel) -> NSPoint =
            std::mem::transmute(objc_msgSend as *const c_void);
        let mouse_loc = mouse_loc_fn(cls("NSEvent"), sel("mouseLocation"));

        let popup_fn: extern "C" fn(
            *mut ObjCObject,
            Sel,
            *mut ObjCObject,
            NSPoint,
            *mut ObjCObject,
        ) -> i8 = std::mem::transmute(objc_msgSend as *const c_void);
        popup_fn(
            menu,
            sel("popUpMenuPositioningItem:atLocation:inView:"),
            std::ptr::null_mut(),
            mouse_loc,
            std::ptr::null_mut(),
        );

        let chosen_tag = SELECTED_MENU_TAG.swap(0, Ordering::SeqCst);
        if chosen_tag > 0 && (chosen_tag as usize) <= actions.len() {
            let chosen = actions.swap_remove((chosen_tag as usize) - 1);
            execute_menu_action(&app_for_closure, chosen, &path, mouse_loc);
        }

        pool_drain(pool, sel("drain"));
    })
    .map_err(|e| format!("Failed to display native macOS menu: {}", e))
}

unsafe fn execute_menu_action(
    app: &AppHandle,
    action: MenuAction,
    original_path: &str,
    mouse_loc: NSPoint,
) {
    match action {
        MenuAction::OpenDefault(p) => {
            let _ = Command::new("open").arg(&p).spawn();
        }
        MenuAction::OpenInPanel(p) => {
            let _ = app.emit(
                "native-context-action",
                NativeContextActionPayload {
                    action: "open_dir".to_string(),
                    path: p,
                },
            );
        }
        MenuAction::OpenWithApp {
            file_path,
            app_path,
        } => {
            let _ = Command::new("open")
                .arg("-a")
                .arg(&app_path)
                .arg(&file_path)
                .spawn();
        }
        MenuAction::RevealInFinder(p) => {
            let shared_ws_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                std::mem::transmute(objc_msgSend as *const c_void);
            let ws = shared_ws_fn(cls("NSWorkspace"), sel("sharedWorkspace"));
            let url_arr = nsarray_single(nsurl_file(&p));
            let reveal_fn: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) =
                std::mem::transmute(objc_msgSend as *const c_void);
            reveal_fn(ws, sel("activateFileViewerSelectingURLs:"), url_arr);
        }
        MenuAction::SharingService(srv) => {
            store_share_app_handle(app);
            let url_arr = nsarray_single(nsurl_file(original_path));
            let retain_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                std::mem::transmute(objc_msgSend as *const c_void);
            retain_fn(srv, sel("retain"));
            let set_del: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) =
                std::mem::transmute(objc_msgSend as *const c_void);
            set_del(srv, sel("setDelegate:"), get_share_delegate());
            let perform_fn: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) =
                std::mem::transmute(objc_msgSend as *const c_void);
            perform_fn(srv, sel("performWithItems:"), url_arr);
        }
        MenuAction::SharingPicker => {
            let picker_cls = cls("NSSharingServicePicker");
            if !picker_cls.is_null() {
                let alloc_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                    std::mem::transmute(objc_msgSend as *const c_void);
                let init_fn: extern "C" fn(
                    *mut ObjCObject,
                    Sel,
                    *mut ObjCObject,
                ) -> *mut ObjCObject = std::mem::transmute(objc_msgSend as *const c_void);
                let url_arr = nsarray_single(nsurl_file(original_path));
                let picker = init_fn(alloc_fn(picker_cls, sel("alloc")), sel("initWithItems:"), url_arr);

                let shared_app_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                    std::mem::transmute(objc_msgSend as *const c_void);
                let ns_app = shared_app_fn(cls("NSApplication"), sel("sharedApplication"));
                let key_win_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                    std::mem::transmute(objc_msgSend as *const c_void);
                let win = key_win_fn(ns_app, sel("keyWindow"));
                if !win.is_null() {
                    let content_view_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                        std::mem::transmute(objc_msgSend as *const c_void);
                    let view = content_view_fn(win, sel("contentView"));
                    if !view.is_null() {
                        let from_screen_fn: extern "C" fn(
                            *mut ObjCObject,
                            Sel,
                            NSPoint,
                        ) -> NSPoint = std::mem::transmute(objc_msgSend as *const c_void);
                        let win_pt =
                            from_screen_fn(win, sel("convertPointFromScreen:"), mouse_loc);
                        let conv_pt_fn: extern "C" fn(
                            *mut ObjCObject,
                            Sel,
                            NSPoint,
                            *mut ObjCObject,
                        ) -> NSPoint = std::mem::transmute(objc_msgSend as *const c_void);
                        let view_pt =
                            conv_pt_fn(view, sel("convertPoint:fromView:"), win_pt, std::ptr::null_mut());
                        let rect = NSRect {
                            origin: view_pt,
                            size: NSSize {
                                width: 2.0,
                                height: 2.0,
                            },
                        };
                        let show_fn: extern "C" fn(
                            *mut ObjCObject,
                            Sel,
                            NSRect,
                            *mut ObjCObject,
                            usize,
                        ) = std::mem::transmute(objc_msgSend as *const c_void);
                        show_fn(
                            picker,
                            sel("showRelativeToRect:ofView:preferredEdge:"),
                            rect,
                            view,
                            1,
                        );
                    }
                }
            }
        }
        MenuAction::RunWorkflow {
            file_path,
            workflow_path,
        } => {
            let app_c = app.clone();
            std::thread::spawn(move || {
                let _ = Command::new("/usr/bin/automator")
                    .arg("-i")
                    .arg(&file_path)
                    .arg(&workflow_path)
                    .status();
                let _ = app_c.emit(
                    "native-context-action",
                    NativeContextActionPayload {
                        action: "refresh".to_string(),
                        path: file_path,
                    },
                );
            });
        }
        MenuAction::RunShortcutQuickAction {
            file_path,
            shortcut_name,
        } => {
            let app_c = app.clone();
            std::thread::spawn(move || {
                let _ = Command::new("/usr/bin/shortcuts")
                    .arg("run")
                    .arg(&shortcut_name)
                    .arg("-i")
                    .arg(&file_path)
                    .status();
                let _ = app_c.emit(
                    "native-context-action",
                    NativeContextActionPayload {
                        action: "refresh".to_string(),
                        path: file_path,
                    },
                );
            });
        }
        MenuAction::OpenExtensionSettings => {
            let _ = Command::new("open")
                .arg("x-apple.systempreferences:com.apple.ExtensionsPreferences")
                .spawn();
        }
        MenuAction::PerformSystemService {
            file_path,
            service_name,
        } => {
            let pb_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                std::mem::transmute(objc_msgSend as *const c_void);
            let pboard = pb_fn(cls("NSPasteboard"), sel("pasteboardWithUniqueName"));
            if !pboard.is_null() {
                let clear_fn: extern "C" fn(*mut ObjCObject, Sel) -> isize =
                    std::mem::transmute(objc_msgSend as *const c_void);
                clear_fn(pboard, sel("clearContents"));
                let url_arr = nsarray_single(nsurl_file(&file_path));
                let write_fn: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) -> i8 =
                    std::mem::transmute(objc_msgSend as *const c_void);
                write_fn(pboard, sel("writeObjects:"), url_arr);
                let ok = NSPerformService(nsstring(&service_name), pboard);
                if ok == 0 && service_name.contains("Terminal") {
                    let _ = Command::new("open")
                        .arg("-a")
                        .arg("Terminal")
                        .arg(&file_path)
                        .spawn();
                }
            }
        }
        MenuAction::RotateImage { file_path, degrees } => {
            let app_c = app.clone();
            std::thread::spawn(move || {
                let _ = Command::new("/usr/bin/sips")
                    .arg("-r")
                    .arg(degrees.to_string())
                    .arg(&file_path)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
                let _ = app_c.emit(
                    "native-context-action",
                    NativeContextActionPayload {
                        action: "refresh".to_string(),
                        path: file_path,
                    },
                );
            });
        }
        MenuAction::ConvertImage { file_path, format } => {
            let app_c = app.clone();
            std::thread::spawn(move || {
                let src = PathBuf::from(&file_path);
                let ext = if format == "jpeg" { "jpg" } else { format };
                let out = src.with_extension(ext);
                let out_path = if out == src {
                    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("image");
                    src.with_file_name(format!("{}_converted.{}", stem, ext))
                } else {
                    out
                };
                let _ = Command::new("/usr/bin/sips")
                    .arg("-s")
                    .arg("format")
                    .arg(format)
                    .arg(&src)
                    .arg("--out")
                    .arg(&out_path)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
                let _ = app_c.emit(
                    "native-context-action",
                    NativeContextActionPayload {
                        action: "refresh".to_string(),
                        path: out_path.to_string_lossy().to_string(),
                    },
                );
            });
        }
        MenuAction::CompressZip(p) => {
            let app_c = app.clone();
            std::thread::spawn(move || {
                let src = PathBuf::from(&p);
                let parent = src.parent().unwrap_or_else(|| Path::new("/"));
                let stem = src.file_name().and_then(|s| s.to_str()).unwrap_or("archive");
                let mut zip_out = parent.join(format!("{}.zip", stem));
                let mut counter = 2;
                while zip_out.exists() {
                    zip_out = parent.join(format!("{} {}.zip", stem, counter));
                    counter += 1;
                }
                let _ = crate::archive_vfs::create_zip_archive(&[src], &zip_out);
                let _ = app_c.emit(
                    "native-context-action",
                    NativeContextActionPayload {
                        action: "refresh".to_string(),
                        path: zip_out.to_string_lossy().to_string(),
                    },
                );
            });
        }
        MenuAction::OpenTerminalAt(dir) => {
            let _ = Command::new("open").arg("-a").arg("Terminal").arg(&dir).spawn();
        }
        MenuAction::CopyFileToClipboard(p) => {
            let pb_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                std::mem::transmute(objc_msgSend as *const c_void);
            let pboard = pb_fn(cls("NSPasteboard"), sel("generalPasteboard"));
            if !pboard.is_null() {
                let clear_fn: extern "C" fn(*mut ObjCObject, Sel) -> isize =
                    std::mem::transmute(objc_msgSend as *const c_void);
                clear_fn(pboard, sel("clearContents"));
                let url_arr = nsarray_single(nsurl_file(&p));
                let write_fn: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) -> i8 =
                    std::mem::transmute(objc_msgSend as *const c_void);
                write_fn(pboard, sel("writeObjects:"), url_arr);
            }
        }
        MenuAction::CopyPathString(p) => {
            let pb_fn: extern "C" fn(*mut ObjCObject, Sel) -> *mut ObjCObject =
                std::mem::transmute(objc_msgSend as *const c_void);
            let pboard = pb_fn(cls("NSPasteboard"), sel("generalPasteboard"));
            if !pboard.is_null() {
                let clear_fn: extern "C" fn(*mut ObjCObject, Sel) -> isize =
                    std::mem::transmute(objc_msgSend as *const c_void);
                clear_fn(pboard, sel("clearContents"));
                let str_arr = nsarray_single(nsstring(&p));
                let write_fn: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) -> i8 =
                    std::mem::transmute(objc_msgSend as *const c_void);
                write_fn(pboard, sel("writeObjects:"), str_arr);
            }
        }
        MenuAction::FrontendEvent { action, path } => {
            let _ = app.emit(
                "native-context-action",
                NativeContextActionPayload {
                    action: action.to_string(),
                    path,
                },
            );
        }
        MenuAction::MoveToTrash(p) => {
            let app_c = app.clone();
            std::thread::spawn(move || {
                if trash::delete(&p).is_ok() {
                    let _ = app_c.emit(
                        "native-context-action",
                        NativeContextActionPayload {
                            action: "refresh".to_string(),
                            path: p,
                        },
                    );
                }
            });
        }
    }
}

pub fn get_finder_tags(path: &Path) -> Vec<String> {
    unsafe {
        let file_url = nsurl_file(&path.to_string_lossy());
        if file_url.is_null() {
            return Vec::new();
        }
        let mut val: *mut ObjCObject = std::ptr::null_mut();
        let mut err: *mut ObjCObject = std::ptr::null_mut();
        let get_res: extern "C" fn(
            *mut ObjCObject,
            Sel,
            *mut *mut ObjCObject,
            *mut ObjCObject,
            *mut *mut ObjCObject,
        ) -> i8 = std::mem::transmute(objc_msgSend as *const c_void);
        let ok = get_res(
            file_url,
            sel("getResourceValue:forKey:error:"),
            &mut val,
            nsstring("NSURLTagNamesKey"),
            &mut err,
        );
        if ok == 0 || val.is_null() {
            return Vec::new();
        }
        let count_fn: extern "C" fn(*mut ObjCObject, Sel) -> usize =
            std::mem::transmute(objc_msgSend as *const c_void);
        let obj_at_fn: extern "C" fn(*mut ObjCObject, Sel, usize) -> *mut ObjCObject =
            std::mem::transmute(objc_msgSend as *const c_void);
        let n = count_fn(val, sel("count"));
        let mut tags = Vec::with_capacity(n);
        for i in 0..n {
            let s = nsstring_to_rust(obj_at_fn(val, sel("objectAtIndex:"), i));
            if !s.is_empty() {
                tags.push(s);
            }
        }
        tags
    }
}

pub fn set_finder_tags(path: &Path, tags: &[String]) -> Result<(), String> {
    unsafe {
        let file_url = nsurl_file(&path.to_string_lossy());
        if file_url.is_null() {
            return Err("Percorso file non valido".to_string());
        }
        let mut_arr_fn: extern "C" fn(*mut ObjCObject, Sel, usize) -> *mut ObjCObject =
            std::mem::transmute(objc_msgSend as *const c_void);
        let add_obj_fn: extern "C" fn(*mut ObjCObject, Sel, *mut ObjCObject) =
            std::mem::transmute(objc_msgSend as *const c_void);
        let arr = mut_arr_fn(cls("NSMutableArray"), sel("arrayWithCapacity:"), tags.len());
        for t in tags {
            let trimmed = t.trim();
            if !trimmed.is_empty() {
                add_obj_fn(arr, sel("addObject:"), nsstring(trimmed));
            }
        }
        let mut err: *mut ObjCObject = std::ptr::null_mut();
        let set_res: extern "C" fn(
            *mut ObjCObject,
            Sel,
            *mut ObjCObject,
            *mut ObjCObject,
            *mut *mut ObjCObject,
        ) -> i8 = std::mem::transmute(objc_msgSend as *const c_void);
        let ok = set_res(
            file_url,
            sel("setResourceValue:forKey:error:"),
            arr,
            nsstring("NSURLTagNamesKey"),
            &mut err,
        );
        if ok == 0 {
            return Err("Impossibile aggiornare i tag del Finder".to_string());
        }
        Ok(())
    }
}

pub fn generate_ql_thumbnail(path: &Path, mtime_secs: u64) -> Option<PathBuf> {
    let cache_root = std::env::temp_dir().join("nortonmac_qlcache");
    let _ = fs::create_dir_all(&cache_root);

    let mut hasher = DefaultHasher::new();
    path.to_string_lossy().hash(&mut hasher);
    mtime_secs.hash(&mut hasher);
    let slot_dir = cache_root.join(format!("{:016x}", hasher.finish()));

    let file_name = path.file_name()?.to_str()?;
    let expected_png = slot_dir.join(format!("{}.png", file_name));
    if expected_png.is_file() {
        return Some(expected_png);
    }

    let _ = fs::create_dir_all(&slot_dir);
    let mut child = Command::new("/usr/bin/qlmanage")
        .arg("-t")
        .arg("-s")
        .arg("512")
        .arg("-o")
        .arg(&slot_dir)
        .arg(path)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if start.elapsed() > Duration::from_millis(2200) {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => break,
        }
    }

    if expected_png.is_file() {
        return Some(expected_png);
    }
    if let Ok(rd) = fs::read_dir(&slot_dir) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) == Some("png") {
                return Some(p);
            }
        }
    }
    None
}

pub fn read_spotlight_dimensions_and_duration(path: &Path) -> (Option<String>, Option<String>) {
    let mut dims: Option<String> = None;
    let mut duration: Option<String> = None;

    if let Ok(out) = Command::new("/usr/bin/mdls")
        .arg("-name")
        .arg("kMDItemPixelWidth")
        .arg("-name")
        .arg("kMDItemPixelHeight")
        .arg("-name")
        .arg("kMDItemDurationSeconds")
        .arg(path)
        .output()
    {
        let text = String::from_utf8_lossy(&out.stdout);
        let mut pw: Option<u64> = None;
        let mut ph: Option<u64> = None;
        let mut dur_sec: Option<f64> = None;

        for line in text.lines() {
            if let Some((k, v)) = line.split_once('=') {
                let key = k.trim();
                let val = v.trim();
                if val == "(null)" {
                    continue;
                }
                if key == "kMDItemPixelWidth" {
                    pw = val.parse::<u64>().ok();
                } else if key == "kMDItemPixelHeight" {
                    ph = val.parse::<u64>().ok();
                } else if key == "kMDItemDurationSeconds" {
                    dur_sec = val.parse::<f64>().ok();
                }
            }
        }
        if let (Some(w), Some(h)) = (pw, ph) {
            if w > 0 && h > 0 {
                dims = Some(format!("{}×{}", w, h));
            }
        }
        if let Some(sec) = dur_sec {
            if sec > 0.0 {
                let total = sec.round() as u64;
                let mins = total / 60;
                let secs = total % 60;
                if mins >= 60 {
                    duration = Some(format!("{}:{:02}:{:02}", mins / 60, mins % 60, secs));
                } else {
                    duration = Some(format!("{:02}:{:02}", mins, secs));
                }
            }
        }
    }

    // Fallback for unindexed images via sips
    if dims.is_none() && is_image_ext(path) {
        if let Ok(out) = Command::new("/usr/bin/sips")
            .arg("-g")
            .arg("pixelWidth")
            .arg("-g")
            .arg("pixelHeight")
            .arg(path)
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            let mut pw: Option<u64> = None;
            let mut ph: Option<u64> = None;
            for line in text.lines() {
                let trimmed = line.trim();
                if let Some(v) = trimmed.strip_prefix("pixelWidth:") {
                    pw = v.trim().parse::<u64>().ok();
                } else if let Some(v) = trimmed.strip_prefix("pixelHeight:") {
                    ph = v.trim().parse::<u64>().ok();
                }
            }
            if let (Some(w), Some(h)) = (pw, ph) {
                if w > 0 && h > 0 {
                    dims = Some(format!("{}×{}", w, h));
                }
            }
        }
    }

    (dims, duration)
}

pub fn format_italian_finder_datetime(st: SystemTime) -> String {
    let dt: DateTime<Local> = st.into();
    let weekday = match dt.weekday() {
        Weekday::Mon => "Lunedì",
        Weekday::Tue => "Martedì",
        Weekday::Wed => "Mercoledì",
        Weekday::Thu => "Giovedì",
        Weekday::Fri => "Venerdì",
        Weekday::Sat => "Sabato",
        Weekday::Sun => "Domenica",
    };
    let month = match dt.month() {
        1 => "gennaio",
        2 => "febbraio",
        3 => "marzo",
        4 => "aprile",
        5 => "maggio",
        6 => "giugno",
        7 => "luglio",
        8 => "agosto",
        9 => "settembre",
        10 => "ottobre",
        11 => "novembre",
        12 => "dicembre",
        _ => "",
    };
    format!(
        "{} {} {} {} alle ore {:02}:{:02}",
        weekday,
        dt.day(),
        month,
        dt.year(),
        dt.hour(),
        dt.minute()
    )
}
