use crate::archive_vfs::{
    calculate_archive_subpath_size, count_archive_subpath_files_and_bytes, create_targz_archive,
    create_zip_archive, extract_archive_file_to_bytes,
    extract_selected_from_archive_with_progress, list_archive, parse_archive_url,
};
use crate::local_fs::{
    calculate_local_item_size, copy_recursive_with_progress, count_local_files_and_bytes,
    get_all_volumes, list_local_directory, make_unique_duplicate_name,
};
use crate::models::{
    DirectoryListing, FilePreview, FinderPreviewInfo, HexLine, ShellOutput, SiteConfig,
    TransferProgress, VolumeInfo,
};
use crate::remote_fs::{
    calculate_ftp_item_size, calculate_sftp_item_size, create_ftp_directory,
    create_sftp_directory, delete_ftp_items_recursive, delete_sftp_items_recursive,
    download_ftp_file, download_ftp_items_to_local_with_progress, download_sftp_file,
    download_sftp_items_to_local_with_progress, duplicate_ftp_items_with_progress,
    duplicate_sftp_items_with_progress, list_ftp_directory, list_sftp_directory, parse_remote_url,
    rename_ftp_item, rename_sftp_item, upload_ftp_file, upload_local_items_to_ftp_with_progress,
    upload_local_items_to_sftp_with_progress, upload_sftp_file, verify_and_prepare_site,
    RemoteManager,
};
use crate::site_manager::{delete_site, load_sites, save_site};
use crate::stream_server::StreamServer;
use base64::prelude::*;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

pub struct AppState {
    pub remote_manager: Arc<RemoteManager>,
    pub stream_server: Arc<StreamServer>,
}

fn is_ftp_proto(proto: &str) -> bool {
    proto == "ftp" || proto == "ftps"
}

async fn run_remote_blocking<T, F>(timeout_secs: u64, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    match tokio::time::timeout(
        Duration::from_secs(timeout_secs),
        tokio::task::spawn_blocking(f),
    )
    .await
    {
        Ok(Ok(res)) => res,
        Ok(Err(join_err)) => Err(format!("Errore task di rete: {}", join_err)),
        Err(_) => Err(format!(
            "Timeout operazione remota ({}s): il server non risponde o la connessione dati passiva è bloccata.",
            timeout_secs
        )),
    }
}

#[tauri::command]
pub fn get_home_directory() -> String {
    dirs::home_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| "/".to_string())
}

#[tauri::command]
pub fn get_volumes() -> Vec<VolumeInfo> {
    get_all_volumes()
}

#[tauri::command]
pub async fn list_directory(
    path: String,
    show_hidden: bool,
    state: State<'_, AppState>,
) -> Result<DirectoryListing, String> {
    if let Some((archive_path, subpath)) = parse_archive_url(&path) {
        return list_archive(&archive_path, &subpath);
    }

    if let Some((proto, site_id, remote_path)) = parse_remote_url(&path) {
        if let Some(site) = state.remote_manager.get_site(&site_id) {
            return run_remote_blocking(20, move || {
                if is_ftp_proto(&proto) {
                    list_ftp_directory(&site, &remote_path, show_hidden)
                } else {
                    list_sftp_directory(&site, &remote_path, show_hidden)
                }
            })
            .await;
        } else {
            return Err(format!("Sessione remota '{}' non trovata. Riconnettiti con F9.", site_id));
        }
    }

    list_local_directory(&path, show_hidden)
}

fn detect_media_type(filename: &str, bytes: &[u8]) -> (Option<String>, Option<String>) {
    let lower = filename.to_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or("");

    // Check PDF
    if ext == "pdf" || bytes.starts_with(b"%PDF-") {
        return (Some("pdf".to_string()), Some("application/pdf".to_string()));
    }

    // Images
    match ext {
        "png" => return (Some("image".to_string()), Some("image/png".to_string())),
        "jpg" | "jpeg" => return (Some("image".to_string()), Some("image/jpeg".to_string())),
        "gif" => return (Some("image".to_string()), Some("image/gif".to_string())),
        "webp" => return (Some("image".to_string()), Some("image/webp".to_string())),
        "svg" => return (Some("image".to_string()), Some("image/svg+xml".to_string())),
        "bmp" => return (Some("image".to_string()), Some("image/bmp".to_string())),
        "ico" => return (Some("image".to_string()), Some("image/x-icon".to_string())),
        "tiff" | "tif" => return (Some("image".to_string()), Some("image/tiff".to_string())),
        "avif" => return (Some("image".to_string()), Some("image/avif".to_string())),
        _ => {}
    }

    // Audio
    match ext {
        "mp3" => return (Some("audio".to_string()), Some("audio/mpeg".to_string())),
        "wav" => return (Some("audio".to_string()), Some("audio/wav".to_string())),
        "ogg" | "oga" => return (Some("audio".to_string()), Some("audio/ogg".to_string())),
        "m4a" => return (Some("audio".to_string()), Some("audio/mp4".to_string())),
        "aac" => return (Some("audio".to_string()), Some("audio/aac".to_string())),
        "flac" => return (Some("audio".to_string()), Some("audio/flac".to_string())),
        "aiff" | "aif" => return (Some("audio".to_string()), Some("audio/aiff".to_string())),
        _ => {}
    }

    // Video
    match ext {
        "mp4" => return (Some("video".to_string()), Some("video/mp4".to_string())),
        "webm" => return (Some("video".to_string()), Some("video/webm".to_string())),
        "mov" => return (Some("video".to_string()), Some("video/quicktime".to_string())),
        "m4v" => return (Some("video".to_string()), Some("video/x-m4v".to_string())),
        "ogv" => return (Some("video".to_string()), Some("video/ogg".to_string())),
        _ => {}
    }

    // Magic bytes fallback
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return (Some("image".to_string()), Some("image/png".to_string()));
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return (Some("image".to_string()), Some("image/jpeg".to_string()));
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return (Some("image".to_string()), Some("image/gif".to_string()));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return (Some("image".to_string()), Some("image/webp".to_string()));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return (Some("audio".to_string()), Some("audio/wav".to_string()));
    }
    if bytes.starts_with(b"fLaC") {
        return (Some("audio".to_string()), Some("audio/flac".to_string()));
    }
    if bytes.starts_with(b"OggS") {
        return (Some("audio".to_string()), Some("audio/ogg".to_string()));
    }
    if bytes.starts_with(b"ID3") {
        return (Some("audio".to_string()), Some("audio/mpeg".to_string()));
    }

    (None, None)
}

fn decode_utf8_chunk(slice: &[u8], has_more: bool) -> Option<String> {
    if slice.is_empty() {
        return Some(String::new());
    }
    match std::str::from_utf8(slice) {
        Ok(s) => Some(s.to_string()),
        Err(err) => {
            let valid_up_to = err.valid_up_to();
            // If truncation cut a multi-byte UTF-8 char right at the end of the chunk (1..=3 bytes)
            if has_more && err.error_len().is_none() && slice.len().saturating_sub(valid_up_to) <= 3 {
                return std::str::from_utf8(&slice[..valid_up_to]).ok().map(|s| s.to_string());
            }
            // If mostly valid UTF-8 text (e.g. log file with occasional non-UTF8 bytes or mid-char seek offset)
            if valid_up_to > 64 || !slice.iter().take(512).any(|&b| b == 0) {
                // Trim up to 3 leading continuation bytes if we seeked into the middle of a UTF-8 sequence
                let start_trim = slice
                    .iter()
                    .take(3)
                    .take_while(|&&b| (b & 0b1100_0000) == 0b1000_0000)
                    .count();
                let sub = &slice[start_trim..];
                let end_trim = if has_more {
                    match std::str::from_utf8(sub) {
                        Ok(s) => return Some(s.to_string()),
                        Err(e2) if e2.error_len().is_none() => e2.valid_up_to(),
                        _ => sub.len(),
                    }
                } else {
                    sub.len()
                };
                return Some(String::from_utf8_lossy(&sub[..end_trim]).to_string());
            }
            None
        }
    }
}

fn build_hex_lines(slice: &[u8], base_offset: u64) -> Vec<HexLine> {
    let mut hex_lines = Vec::with_capacity((slice.len() + 15) / 16);
    for (chunk_idx, chunk) in slice.chunks(16).enumerate() {
        let abs_off = base_offset.saturating_add((chunk_idx as u64) * 16);
        let offset = if abs_off > 0xFFFF_FFFF {
            format!("{:010X}", abs_off)
        } else {
            format!("{:08X}", abs_off)
        };
        let mut hex_parts = Vec::with_capacity(17);
        let mut ascii_parts = String::with_capacity(16);

        for (i, &b) in chunk.iter().enumerate() {
            hex_parts.push(format!("{:02X}", b));
            if i == 7 {
                hex_parts.push(" ".to_string());
            }
            if (32..=126).contains(&b) {
                ascii_parts.push(b as char);
            } else {
                ascii_parts.push('.');
            }
        }

        hex_lines.push(HexLine {
            offset,
            hex_bytes: hex_parts.join(" "),
            ascii: ascii_parts,
        });
    }
    hex_lines
}

fn describe_file_kind(filename: &str, is_dir: bool, media_type: Option<&str>) -> String {
    if is_dir {
        return "Cartella".to_string();
    }
    let ext = filename
        .rsplit_once('.')
        .map(|(_, e)| e.to_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "jpg" | "jpeg" => "Immagine JPEG".to_string(),
        "png" => "Immagine PNG".to_string(),
        "gif" => "Immagine GIF".to_string(),
        "webp" => "Immagine WebP".to_string(),
        "svg" => "Immagine SVG".to_string(),
        "heic" | "heif" => "Immagine HEIF".to_string(),
        "tif" | "tiff" => "Immagine TIFF".to_string(),
        "bmp" => "Immagine BMP".to_string(),
        "ico" => "Icona".to_string(),
        "avif" => "Immagine AVIF".to_string(),
        "pdf" => "Documento PDF".to_string(),
        "mp3" => "Audio MP3".to_string(),
        "wav" => "Audio WAV".to_string(),
        "flac" => "Audio FLAC".to_string(),
        "m4a" => "Audio Apple MPEG-4".to_string(),
        "aac" => "Audio AAC".to_string(),
        "ogg" | "oga" => "Audio Ogg".to_string(),
        "aif" | "aiff" => "Audio AIFF".to_string(),
        "mp4" | "m4v" => "Filmato MPEG-4".to_string(),
        "mov" => "Filmato QuickTime".to_string(),
        "webm" => "Filmato WebM".to_string(),
        "zip" => "Archivio ZIP".to_string(),
        "gz" | "tgz" => "Archivio GZIP".to_string(),
        "tar" => "Archivio TAR".to_string(),
        "dmg" => "Immagine Disco macOS".to_string(),
        "app" => "Applicazione macOS".to_string(),
        "rs" => "Sorgente Rust".to_string(),
        "ts" | "tsx" => "Sorgente TypeScript".to_string(),
        "js" | "jsx" | "mjs" => "Sorgente JavaScript".to_string(),
        "py" => "Script Python".to_string(),
        "json" => "Documento JSON".to_string(),
        "md" => "Documento Markdown".to_string(),
        "html" | "htm" => "Documento HTML".to_string(),
        "css" => "Foglio di stile CSS".to_string(),
        "sh" | "zsh" | "bash" => "Script Shell".to_string(),
        "toml" | "yaml" | "yml" => "File di configurazione".to_string(),
        "txt" | "log" => "Documento di testo".to_string(),
        _ => match media_type {
            Some("image") => "Immagine".to_string(),
            Some("audio") => "File Audio".to_string(),
            Some("video") => "File Video".to_string(),
            Some("pdf") => "Documento PDF".to_string(),
            _ if !ext.is_empty() => format!("Documento {}", ext.to_uppercase()),
            _ => "Documento".to_string(),
        },
    }
}

#[tauri::command]
pub async fn read_file_preview(
    path: String,
    hex_mode: bool,
    offset: Option<u64>,
    chunk_limit: Option<usize>,
    state: State<'_, AppState>,
) -> Result<FilePreview, String> {
    let default_limit = if hex_mode { 64 * 1024 } else { 256 * 1024 };
    let limit = chunk_limit.unwrap_or(default_limit).clamp(4096, 2 * 1024 * 1024);
    let requested_offset = offset.unwrap_or(0);

    // Local filesystem fast-path: O(1) memory windowed seek + HTTP 206 streaming for large media/files
    if parse_archive_url(&path).is_none() && parse_remote_url(&path).is_none() {
        let stream_srv = state.stream_server.clone();
        return tokio::task::spawn_blocking(move || {
            let p = Path::new(&path);
            let fname = p
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("file")
                .to_string();

            let mut file = File::open(p).map_err(|e| format!("Failed to open file: {}", e))?;
            let meta = file
                .metadata()
                .map_err(|e| format!("Failed to read metadata: {}", e))?;
            let total_size = meta.len();
            let mtime_secs = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);

            let mut header = vec![0u8; (total_size.min(4096)) as usize];
            if !header.is_empty() {
                let n = file.read(&mut header).unwrap_or(0);
                header.truncate(n);
            }

            let (media_type, mime_type) = detect_media_type(&fname, &header);
            let is_pdf = media_type.as_deref() == Some("pdf");
            let is_svg = fname.to_lowercase().ends_with(".svg");

            let stream_url = if media_type.is_some() {
                Some(stream_srv.url_for_path(p, mtime_secs))
            } else {
                None
            };

            let start_offset = if total_size == 0 {
                0
            } else {
                requested_offset.min(total_size.saturating_sub(1))
            };
            let start_offset = if hex_mode {
                start_offset & !0xF
            } else {
                start_offset
            };

            let to_read = ((total_size.saturating_sub(start_offset)).min(limit as u64)) as usize;
            let mut chunk = vec![0u8; to_read];
            if to_read > 0 {
                file.seek(SeekFrom::Start(start_offset))
                    .map_err(|e| format!("Failed to seek file: {}", e))?;
                let mut read_total = 0usize;
                while read_total < to_read {
                    let n = file
                        .read(&mut chunk[read_total..])
                        .map_err(|e| format!("Failed to read chunk: {}", e))?;
                    if n == 0 {
                        break;
                    }
                    read_total += n;
                }
                chunk.truncate(read_total);
            }

            let has_more = start_offset.saturating_add(chunk.len() as u64) < total_size;
            let is_truncated = start_offset > 0 || has_more;

            let is_binary = if is_pdf || (media_type.is_some() && !is_svg) {
                true
            } else {
                header.iter().take(1024).any(|&b| b == 0)
            };

            let text_content = if (!is_binary || is_svg) && !hex_mode {
                decode_utf8_chunk(&chunk, has_more)
            } else {
                None
            };

            let hex_slice_len = chunk.len().min(64 * 1024);
            let hex_lines = build_hex_lines(&chunk[..hex_slice_len], start_offset);

            let encoding = if let Some(ref mtype) = media_type {
                let mime = mime_type.as_deref().unwrap_or("unknown");
                match mtype.as_str() {
                    "image" => format!("Image ({})", mime),
                    "audio" => format!("Audio ({})", mime),
                    "video" => format!("Video ({})", mime),
                    "pdf" => "PDF Document".to_string(),
                    _ => mime.to_string(),
                }
            } else if is_binary {
                "Binary (Hex)".to_string()
            } else {
                "UTF-8".to_string()
            };

            Ok(FilePreview {
                path,
                filename: fname,
                size: total_size,
                is_binary,
                is_pdf,
                media_type,
                mime_type,
                media_data_base64: None,
                pdf_data_base64: None,
                stream_url,
                text_content,
                hex_lines,
                encoding,
                offset: start_offset,
                chunk_size: chunk.len(),
                has_more,
                is_truncated,
            })
        })
        .await
        .map_err(|e| format!("Preview task error: {}", e))?;
    }

    // Virtual Archive / Remote FTP/SFTP preview
    let (filename, bytes) = if let Some((archive_path, subpath)) = parse_archive_url(&path) {
        let fname = Path::new(&subpath)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("preview")
            .to_string();
        let b = extract_archive_file_to_bytes(&archive_path, &subpath)?;
        (fname, b)
    } else if let Some((proto, site_id, remote_path)) = parse_remote_url(&path) {
        let fname = Path::new(&remote_path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("remote_file")
            .to_string();
        let site = state
            .remote_manager
            .get_site(&site_id)
            .ok_or_else(|| "Remote site not found".to_string())?;
        let b = run_remote_blocking(30, move || {
            if is_ftp_proto(&proto) {
                download_ftp_file(&site, &remote_path)
            } else {
                download_sftp_file(&site, &remote_path)
            }
        })
        .await?;
        (fname, b)
    } else {
        unreachable!()
    };

    let total_size = bytes.len() as u64;
    let (media_type, mime_type) = detect_media_type(&filename, &bytes);
    let is_pdf = media_type.as_deref() == Some("pdf");

    let media_data_base64 = if media_type.is_some() && bytes.len() <= 100 * 1024 * 1024 {
        Some(BASE64_STANDARD.encode(&bytes))
    } else {
        None
    };

    let pdf_data_base64 = if is_pdf {
        media_data_base64.clone()
    } else {
        None
    };

    let start_offset = if total_size == 0 {
        0
    } else {
        requested_offset.min(total_size.saturating_sub(1))
    };
    let start_idx = start_offset as usize;
    let end_idx = (start_idx + limit).min(bytes.len());
    let slice = &bytes[start_idx..end_idx];
    let has_more = (end_idx as u64) < total_size;
    let is_truncated = start_offset > 0 || has_more;

    let is_svg = filename.to_lowercase().ends_with(".svg");
    let is_binary = if is_pdf || (media_type.is_some() && !is_svg) {
        true
    } else {
        bytes.iter().take(1024).any(|&b| b == 0)
    };

    let text_content = if (!is_binary || is_svg) && !hex_mode {
        decode_utf8_chunk(slice, has_more)
    } else {
        None
    };

    let hex_slice = &slice[..slice.len().min(64 * 1024)];
    let hex_lines = build_hex_lines(hex_slice, start_offset);

    let encoding = if let Some(ref mtype) = media_type {
        let mime = mime_type.as_deref().unwrap_or("unknown");
        match mtype.as_str() {
            "image" => format!("Image ({})", mime),
            "audio" => format!("Audio ({})", mime),
            "video" => format!("Video ({})", mime),
            "pdf" => "PDF Document".to_string(),
            _ => mime.to_string(),
        }
    } else if is_binary {
        "Binary (Hex)".to_string()
    } else {
        "UTF-8".to_string()
    };

    Ok(FilePreview {
        path,
        filename,
        size: total_size,
        is_binary,
        is_pdf,
        media_type,
        mime_type,
        media_data_base64,
        pdf_data_base64,
        stream_url: None,
        text_content,
        hex_lines,
        encoding,
        offset: start_offset,
        chunk_size: slice.len(),
        has_more,
        is_truncated,
    })
}

#[tauri::command]
pub async fn get_finder_preview(
    path: String,
    state: State<'_, AppState>,
) -> Result<FinderPreviewInfo, String> {
    if parse_archive_url(&path).is_some() || parse_remote_url(&path).is_some() {
        let name = item_display_label(&path);
        let is_dir = path.ends_with('/');
        let (mtype, _) = detect_media_type(&name, &[]);
        let kind_label = describe_file_kind(&name, is_dir, mtype.as_deref());
        return Ok(FinderPreviewInfo {
            path,
            name,
            kind_label,
            size: 0,
            is_dir,
            is_local: false,
            created: "-".to_string(),
            modified: "-".to_string(),
            last_opened: "-".to_string(),
            dimensions: None,
            duration: None,
            tags: Vec::new(),
            thumbnail_url: None,
            stream_url: None,
            media_type: mtype,
            text_snippet: None,
            item_count: None,
            permissions: "-".to_string(),
        });
    }

    let stream_srv = state.stream_server.clone();
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&path);
        let meta = fs::symlink_metadata(p)
            .map_err(|e| format!("Impossibile leggere metadati per '{}': {}", path, e))?;
        let is_dir = meta.is_dir();
        let size = meta.len();
        let name = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&path)
            .to_string();

        let mtime_secs = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let created = meta
            .created()
            .map(crate::macos_ext::format_italian_finder_datetime)
            .unwrap_or_else(|_| "-".to_string());
        let modified = meta
            .modified()
            .map(crate::macos_ext::format_italian_finder_datetime)
            .unwrap_or_else(|_| "-".to_string());
        let last_opened = meta
            .accessed()
            .map(crate::macos_ext::format_italian_finder_datetime)
            .unwrap_or_else(|_| "-".to_string());

        let permissions =
            crate::local_fs::format_posix_permissions(meta.permissions().mode(), is_dir);
        let tags = crate::macos_ext::get_finder_tags(p);

        if is_dir {
            let item_count = fs::read_dir(p)
                .ok()
                .map(|rd| rd.take(5000).count());
            return Ok(FinderPreviewInfo {
                path,
                name,
                kind_label: "Cartella".to_string(),
                size,
                is_dir: true,
                is_local: true,
                created,
                modified,
                last_opened,
                dimensions: None,
                duration: None,
                tags,
                thumbnail_url: None,
                stream_url: None,
                media_type: None,
                text_snippet: None,
                item_count,
                permissions,
            });
        }

        let mut header = vec![0u8; (size.min(4096)) as usize];
        if !header.is_empty() {
            if let Ok(mut f) = File::open(p) {
                let n = f.read(&mut header).unwrap_or(0);
                header.truncate(n);
            }
        }

        let (detected_media, _) = detect_media_type(&name, &header);
        let ext = name
            .rsplit_once('.')
            .map(|(_, e)| e.to_lowercase())
            .unwrap_or_default();

        let is_browser_img = matches!(
            ext.as_str(),
            "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "ico" | "avif"
        );
        let is_binary = header.iter().take(1024).any(|&b| b == 0);

        let stream_url = Some(stream_srv.url_for_path(p, mtime_secs));
        let mut thumbnail_url: Option<String> = None;
        let mut dimensions: Option<String> = None;
        let mut duration: Option<String> = None;
        let mut text_snippet: Option<String> = None;
        let mut effective_media = detected_media.clone();

        if is_browser_img {
            thumbnail_url = stream_url.clone();
            let (d, dur) = crate::macos_ext::read_spotlight_dimensions_and_duration(p);
            dimensions = d;
            duration = dur;
        } else if !is_binary
            && detected_media.is_none()
            && !matches!(ext.as_str(), "pdf" | "docx" | "xlsx" | "pptx" | "pages" | "numbers" | "key" | "zip" | "tar" | "gz" | "dmg")
        {
            effective_media = Some("text".to_string());
            text_snippet = decode_utf8_chunk(&header, size > header.len() as u64);
        } else {
            let (d, dur) = crate::macos_ext::read_spotlight_dimensions_and_duration(p);
            dimensions = d;
            duration = dur;
            if let Some(ql_png) = crate::macos_ext::generate_ql_thumbnail(p, mtime_secs) {
                thumbnail_url = Some(stream_srv.url_for_path(&ql_png, mtime_secs));
            }
        }

        let kind_label = describe_file_kind(&name, false, effective_media.as_deref());

        Ok(FinderPreviewInfo {
            path,
            name,
            kind_label,
            size,
            is_dir: false,
            is_local: true,
            created,
            modified,
            last_opened,
            dimensions,
            duration,
            tags,
            thumbnail_url,
            stream_url,
            media_type: effective_media,
            text_snippet,
            item_count: None,
            permissions,
        })
    })
    .await
    .map_err(|e| format!("Finder preview error: {}", e))?
}

#[tauri::command]
pub fn show_context_menu(path: String, app: AppHandle) -> Result<(), String> {
    crate::macos_ext::show_native_context_menu(app, path)
}

#[tauri::command]
pub async fn rotate_image_file(path: String, degrees: u32) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let status = Command::new("/usr/bin/sips")
            .arg("-r")
            .arg(degrees.to_string())
            .arg(&path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("Errore rotazione immagine: {}", e))?;
        if !status.success() {
            return Err("Impossibile ruotare questo formato di immagine.".to_string());
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn set_finder_tags(path: String, tags: Vec<String>) -> Result<(), String> {
    crate::macos_ext::set_finder_tags(Path::new(&path), &tags)
}

#[tauri::command]
pub async fn save_file_content(
    path: String,
    content: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if let Some((proto, site_id, remote_path)) = parse_remote_url(&path) {
        let site = state
            .remote_manager
            .get_site(&site_id)
            .ok_or_else(|| "Remote site not found".to_string())?;
        let bytes = content.into_bytes();
        run_remote_blocking(30, move || {
            if is_ftp_proto(&proto) {
                upload_ftp_file(&site, &remote_path, &bytes)
            } else {
                upload_sftp_file(&site, &remote_path, &bytes)
            }
        })
        .await?;
        return Ok(());
    }

    if path.starts_with("archive://") {
        return Err("Direct editing inside archives is read-only. Please extract first.".to_string());
    }

    fs::write(&path, content).map_err(|e| format!("Failed to save file: {}", e))?;
    Ok(())
}

#[tauri::command]
pub fn open_file_native(path: String) -> Result<(), String> {
    if path.starts_with("archive://")
        || path.starts_with("sftp://")
        || path.starts_with("ftp://")
        || path.starts_with("ftps://")
    {
        return Err("Cannot directly open virtual/remote file in external app. Please view (F3) or copy (F5) locally first.".to_string());
    }

    Command::new("open")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("Failed to open {}: {}", path, e))?;
    Ok(())
}

#[tauri::command]
pub async fn create_directory(
    parent_path: String,
    name: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if parent_path.starts_with("archive://") {
        return Err("Cannot create directory inside virtual archive".to_string());
    }

    if let Some((proto, site_id, remote_path)) = parse_remote_url(&parent_path) {
        let site = state
            .remote_manager
            .get_site(&site_id)
            .ok_or_else(|| "Remote site not found".to_string())?;
        let full_remote = if remote_path == "/" {
            format!("/{}", name)
        } else {
            format!("{}/{}", remote_path.trim_end_matches('/'), name)
        };
        run_remote_blocking(15, move || {
            if is_ftp_proto(&proto) {
                create_ftp_directory(&site, &full_remote)
            } else {
                create_sftp_directory(&site, &full_remote)
            }
        })
        .await?;
        return Ok(());
    }

    let target = Path::new(&parent_path).join(&name);
    fs::create_dir_all(&target).map_err(|e| format!("Failed to create directory: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn delete_items(
    paths: Vec<String>,
    permanent: bool,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if paths.is_empty() {
        return Ok(());
    }

    if paths.iter().any(|p| p.starts_with("archive://")) {
        return Err(
            "Gli archivi compressi sono in sola lettura: impossibile eliminare elementi dall'interno di un archivio."
                .to_string(),
        );
    }

    // Group remote deletions by (protocol, site_id) so a single FTP/SFTP session recursively deletes all selected items & subdirectories
    let mut remote_batches: Vec<(String, String, Vec<String>)> = Vec::new();
    let mut local_paths: Vec<String> = Vec::new();

    for p in paths {
        if let Some((proto, site_id, remote_path)) = parse_remote_url(&p) {
            if let Some(batch) = remote_batches
                .iter_mut()
                .find(|(pr, sid, _)| pr == &proto && sid == &site_id)
            {
                batch.2.push(remote_path);
            } else {
                remote_batches.push((proto, site_id, vec![remote_path]));
            }
        } else {
            local_paths.push(p);
        }
    }

    for (proto, site_id, remote_paths) in remote_batches {
        let site = state
            .remote_manager
            .get_site(&site_id)
            .ok_or_else(|| format!("Sessione remota '{}' non trovata. Riconnettiti con F9.", site_id))?;
        run_remote_blocking(180, move || {
            if is_ftp_proto(&proto) {
                delete_ftp_items_recursive(&site, &remote_paths)
            } else {
                delete_sftp_items_recursive(&site, &remote_paths)
            }
        })
        .await?;
    }

    for p in local_paths {
        if permanent {
            let path_obj = Path::new(&p);
            if path_obj.is_dir() {
                fs::remove_dir_all(path_obj)
                    .map_err(|e| format!("Failed to delete directory {}: {}", p, e))?;
            } else {
                fs::remove_file(path_obj)
                    .map_err(|e| format!("Failed to delete file {}: {}", p, e))?;
            }
        } else {
            trash::delete(Path::new(&p)).map_err(|e| format!("Failed to trash {}: {}", p, e))?;
        }
    }
    Ok(())
}

struct ProgressReporter {
    app: AppHandle,
    operation: String,
    total_files: usize,
    total_bytes: u64,
    files_done: usize,
    bytes_done: u64,
    last_emit: Instant,
}

impl ProgressReporter {
    fn new(app: AppHandle, operation: &str, total_files: usize, total_bytes: u64) -> Self {
        Self {
            app,
            operation: operation.to_string(),
            total_files: total_files.max(1),
            total_bytes,
            files_done: 0,
            bytes_done: 0,
            last_emit: Instant::now()
                .checked_sub(Duration::from_secs(1))
                .unwrap_or_else(Instant::now),
        }
    }

    fn compute_percent(&self) -> f64 {
        if self.total_bytes > 0 {
            ((self.bytes_done as f64 / self.total_bytes as f64) * 100.0).clamp(0.0, 100.0)
        } else if self.total_files > 0 {
            ((self.files_done as f64 / self.total_files as f64) * 100.0).clamp(0.0, 100.0)
        } else {
            100.0
        }
    }

    fn emit(&mut self, current_file: &str, force: bool) {
        if !force && self.last_emit.elapsed() < Duration::from_millis(35) {
            return;
        }
        self.last_emit = Instant::now();
        let payload = TransferProgress {
            operation: self.operation.clone(),
            current_file: current_file.to_string(),
            files_done: self.files_done.min(self.total_files),
            total_files: self.total_files,
            bytes_done: if self.total_bytes > 0 {
                self.bytes_done.min(self.total_bytes)
            } else {
                self.bytes_done
            },
            total_bytes: self.total_bytes,
            percent: self.compute_percent(),
        };
        let _ = self.app.emit("transfer-progress", &payload);
    }

    fn emit_complete(&mut self, last_file: &str) {
        self.files_done = self.total_files;
        if self.total_bytes > 0 {
            self.bytes_done = self.total_bytes;
        }
        let payload = TransferProgress {
            operation: self.operation.clone(),
            current_file: last_file.to_string(),
            files_done: self.total_files,
            total_files: self.total_files,
            bytes_done: self.bytes_done,
            total_bytes: self.total_bytes,
            percent: 100.0,
        };
        let _ = self.app.emit("transfer-progress", &payload);
    }
}

fn item_display_label(src: &str) -> String {
    if let Some((_, subpath)) = parse_archive_url(src) {
        return Path::new(subpath.trim_matches('/'))
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("archive_item")
            .to_string();
    }
    if let Some((_, _, remote_path)) = parse_remote_url(src) {
        return Path::new(remote_path.trim_matches('/'))
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("remote_item")
            .to_string();
    }
    Path::new(src)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(src)
        .to_string()
}

fn emit_remote_progress(
    app: &AppHandle,
    operation: &str,
    cur: &str,
    b_done: u64,
    b_total: u64,
    f_done: usize,
    f_total: usize,
    last_emit: &mut Instant,
    force: bool,
) {
    if !force && last_emit.elapsed() < Duration::from_millis(35) {
        return;
    }
    *last_emit = Instant::now();
    let pct = if b_total > 0 {
        ((b_done as f64 / b_total as f64) * 100.0).clamp(0.0, 100.0)
    } else if f_total > 0 {
        ((f_done as f64 / f_total as f64) * 100.0).clamp(0.0, 100.0)
    } else {
        100.0
    };
    let _ = app.emit(
        "transfer-progress",
        &TransferProgress {
            operation: operation.to_string(),
            current_file: cur.to_string(),
            files_done: f_done.min(f_total.max(1)),
            total_files: f_total.max(1),
            bytes_done: b_done,
            total_bytes: b_total,
            percent: pct,
        },
    );
}

#[tauri::command]
pub async fn copy_items(
    sources: Vec<String>,
    dest_dir: String,
    _overwrite: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if sources.is_empty() {
        return Ok(());
    }

    if dest_dir.starts_with("archive://") {
        return Err(
            "Gli archivi compressi sono in sola lettura: seleziona una cartella locale o remota nell'altro pannello come destinazione per l'estrazione."
                .to_string(),
        );
    }

    let remote_dest_info = parse_remote_url(&dest_dir);
    let has_remote_src = sources.iter().any(|s| parse_remote_url(s).is_some());

    // CASE 1: Local & Archive -> Local directory (supports extracting files AND subdirectories from .zip/.tar.gz)
    if remote_dest_info.is_none() && !has_remote_src {
        let app_clone = app.clone();
        return tokio::task::spawn_blocking(move || {
            let dest_path = PathBuf::from(&dest_dir);

            let mut total_files = 0usize;
            let mut total_bytes = 0u64;
            for src in &sources {
                if let Some((archive_path, subpath)) = parse_archive_url(src) {
                    let (f, b) = count_archive_subpath_files_and_bytes(&archive_path, &subpath)
                        .unwrap_or((1, 0));
                    total_files += f.max(1);
                    total_bytes = total_bytes.saturating_add(b);
                } else {
                    let p = PathBuf::from(src);
                    if p.exists() || fs::symlink_metadata(&p).is_ok() {
                        let (f, b) = count_local_files_and_bytes(&p);
                        total_files += f.max(1);
                        total_bytes = total_bytes.saturating_add(b);
                    }
                }
            }

            let first_label = item_display_label(&sources[0]);
            let mut reporter = ProgressReporter::new(app_clone, "copy", total_files, total_bytes);
            reporter.emit(&first_label, true);

            let mut last_label = first_label;

            for src in sources {
                if let Some((archive_path, subpath)) = parse_archive_url(&src) {
                    let label = item_display_label(&src);
                    last_label = label.clone();
                    reporter.emit(&label, true);

                    let mut extracted_files = 0usize;
                    extract_selected_from_archive_with_progress(
                        &archive_path,
                        &subpath,
                        &dest_path,
                        &mut |name, delta, file_done| {
                            last_label = name.to_string();
                            reporter.bytes_done = reporter.bytes_done.saturating_add(delta);
                            if file_done {
                                extracted_files += 1;
                                reporter.files_done += 1;
                            }
                            reporter.emit(name, file_done);
                        },
                    )?;

                    if extracted_files == 0 {
                        reporter.files_done += 1;
                        reporter.emit(&label, true);
                    }
                    continue;
                }

                let src_path = PathBuf::from(&src);
                if !src_path.exists() && fs::symlink_metadata(&src_path).is_err() {
                    continue;
                }

                let file_name = src_path
                    .file_name()
                    .ok_or_else(|| "Invalid source file name".to_string())?;
                let target = dest_path.join(file_name);

                let mut files_in_this_item = 0usize;
                copy_recursive_with_progress(&src_path, &target, &mut |name, delta, file_done| {
                    last_label = name.to_string();
                    reporter.bytes_done = reporter.bytes_done.saturating_add(delta);
                    if file_done {
                        files_in_this_item += 1;
                        reporter.files_done += 1;
                    }
                    reporter.emit(name, file_done);
                })
                .map_err(|e| format!("Copy failed: {}", e))?;

                if files_in_this_item == 0 {
                    // Empty top-level directory
                    reporter.files_done += 1;
                    reporter.emit(&last_label, true);
                }
            }

            reporter.emit_complete(&last_label);
            Ok(())
        })
        .await
        .map_err(|e| format!("Task join error: {}", e))?;
    }

    // CASE 2: Destination is a Remote Server (FTP / FTPS / SFTP)
    // Supports uploading Local files & directories, Archive (.zip/.tar.gz) files & subdirectories, and Remote items!
    if let Some((dest_proto, dest_site_id, dest_remote_path)) = remote_dest_info {
        let dest_site = state
            .remote_manager
            .get_site(&dest_site_id)
            .ok_or_else(|| format!("Sessione remota '{}' non trovata. Riconnettiti con F9.", dest_site_id))?;

        let mut remote_source_sites: HashMap<String, SiteConfig> = HashMap::new();
        for src in &sources {
            if let Some((_, src_sid, _)) = parse_remote_url(src) {
                if !remote_source_sites.contains_key(&src_sid) {
                    let s = state
                        .remote_manager
                        .get_site(&src_sid)
                        .ok_or_else(|| format!("Sessione remota sorgente '{}' non trovata.", src_sid))?;
                    remote_source_sites.insert(src_sid, s);
                }
            }
        }

        let app_clone = app.clone();
        return run_remote_blocking(600, move || {
            let needs_staging = sources
                .iter()
                .any(|s| parse_archive_url(s).is_some() || parse_remote_url(s).is_some());

            let staging_dir = if needs_staging {
                let ts = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_nanos())
                    .unwrap_or(0);
                let dir = std::env::temp_dir()
                    .join(format!("nortonmac_stage_{}_{}", std::process::id(), ts));
                fs::create_dir_all(&dir)
                    .map_err(|e| format!("Impossibile creare cartella temporanea di estrazione: {}", e))?;
                Some(dir)
            } else {
                None
            };

            let mut last_emit = Instant::now()
                .checked_sub(Duration::from_secs(1))
                .unwrap_or_else(Instant::now);
            let mut last_file = item_display_label(&sources[0]);

            let upload_result: Result<(), String> = (|| {
                let mut local_upload_sources: Vec<PathBuf> = Vec::new();

                for (idx, src) in sources.iter().enumerate() {
                    if let Some((archive_path, subpath)) = parse_archive_url(src) {
                        let stage_base = staging_dir.as_ref().unwrap().join(format!("item_{}", idx));
                        fs::create_dir_all(&stage_base).map_err(|e| e.to_string())?;
                        let (_, est_bytes) =
                            count_archive_subpath_files_and_bytes(&archive_path, &subpath)
                                .unwrap_or((1, 0));
                        let mut extracted_bytes = 0u64;
                        extract_selected_from_archive_with_progress(
                            &archive_path,
                            &subpath,
                            &stage_base,
                            &mut |name, delta, file_done| {
                                last_file = name.to_string();
                                extracted_bytes = extracted_bytes.saturating_add(delta);
                                emit_remote_progress(
                                    &app_clone,
                                    "copy",
                                    name,
                                    extracted_bytes / 2,
                                    est_bytes.max(1),
                                    0,
                                    sources.len().max(1),
                                    &mut last_emit,
                                    file_done,
                                );
                            },
                        )?;
                        if let Ok(rd) = fs::read_dir(&stage_base) {
                            for entry in rd.flatten() {
                                local_upload_sources.push(entry.path());
                            }
                        }
                    } else if let Some((src_proto, src_sid, src_rpath)) = parse_remote_url(src) {
                        let stage_base = staging_dir.as_ref().unwrap().join(format!("item_{}", idx));
                        fs::create_dir_all(&stage_base).map_err(|e| e.to_string())?;
                        let src_site = remote_source_sites
                            .get(&src_sid)
                            .ok_or_else(|| "Sito sorgente non trovato".to_string())?;
                        let single_vec = vec![src_rpath];
                        let mut dl_cb =
                            |cur: &str, b_done: u64, b_total: u64, f_done: usize, f_total: usize, force: bool| {
                                last_file = cur.to_string();
                                emit_remote_progress(
                                    &app_clone,
                                    "copy",
                                    cur,
                                    b_done / 2,
                                    b_total.max(1),
                                    f_done,
                                    f_total,
                                    &mut last_emit,
                                    force,
                                );
                            };
                        if is_ftp_proto(&src_proto) {
                            download_ftp_items_to_local_with_progress(
                                src_site,
                                &single_vec,
                                &stage_base,
                                &mut dl_cb,
                            )?;
                        } else {
                            download_sftp_items_to_local_with_progress(
                                src_site,
                                &single_vec,
                                &stage_base,
                                &mut dl_cb,
                            )?;
                        }
                        if let Ok(rd) = fs::read_dir(&stage_base) {
                            for entry in rd.flatten() {
                                local_upload_sources.push(entry.path());
                            }
                        }
                    } else {
                        local_upload_sources.push(PathBuf::from(src));
                    }
                }

                let mut up_cb =
                    |cur: &str, b_done: u64, b_total: u64, f_done: usize, f_total: usize, force: bool| {
                        last_file = cur.to_string();
                        emit_remote_progress(
                            &app_clone,
                            "copy",
                            cur,
                            b_done,
                            b_total,
                            f_done,
                            f_total,
                            &mut last_emit,
                            force,
                        );
                    };

                if is_ftp_proto(&dest_proto) {
                    upload_local_items_to_ftp_with_progress(
                        &dest_site,
                        &local_upload_sources,
                        &dest_remote_path,
                        &mut up_cb,
                    )?;
                } else {
                    upload_local_items_to_sftp_with_progress(
                        &dest_site,
                        &local_upload_sources,
                        &dest_remote_path,
                        &mut up_cb,
                    )?;
                }

                emit_remote_progress(
                    &app_clone,
                    "copy",
                    &last_file,
                    1,
                    1,
                    1,
                    1,
                    &mut last_emit,
                    true,
                );
                Ok(())
            })();

            if let Some(dir) = staging_dir {
                let _ = fs::remove_dir_all(dir);
            }

            upload_result
        })
        .await;
    }

    // CASE 3: Remote Server (FTP / FTPS / SFTP files and/or directories) -> Local destination directory
    let dest_path = PathBuf::from(&dest_dir);
    let mut remote_batches: Vec<(String, String, Vec<String>)> = Vec::new();
    let mut non_remote_sources: Vec<String> = Vec::new();

    for src in sources {
        if let Some((proto, site_id, remote_path)) = parse_remote_url(&src) {
            if let Some(batch) = remote_batches
                .iter_mut()
                .find(|(pr, sid, _)| pr == &proto && sid == &site_id)
            {
                batch.2.push(remote_path);
            } else {
                remote_batches.push((proto, site_id, vec![remote_path]));
            }
        } else {
            non_remote_sources.push(src);
        }
    }

    for (proto, site_id, remote_paths) in remote_batches {
        let site = state
            .remote_manager
            .get_site(&site_id)
            .ok_or_else(|| format!("Sessione remota '{}' non trovata. Riconnettiti con F9.", site_id))?;
        let app_clone = app.clone();
        let target_local_dir = dest_path.clone();

        run_remote_blocking(600, move || {
            let mut last_emit = Instant::now()
                .checked_sub(Duration::from_secs(1))
                .unwrap_or_else(Instant::now);
            let mut last_file = String::from("remote");

            let mut dl_cb =
                |cur: &str, b_done: u64, b_total: u64, f_done: usize, f_total: usize, force: bool| {
                    last_file = cur.to_string();
                    emit_remote_progress(
                        &app_clone,
                        "copy",
                        cur,
                        b_done,
                        b_total,
                        f_done,
                        f_total,
                        &mut last_emit,
                        force,
                    );
                };

            if is_ftp_proto(&proto) {
                download_ftp_items_to_local_with_progress(
                    &site,
                    &remote_paths,
                    &target_local_dir,
                    &mut dl_cb,
                )?;
            } else {
                download_sftp_items_to_local_with_progress(
                    &site,
                    &remote_paths,
                    &target_local_dir,
                    &mut dl_cb,
                )?;
            }

            emit_remote_progress(
                &app_clone,
                "copy",
                &last_file,
                1,
                1,
                1,
                1,
                &mut last_emit,
                true,
            );
            Ok(())
        })
        .await?;
    }

    if !non_remote_sources.is_empty() {
        // Handle any mixed local/archive sources
        let app_clone = app.clone();
        let target_local_dir = dest_path.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            for src in non_remote_sources {
                if let Some((archive_path, subpath)) = parse_archive_url(&src) {
                    extract_selected_from_archive_with_progress(
                        &archive_path,
                        &subpath,
                        &target_local_dir,
                        &mut |_, _, _| {},
                    )?;
                } else {
                    let src_path = PathBuf::from(&src);
                    if let Some(fname) = src_path.file_name() {
                        copy_recursive_with_progress(
                            &src_path,
                            &target_local_dir.join(fname),
                            &mut |_, _, _| {},
                        )
                        .map_err(|e| e.to_string())?;
                    }
                }
            }
            let _ = app_clone.emit(
                "transfer-progress",
                &TransferProgress {
                    operation: "copy".to_string(),
                    current_file: "done".to_string(),
                    files_done: 1,
                    total_files: 1,
                    bytes_done: 1,
                    total_bytes: 1,
                    percent: 100.0,
                },
            );
            Ok(())
        })
        .await
        .map_err(|e| format!("Task join error: {}", e))??;
    }

    Ok(())
}

#[tauri::command]
pub async fn move_items(
    sources: Vec<String>,
    dest_dir: String,
    overwrite: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if sources.is_empty() {
        return Ok(());
    }

    if sources.iter().any(|s| s.starts_with("archive://")) || dest_dir.starts_with("archive://") {
        return Err(
            "Gli archivi compressi sono in sola lettura: usa F5 (Copy) per estrarre file o cartelle dall'archivio."
                .to_string(),
        );
    }

    let is_remote_dest = parse_remote_url(&dest_dir).is_some();
    let has_remote_src = sources.iter().any(|s| parse_remote_url(s).is_some());

    // Handle remote move / rename when FTP/FTPS/SFTP is involved
    if is_remote_dest || has_remote_src {
        // Check if all sources are on the same remote site and dest_dir is either on the same remote site OR a relative new name
        if let Some((src_proto, src_site_id, first_src_rpath)) = parse_remote_url(&sources[0]) {
            let all_same_remote = sources.iter().all(|s| {
                parse_remote_url(s)
                    .map(|(p, id, _)| p == src_proto && id == src_site_id)
                    .unwrap_or(false)
            });

            let same_server_dest_rpath: Option<(String, bool)> = if let Some((dp, did, drp)) =
                parse_remote_url(&dest_dir)
            {
                if dp == src_proto && did == src_site_id {
                    Some((drp, true))
                } else {
                    None
                }
            } else if !dest_dir.starts_with('/') && sources.len() == 1 {
                // Single-item relative rename on remote server!
                let parent = Path::new(first_src_rpath.trim_end_matches('/'))
                    .parent()
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_else(|| "/".to_string());
                let new_rpath = if parent == "/" || parent.is_empty() {
                    format!("/{}", dest_dir.trim_matches('/'))
                } else {
                    format!("{}/{}", parent.trim_end_matches('/'), dest_dir.trim_matches('/'))
                };
                Some((new_rpath, false))
            } else {
                None
            };

            if all_same_remote {
                if let Some((target_remote_base, is_dir_target)) = same_server_dest_rpath {
                    let site = state
                        .remote_manager
                        .get_site(&src_site_id)
                        .ok_or_else(|| format!("Sessione remota '{}' non trovata.", src_site_id))?;
                    let src_list = sources.clone();
                    let app_clone = app.clone();
                    let rename_res = run_remote_blocking(120, move || {
                        let total = src_list.len().max(1);
                        for (idx, s) in src_list.iter().enumerate() {
                            let (_, _, rpath) = parse_remote_url(s).unwrap();
                            let fname = Path::new(rpath.trim_end_matches('/'))
                                .file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or("item");
                            let dst_rpath = if is_dir_target {
                                if target_remote_base == "/" || target_remote_base.is_empty() {
                                    format!("/{}", fname)
                                } else {
                                    format!("{}/{}", target_remote_base.trim_end_matches('/'), fname)
                                }
                            } else {
                                target_remote_base.clone()
                            };
                            let _ = app_clone.emit(
                                "transfer-progress",
                                &TransferProgress {
                                    operation: "move".to_string(),
                                    current_file: fname.to_string(),
                                    files_done: idx,
                                    total_files: total,
                                    bytes_done: idx as u64,
                                    total_bytes: total as u64,
                                    percent: ((idx as f64 / total as f64) * 100.0).clamp(0.0, 100.0),
                                },
                            );
                            if is_ftp_proto(&src_proto) {
                                rename_ftp_item(&site, &rpath, &dst_rpath)?;
                            } else {
                                rename_sftp_item(&site, &rpath, &dst_rpath)?;
                            }
                        }
                        let _ = app_clone.emit(
                            "transfer-progress",
                            &TransferProgress {
                                operation: "move".to_string(),
                                current_file: "done".to_string(),
                                files_done: total,
                                total_files: total,
                                bytes_done: total as u64,
                                total_bytes: total as u64,
                                percent: 100.0,
                            },
                        );
                        Ok(())
                    })
                    .await;

                    if rename_res.is_ok() {
                        return Ok(());
                    }
                }
            }
        }

        // Cross-endpoint move (Local <-> Remote or Server A <-> Server B): copy then delete source
        copy_items(sources.clone(), dest_dir, overwrite, app, state.clone()).await?;
        delete_items(sources, true, state).await?;
        return Ok(());
    }

    let app_clone = app.clone();
    tokio::task::spawn_blocking(move || {
        let raw_dest = PathBuf::from(&dest_dir);

        let mut total_files = 0usize;
        let mut total_bytes = 0u64;
        let mut per_item_stats: Vec<(usize, u64)> = Vec::with_capacity(sources.len());

        for src in &sources {
            let p = PathBuf::from(src);
            if p.exists() || fs::symlink_metadata(&p).is_ok() {
                let (f, b) = count_local_files_and_bytes(&p);
                let f_norm = f.max(1);
                total_files += f_norm;
                total_bytes = total_bytes.saturating_add(b);
                per_item_stats.push((f_norm, b));
            } else {
                per_item_stats.push((0, 0));
            }
        }

        let first_label = item_display_label(&sources[0]);
        let mut reporter = ProgressReporter::new(app_clone, "move", total_files, total_bytes);
        reporter.emit(&first_label, true);
        let mut last_label = first_label;

        let single_item = sources.len() == 1;

        for (idx, src) in sources.into_iter().enumerate() {
            let src_path = PathBuf::from(&src);
            if !src_path.exists() && fs::symlink_metadata(&src_path).is_err() {
                continue;
            }
            let file_name = src_path
                .file_name()
                .ok_or_else(|| "Invalid source file name".to_string())?;
            let label = file_name.to_string_lossy().to_string();
            last_label = label.clone();
            reporter.emit(&label, true);

            // Resolve target path: supports moving into an existing folder OR single-item rename
            let resolved_dest = if raw_dest.is_relative() {
                src_path
                    .parent()
                    .unwrap_or_else(|| Path::new("/"))
                    .join(&raw_dest)
            } else {
                raw_dest.clone()
            };

            let target = if resolved_dest.is_dir() || !single_item {
                if !resolved_dest.exists() {
                    fs::create_dir_all(&resolved_dest)
                        .map_err(|e| format!("Failed to create destination directory: {}", e))?;
                }
                resolved_dest.join(file_name)
            } else if dest_dir.ends_with('/') {
                fs::create_dir_all(&resolved_dest)
                    .map_err(|e| format!("Failed to create destination directory: {}", e))?;
                resolved_dest.join(file_name)
            } else {
                resolved_dest
            };

            let (item_files, item_bytes) = per_item_stats.get(idx).copied().unwrap_or((1, 0));

            // Try fast same-volume atomic rename first
            if fs::rename(&src_path, &target).is_ok() {
                reporter.bytes_done = reporter.bytes_done.saturating_add(item_bytes);
                reporter.files_done += item_files;
                reporter.emit(&label, true);
            } else {
                // Cross-volume move (e.g. Mac SSD <-> external USB/SD drive): chunked copy + delete source
                let mut files_copied_here = 0usize;
                copy_recursive_with_progress(&src_path, &target, &mut |name, delta, file_done| {
                    last_label = name.to_string();
                    reporter.bytes_done = reporter.bytes_done.saturating_add(delta);
                    if file_done {
                        files_copied_here += 1;
                        reporter.files_done += 1;
                    }
                    reporter.emit(name, file_done);
                })
                .map_err(|e| format!("Move failed: {}", e))?;

                if files_copied_here == 0 {
                    reporter.files_done += 1;
                }

                let is_dir = fs::symlink_metadata(&src_path)
                    .map(|m| m.is_dir() && !m.file_type().is_symlink())
                    .unwrap_or(false);
                if is_dir {
                    fs::remove_dir_all(&src_path)
                        .map_err(|e| format!("Copied, but failed to remove source folder: {}", e))?;
                } else {
                    fs::remove_file(&src_path)
                        .map_err(|e| format!("Copied, but failed to remove source file: {}", e))?;
                }
                reporter.emit(&last_label, true);
            }
        }

        reporter.emit_complete(&last_label);
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn duplicate_items(
    sources: Vec<String>,
    new_name: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    if sources.is_empty() {
        return Ok(Vec::new());
    }

    if sources.iter().any(|s| s.starts_with("archive://")) {
        return Err(
            "Gli archivi virtuali sono in sola lettura: estrai prima i file con F5 per duplicarli."
                .to_string(),
        );
    }

    // Remote FTP / FTPS / SFTP duplication (files & recursive folders)
    if let Some((proto, site_id, _)) = parse_remote_url(&sources[0]) {
        let site = state
            .remote_manager
            .get_site(&site_id)
            .ok_or_else(|| format!("Sessione remota '{}' non trovata. Riconnettiti con F9.", site_id))?;

        let single = sources.len() == 1;
        let mut remote_items: Vec<(String, Option<String>)> = Vec::with_capacity(sources.len());
        for s in &sources {
            let (_, sid, rpath) = parse_remote_url(s)
                .ok_or_else(|| "Selezione mista locale/remota non supportata per Duplica.".to_string())?;
            if sid != site_id {
                return Err("Tutti gli elementi remoti devono appartenere allo stesso server.".to_string());
            }
            remote_items.push((rpath, if single { new_name.clone() } else { None }));
        }

        let app_clone = app.clone();
        return run_remote_blocking(600, move || {
            let mut last_emit = Instant::now()
                .checked_sub(Duration::from_secs(1))
                .unwrap_or_else(Instant::now);
            let mut last_file = String::from("remote");

            let mut progress_cb =
                |cur: &str, b_done: u64, b_total: u64, f_done: usize, f_total: usize, force: bool| {
                    last_file = cur.to_string();
                    if !force && last_emit.elapsed() < Duration::from_millis(35) {
                        return;
                    }
                    last_emit = Instant::now();
                    let pct = if b_total > 0 {
                        ((b_done as f64 / b_total as f64) * 100.0).clamp(0.0, 100.0)
                    } else if f_total > 0 {
                        ((f_done as f64 / f_total as f64) * 100.0).clamp(0.0, 100.0)
                    } else {
                        100.0
                    };
                    let _ = app_clone.emit(
                        "transfer-progress",
                        &TransferProgress {
                            operation: "duplicate".to_string(),
                            current_file: cur.to_string(),
                            files_done: f_done.min(f_total.max(1)),
                            total_files: f_total.max(1),
                            bytes_done: b_done,
                            total_bytes: b_total,
                            percent: pct,
                        },
                    );
                };

            let created = if is_ftp_proto(&proto) {
                duplicate_ftp_items_with_progress(&site, &remote_items, &mut progress_cb)?
            } else {
                duplicate_sftp_items_with_progress(&site, &remote_items, &mut progress_cb)?
            };

            let _ = app_clone.emit(
                "transfer-progress",
                &TransferProgress {
                    operation: "duplicate".to_string(),
                    current_file: last_file,
                    files_done: created.len().max(1),
                    total_files: created.len().max(1),
                    bytes_done: 0,
                    total_bytes: 0,
                    percent: 100.0,
                },
            );

            Ok(created)
        })
        .await;
    }

    // Local filesystem duplication (files & recursive folders)
    let app_clone = app.clone();
    tokio::task::spawn_blocking(move || {
        let single = sources.len() == 1;
        let mut parent_existing_cache: HashMap<PathBuf, HashSet<String>> = HashMap::new();
        let mut plan: Vec<(PathBuf, PathBuf, String)> = Vec::with_capacity(sources.len());
        let mut total_files = 0usize;
        let mut total_bytes = 0u64;

        for src in &sources {
            let src_path = PathBuf::from(src);
            let meta = fs::symlink_metadata(&src_path)
                .map_err(|e| format!("Elemento '{}' non trovato: {}", src, e))?;
            let is_dir = meta.is_dir() && !meta.file_type().is_symlink();
            let src_name = src_path
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| format!("Nome elemento non valido: '{}'", src))?
                .to_string();
            let parent_dir = src_path
                .parent()
                .ok_or_else(|| format!("Impossibile determinare la cartella padre di '{}'", src))?
                .to_path_buf();

            if !parent_existing_cache.contains_key(&parent_dir) {
                let mut set = HashSet::new();
                if let Ok(rd) = fs::read_dir(&parent_dir) {
                    for entry in rd.flatten() {
                        set.insert(entry.file_name().to_string_lossy().to_lowercase());
                    }
                }
                parent_existing_cache.insert(parent_dir.clone(), set);
            }
            let existing_lower = parent_existing_cache.get_mut(&parent_dir).unwrap();

            let target_name = match (&new_name, single) {
                (Some(raw_custom), true) if !raw_custom.trim().is_empty() => {
                    let clean = raw_custom.trim().trim_matches('/').to_string();
                    if clean.contains('/') || clean.contains('\\') {
                        return Err("Il nome del duplicato non può contenere '/'".to_string());
                    }
                    let candidate_path = parent_dir.join(&clean);
                    if candidate_path.exists() || fs::symlink_metadata(&candidate_path).is_ok() {
                        return Err(format!(
                            "Esiste già un elemento chiamato '{}' in questa cartella",
                            clean
                        ));
                    }
                    existing_lower.insert(clean.to_lowercase());
                    clean
                }
                _ => {
                    let generated = make_unique_duplicate_name(&src_name, is_dir, existing_lower);
                    existing_lower.insert(generated.to_lowercase());
                    generated
                }
            };

            let target_path = parent_dir.join(&target_name);
            let (f, b) = count_local_files_and_bytes(&src_path);
            total_files += f.max(1);
            total_bytes = total_bytes.saturating_add(b);
            plan.push((src_path, target_path, target_name));
        }

        let first_label = plan
            .first()
            .map(|(_, _, n)| n.clone())
            .unwrap_or_else(|| "duplicate".to_string());
        let mut reporter = ProgressReporter::new(app_clone, "duplicate", total_files, total_bytes);
        reporter.emit(&first_label, true);
        let mut last_label = first_label;
        let mut created_names = Vec::with_capacity(plan.len());

        for (src_path, target_path, target_name) in plan {
            let mut files_in_this_item = 0usize;
            copy_recursive_with_progress(&src_path, &target_path, &mut |name, delta, file_done| {
                last_label = name.to_string();
                reporter.bytes_done = reporter.bytes_done.saturating_add(delta);
                if file_done {
                    files_in_this_item += 1;
                    reporter.files_done += 1;
                }
                reporter.emit(name, file_done);
            })
            .map_err(|e| format!("Duplicazione fallita: {}", e))?;

            if files_in_this_item == 0 {
                reporter.files_done += 1;
                reporter.emit(&target_name, true);
            }
            created_names.push(target_name);
        }

        reporter.emit_complete(&last_label);
        Ok(created_names)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub fn create_archive(
    sources: Vec<String>,
    archive_path: String,
    archive_type: String,
) -> Result<(), String> {
    let paths: Vec<PathBuf> = sources.into_iter().map(PathBuf::from).collect();
    let out_path = PathBuf::from(archive_path);

    if archive_type == "targz" || archive_type == "tar.gz" {
        create_targz_archive(&paths, &out_path)
    } else {
        create_zip_archive(&paths, &out_path)
    }
}

#[tauri::command]
pub fn execute_shell_command(working_dir: String, command: String) -> Result<ShellOutput, String> {
    let clean_dir = if working_dir.starts_with("archive://")
        || working_dir.starts_with("sftp://")
        || working_dir.starts_with("ftp://")
        || working_dir.starts_with("ftps://")
    {
        dirs::home_dir().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|| "/".to_string())
    } else {
        working_dir
    };

    let output = Command::new("zsh")
        .arg("-c")
        .arg(&command)
        .current_dir(&clean_dir)
        .output()
        .map_err(|e| format!("Failed to execute command: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let exit_code = output.status.code().unwrap_or(-1);

    Ok(ShellOutput {
        stdout,
        stderr,
        exit_code,
        current_dir: clean_dir,
    })
}

#[tauri::command]
pub fn get_saved_sites() -> Vec<SiteConfig> {
    load_sites()
}

#[tauri::command]
pub fn save_site_config(site: SiteConfig) -> Result<(), String> {
    save_site(site)
}

#[tauri::command]
pub fn delete_site_config(id: String) -> Result<(), String> {
    delete_site(&id)
}

#[tauri::command]
pub async fn connect_site(
    site_id: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let sites = load_sites();
    let mut site = sites
        .into_iter()
        .find(|s| s.id == site_id)
        .ok_or_else(|| format!("Profilo '{}' non trovato", site_id))?;

    // Run TCP + protocol banner inspection + handshake/login inside bounded blocking task (max 18s)
    let (verify_res, verified_site, was_mutated) = run_remote_blocking(18, move || {
        let mut mutated = false;
        let res = verify_and_prepare_site(&mut site, &mut mutated);
        Ok((res, site, mutated))
    })
    .await?;

    // Persist auto-healed protocol/host back to sites.json even if auth subsequently failed!
    if was_mutated {
        let _ = save_site(verified_site.clone());
    }

    verify_res?;

    let default_path = verified_site
        .default_path
        .clone()
        .unwrap_or_else(|| "/".to_string());
    let proto = verified_site.protocol.clone();

    state.remote_manager.register_session(verified_site);

    Ok(format!(
        "{}://{}{}",
        proto,
        site_id,
        if default_path.starts_with('/') {
            default_path
        } else {
            format!("/{}", default_path)
        }
    ))
}

#[tauri::command]
pub fn detect_external_sites() -> Result<Vec<crate::importers::DiscoveredSite>, String> {
    Ok(crate::importers::scan_discovered_sites())
}

#[tauri::command]
pub fn parse_imported_sites(content: String) -> Result<Vec<SiteConfig>, String> {
    Ok(crate::importers::parse_imported_content(&content))
}

#[tauri::command]
pub fn import_sites_batch(sites: Vec<SiteConfig>, overwrite: bool) -> Result<usize, String> {
    crate::site_manager::save_multiple_sites(sites, overwrite)
}

#[tauri::command]
pub fn export_sites_to_json() -> Result<String, String> {
    crate::site_manager::export_sites_json()
}

#[tauri::command]
pub async fn calculate_item_size(
    path: String,
    state: State<'_, AppState>,
) -> Result<u64, String> {
    if let Some((archive_path, subpath)) = parse_archive_url(&path) {
        return tokio::task::spawn_blocking(move || {
            calculate_archive_subpath_size(&archive_path, &subpath)
        })
        .await
        .map_err(|e| e.to_string())?;
    }

    if let Some((proto, site_id, remote_path)) = parse_remote_url(&path) {
        let site = state
            .remote_manager
            .get_site(&site_id)
            .ok_or_else(|| format!("Sessione remota '{}' non trovata", site_id))?;
        return run_remote_blocking(25, move || {
            if is_ftp_proto(&proto) {
                calculate_ftp_item_size(&site, &remote_path)
            } else {
                calculate_sftp_item_size(&site, &remote_path)
            }
        })
        .await;
    }

    tokio::task::spawn_blocking(move || Ok(calculate_local_item_size(Path::new(&path))))
        .await
        .map_err(|e| e.to_string())?
}
