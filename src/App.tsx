import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { listen } from '@tauri-apps/api/event';
import { api } from './api';
import { DirectoryListing, FileEntry, PanelTab, SortConfig, SortField, VolumeInfo } from './types';
import {
  ThemeColors,
  applyThemeToDocument,
  loadSavedTheme,
  saveThemeToStorage,
} from './theme';
import {
  ShortcutActionId,
  ShortcutMap,
  eventToShortcut,
  findActionByShortcut,
  formatShortcutForDisplay,
  loadSavedShortcuts,
  saveShortcutsToStorage,
} from './shortcuts';
import { HeaderBar } from './components/HeaderBar';
import { FilePanel } from './components/FilePanel';
import { FunctionBar } from './components/FunctionBar';
import { ShellPrompt } from './components/ShellPrompt';
import { HelpModal } from './components/modals/HelpModal';
import { MenuModal } from './components/modals/MenuModal';
import { ViewModal } from './components/modals/ViewModal';
import { EditModal } from './components/modals/EditModal';
import { CopyMoveModal } from './components/modals/CopyMoveModal';
import { MkDirModal } from './components/modals/MkDirModal';
import { DeleteModal } from './components/modals/DeleteModal';
import { SiteManagerModal } from './components/modals/SiteManagerModal';
import { ArchiveModal } from './components/modals/ArchiveModal';
import { SettingsModal, SettingsSection } from './components/modals/SettingsModal';
import { SourceSelectorModal } from './components/modals/SourceSelectorModal';
import { DuplicateModal } from './components/modals/DuplicateModal';

interface PendingFocus {
  targetPath?: string;
  targetName?: string;
  resetToTop?: boolean;
}

interface SavedTabSpec {
  path: string;
  showHidden: boolean;
  sort: SortConfig;
}

interface SavedWorkspaceSession {
  activePane: 'left' | 'right';
  leftTabs: SavedTabSpec[];
  activeLeftIndex: number;
  rightTabs: SavedTabSpec[];
  activeRightIndex: number;
}

const SESSION_STORAGE_KEY = 'nortonmac_session_v1';

function loadSavedWorkspaceSession(): SavedWorkspaceSession | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as SavedWorkspaceSession;
  } catch {
    return null;
  }
}

function saveWorkspaceSession(
  activePane: 'left' | 'right',
  leftTabs: PanelTab[],
  activeLeftTabId: string,
  rightTabs: PanelTab[],
  activeRightTabId: string
): void {
  try {
    const validLeft = leftTabs.filter((t) => Boolean(t.path));
    const validRight = rightTabs.filter((t) => Boolean(t.path));
    if (validLeft.length === 0 && validRight.length === 0) return;

    const payload: SavedWorkspaceSession = {
      activePane,
      leftTabs: validLeft.map((t) => ({
        path: t.path,
        showHidden: t.showHidden,
        sort: t.sort,
      })),
      activeLeftIndex: Math.max(
        0,
        validLeft.findIndex((t) => t.id === activeLeftTabId)
      ),
      rightTabs: validRight.map((t) => ({
        path: t.path,
        showHidden: t.showHidden,
        sort: t.sort,
      })),
      activeRightIndex: Math.max(
        0,
        validRight.findIndex((t) => t.id === activeRightTabId)
      ),
    };
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(payload));
  } catch (e) {
    console.warn('Failed to persist session:', e);
  }
}

function isRemoteOrArchivePath(p: string): boolean {
  return (
    p.startsWith('ftp://') ||
    p.startsWith('ftps://') ||
    p.startsWith('sftp://') ||
    p.startsWith('archive://')
  );
}

function getExitedChildInfo(fromPath: string): { targetPath: string; targetName: string } {
  if (fromPath.startsWith('archive://')) {
    const withoutScheme = fromPath.slice('archive://'.length);
    const [archFile, sub = ''] = withoutScheme.split('#');
    const cleanSub = sub.replace(/^\/+|\/+$/g, '');
    if (!cleanSub) {
      // Exiting root of archive back to parent folder on disk -> focus the archive file!
      const cleanArch = archFile.replace(/\/+$/, '');
      return {
        targetPath: cleanArch,
        targetName: cleanArch.split('/').pop() || '',
      };
    }
    // Moving up one folder inside virtual archive
    const subParts = cleanSub.split('/');
    return {
      targetPath: `archive://${archFile}#${cleanSub}`,
      targetName: subParts[subParts.length - 1] || '',
    };
  }

  const trimmed = fromPath.replace(/\/+$/, '');
  const name = trimmed.split('/').pop() || '';
  return {
    targetPath: trimmed,
    targetName: name,
  };
}

function resolveQuickJump(
  entries: FileEntry[],
  rawQuery: string,
  currentIndex: number
): { matchIndex: number; effectiveQuery: string } {
  const q = rawQuery.toLowerCase();
  if (!q || entries.length === 0) {
    return { matchIndex: -1, effectiveQuery: rawQuery };
  }

  // 1. Direct case-insensitive prefix match (skipping '..')
  const exactIdx = entries.findIndex(
    (en) => en.name !== '..' && en.name.toLowerCase().startsWith(q)
  );
  if (exactIdx >= 0) {
    return { matchIndex: exactIdx, effectiveQuery: rawQuery };
  }

  // 2. Repeated single letter (e.g. pressing 'd', 'd', 'd') cycles through items starting with 'd'
  if (q.length >= 2 && q.split('').every((ch) => ch === q[0])) {
    const firstChar = q[0];
    const candidates: number[] = [];
    entries.forEach((en, idx) => {
      if (en.name !== '..' && en.name.toLowerCase().startsWith(firstChar)) {
        candidates.push(idx);
      }
    });
    if (candidates.length > 0) {
      const nextAfterCurrent = candidates.find((idx) => idx > currentIndex);
      const chosen = nextAfterCurrent !== undefined ? nextAfterCurrent : candidates[0];
      return { matchIndex: chosen, effectiveQuery: rawQuery[0] };
    }
  }

  // 3. Fallback for visible dotfiles (e.g. typing 'git' matches '.gitignore')
  const dotIdx = entries.findIndex(
    (en) =>
      en.name !== '..' &&
      en.name.startsWith('.') &&
      en.name.slice(1).toLowerCase().startsWith(q)
  );
  if (dotIdx >= 0) {
    return { matchIndex: dotIdx, effectiveQuery: rawQuery };
  }

  return { matchIndex: -1, effectiveQuery: rawQuery };
}

function sortDirectoryEntries(
  entries: FileEntry[],
  sort: SortConfig,
  calculatedSizes: Record<string, number>
): FileEntry[] {
  if (entries.length <= 1) return entries;
  const dirMul = sort.direction === 'asc' ? 1 : -1;

  return [...entries].sort((a, b) => {
    // 1. Always keep '..' pinned at the top
    if (a.name === '..') return -1;
    if (b.name === '..') return 1;

    // 2. Keep directories grouped above files (classic Norton Commander layout)
    if (a.is_dir !== b.is_dir) {
      return a.is_dir ? -1 : 1;
    }

    let cmp = 0;
    switch (sort.field) {
      case 'size': {
        const sizeA = a.is_dir
          ? calculatedSizes[a.path] !== undefined
            ? calculatedSizes[a.path]
            : -1
          : a.size;
        const sizeB = b.is_dir
          ? calculatedSizes[b.path] !== undefined
            ? calculatedSizes[b.path]
            : -1
          : b.size;
        if (sizeA !== sizeB) {
          cmp = sizeA < sizeB ? -1 : 1;
        }
        break;
      }
      case 'modified': {
        const modA = a.modified && a.modified !== '-' ? a.modified : '';
        const modB = b.modified && b.modified !== '-' ? b.modified : '';
        if (modA !== modB) {
          cmp = modA < modB ? -1 : 1;
        }
        break;
      }
      case 'ext': {
        const extA = (a.extension || '').toLowerCase();
        const extB = (b.extension || '').toLowerCase();
        cmp = extA.localeCompare(extB, undefined, { numeric: true, sensitivity: 'base' });
        break;
      }
      case 'permissions': {
        const permA = a.permissions || '';
        const permB = b.permissions || '';
        cmp = permA.localeCompare(permB);
        break;
      }
      case 'name':
      default: {
        cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
        break;
      }
    }

    if (cmp !== 0) {
      return cmp * dirMul;
    }

    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

export const App: React.FC = () => {
  const [activePane, setActivePane] = useState<'left' | 'right'>('left');
  const [volumes, setVolumes] = useState<VolumeInfo[]>([]);
  const [homeDir, setHomeDir] = useState<string>('');

  // Theme & Shortcuts Settings State
  const [themeColors, setThemeColors] = useState<ThemeColors>(() => loadSavedTheme());
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(() => loadSavedShortcuts());
  const [settingsState, setSettingsState] = useState<{ open: boolean; section: SettingsSection }>({
    open: false,
    section: 'shortcuts',
  });

  // Tab generator counter
  const tabSeqRef = useRef<number>(2);

  // Left Panel Multi-Tab State
  const [leftTabs, setLeftTabs] = useState<PanelTab[]>([
    {
      id: 'left-1',
      path: '',
      listing: null,
      selectedIndex: 0,
      selectedPaths: new Set(),
      showHidden: false,
      sort: { field: 'name', direction: 'asc' },
      loading: false,
    },
  ]);
  const [activeLeftTabId, setActiveLeftTabId] = useState<string>('left-1');

  // Right Panel Multi-Tab State
  const [rightTabs, setRightTabs] = useState<PanelTab[]>([
    {
      id: 'right-1',
      path: '',
      listing: null,
      selectedIndex: 0,
      selectedPaths: new Set(),
      showHidden: false,
      sort: { field: 'name', direction: 'asc' },
      loading: false,
    },
  ]);
  const [activeRightTabId, setActiveRightTabId] = useState<string>('right-1');

  // Keep synchronous refs to avoid stale closures in async refreshes & event handlers
  const leftTabsRef = useRef<PanelTab[]>(leftTabs);
  leftTabsRef.current = leftTabs;
  const activeLeftTabIdRef = useRef<string>(activeLeftTabId);
  activeLeftTabIdRef.current = activeLeftTabId;

  const rightTabsRef = useRef<PanelTab[]>(rightTabs);
  rightTabsRef.current = rightTabs;
  const activeRightTabIdRef = useRef<string>(activeRightTabId);
  activeRightTabIdRef.current = activeRightTabId;

  const homeDirRef = useRef<string>(homeDir);
  homeDirRef.current = homeDir;

  // Derived active tabs for Left and Right
  const activeLeftTab = useMemo(
    () => leftTabs.find((t) => t.id === activeLeftTabId) || leftTabs[0],
    [leftTabs, activeLeftTabId]
  );
  const activeRightTab = useMemo(
    () => rightTabs.find((t) => t.id === activeRightTabId) || rightTabs[0],
    [rightTabs, activeRightTabId]
  );

  const leftPath = activeLeftTab?.path || '';
  const leftListing = activeLeftTab?.listing || null;
  const leftIndex = activeLeftTab?.selectedIndex || 0;
  const leftSelected = activeLeftTab?.selectedPaths || new Set<string>();
  const leftShowHidden = activeLeftTab?.showHidden || false;
  const leftSort = activeLeftTab?.sort || { field: 'name', direction: 'asc' };

  const rightPath = activeRightTab?.path || '';
  const rightListing = activeRightTab?.listing || null;
  const rightIndex = activeRightTab?.selectedIndex || 0;
  const rightSelected = activeRightTab?.selectedPaths || new Set<string>();
  const rightShowHidden = activeRightTab?.showHidden || false;
  const rightSort = activeRightTab?.sort || { field: 'name', direction: 'asc' };

  // Calculated directory/item sizes (triggered by Spacebar / Selection)
  const [calculatedSizes, setCalculatedSizes] = useState<Record<string, number>>({});
  const [calculatingPaths, setCalculatingPaths] = useState<Set<string>>(new Set());
  const calculatedSizesRef = useRef<Record<string, number>>(calculatedSizes);
  calculatedSizesRef.current = calculatedSizes;

  // Type-ahead Quick Jump state
  const [quickSearch, setQuickSearch] = useState<{ query: string; matched: boolean }>({
    query: '',
    matched: true,
  });
  const quickSearchTimerRef = useRef<number | null>(null);

  const clearQuickSearch = useCallback(() => {
    if (quickSearchTimerRef.current !== null) {
      window.clearTimeout(quickSearchTimerRef.current);
      quickSearchTimerRef.current = null;
    }
    setQuickSearch((prev) => (prev.query ? { query: '', matched: true } : prev));
  }, []);

  const scheduleQuickSearchReset = useCallback(() => {
    if (quickSearchTimerRef.current !== null) {
      window.clearTimeout(quickSearchTimerRef.current);
    }
    quickSearchTimerRef.current = window.setTimeout(() => {
      quickSearchTimerRef.current = null;
      setQuickSearch({ query: '', matched: true });
    }, 1500);
  }, []);

  // Pending cursor target keyed by tabId when navigating up/down directories or duplicating
  const pendingFocusRef = useRef<Record<string, PendingFocus>>({});
  // Request sequence counter per tabId so stale async listings never overwrite newer ones
  const tabReqSeqRef = useRef<Record<string, number>>({});

  // Modals
  const [helpOpen, setHelpOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [siteManagerOpen, setSiteManagerOpen] = useState(false);
  const [siteManagerTargetPane, setSiteManagerTargetPane] = useState<'left' | 'right' | null>(null);
  const [sourceSelectorState, setSourceSelectorState] = useState<{
    open: boolean;
    targetPane: 'left' | 'right';
  }>({
    open: false,
    targetPane: 'left',
  });
  const [viewState, setViewState] = useState<{ open: boolean; preview: any; loading: boolean }>({
    open: false,
    preview: null,
    loading: false,
  });
  const [editState, setEditState] = useState<{ open: boolean; filename: string; path: string; content: string }>({
    open: false,
    filename: '',
    path: '',
    content: '',
  });
  const [copyMoveState, setCopyMoveState] = useState<{
    open: boolean;
    mode: 'copy' | 'move';
    sources: string[];
    sourceNames: string[];
    defaultDest: string;
  }>({
    open: false,
    mode: 'copy',
    sources: [],
    sourceNames: [],
    defaultDest: '',
  });
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [deleteState, setDeleteState] = useState<{ open: boolean; paths: string[]; names: string[] }>({
    open: false,
    paths: [],
    names: [],
  });
  const [archiveState, setArchiveState] = useState<{
    open: boolean;
    sources: string[];
    sourceNames: string[];
    currentDir: string;
  }>({
    open: false,
    sources: [],
    sourceNames: [],
    currentDir: '',
  });
  const [duplicateState, setDuplicateState] = useState<{
    open: boolean;
    items: FileEntry[];
    currentDir: string;
  }>({
    open: false,
    items: [],
    currentDir: '',
  });

  const [errorAlert, setErrorAlert] = useState<{ open: boolean; title: string; message: string }>({
    open: false,
    title: '',
    message: '',
  });

  // Finder Preview State (Hover on file OR Spacebar Quick Look -> shown on opposite tab)
  const [hoverPreview, setHoverPreview] = useState<{
    sourcePane: 'left' | 'right';
    entry: FileEntry;
  } | null>(null);
  const [spacePreviewOpen, setSpacePreviewOpen] = useState<boolean>(false);
  const hoverEnterTimerRef = useRef<number | null>(null);
  const hoverLeaveTimerRef = useRef<number | null>(null);
  const overlayHoveredRef = useRef<boolean>(false);
  const sessionReadyRef = useRef<boolean>(false);
  const activePaneRef = useRef<'left' | 'right'>(activePane);
  activePaneRef.current = activePane;

  const handleHoverEntry = useCallback((pane: 'left' | 'right', entry: FileEntry | null) => {
    if (hoverEnterTimerRef.current !== null) {
      window.clearTimeout(hoverEnterTimerRef.current);
      hoverEnterTimerRef.current = null;
    }
    if (hoverLeaveTimerRef.current !== null) {
      window.clearTimeout(hoverLeaveTimerRef.current);
      hoverLeaveTimerRef.current = null;
    }

    if (entry && entry.name !== '..' && !entry.is_dir) {
      hoverEnterTimerRef.current = window.setTimeout(() => {
        setHoverPreview({ sourcePane: pane, entry });
      }, 65);
    } else {
      hoverLeaveTimerRef.current = window.setTimeout(() => {
        if (!overlayHoveredRef.current) {
          setHoverPreview((prev) => (prev?.sourcePane === pane ? null : prev));
        }
      }, 220);
    }
  }, []);

  const handleOverlayMouseEnter = useCallback(() => {
    overlayHoveredRef.current = true;
    if (hoverLeaveTimerRef.current !== null) {
      window.clearTimeout(hoverLeaveTimerRef.current);
      hoverLeaveTimerRef.current = null;
    }
  }, []);

  const handleOverlayMouseLeave = useCallback(() => {
    overlayHoveredRef.current = false;
    if (hoverLeaveTimerRef.current !== null) {
      window.clearTimeout(hoverLeaveTimerRef.current);
    }
    hoverLeaveTimerRef.current = window.setTimeout(() => {
      if (!overlayHoveredRef.current) {
        setHoverPreview(null);
      }
    }, 140);
  }, []);

  // Apply persisted theme CSS variables immediately
  useEffect(() => {
    applyThemeToDocument(themeColors);
  }, [themeColors]);

  const refreshVolumes = useCallback(async () => {
    try {
      const vols = await api.getVolumes();
      setVolumes(vols);
    } catch (e) {
      console.warn('Failed to refresh volumes:', e);
    }
  }, []);

  // Update a specific tab safely
  const updateTab = useCallback(
    (pane: 'left' | 'right', tabId: string, updater: (tab: PanelTab) => PanelTab) => {
      const setter = pane === 'left' ? setLeftTabs : setRightTabs;
      setter((prev) => prev.map((t) => (t.id === tabId ? updater(t) : t)));
    },
    []
  );

  // Core refresh routine for a panel/tab (supports awaited post-transfer refreshes & silent live sync)
  const refreshTab = useCallback(
    async (
      pane: 'left' | 'right',
      tabId?: string,
      overridePath?: string,
      overrideShowHidden?: boolean,
      options?: { silent?: boolean; silentFallbackToHome?: boolean }
    ) => {
      const tabs = pane === 'left' ? leftTabsRef.current : rightTabsRef.current;
      const fallbackId =
        pane === 'left' ? activeLeftTabIdRef.current : activeRightTabIdRef.current;
      const targetTabId = tabId || fallbackId || tabs[0]?.id;
      if (!targetTabId) return;

      const tab = tabs.find((t) => t.id === targetTabId);
      const targetPath = overridePath !== undefined ? overridePath : tab?.path || '';
      const showHidden =
        overrideShowHidden !== undefined ? overrideShowHidden : tab?.showHidden ?? false;

      if (!targetPath) return;

      const reqSeq = (tabReqSeqRef.current[targetTabId] || 0) + 1;
      tabReqSeqRef.current[targetTabId] = reqSeq;

      if (!options?.silent) {
        updateTab(pane, targetTabId, (t) => ({ ...t, loading: true }));
      }

      try {
        const listing = await api.listDirectory(targetPath, showHidden);
        // Ignore superseded requests
        if (tabReqSeqRef.current[targetTabId] !== reqSeq) {
          return;
        }

        const pending = pendingFocusRef.current[targetTabId] || null;
        delete pendingFocusRef.current[targetTabId];

        updateTab(pane, targetTabId, (t) => {
          const prevSorted = t.listing
            ? sortDirectoryEntries(t.listing.entries, t.sort, calculatedSizesRef.current)
            : [];
          const prevFocusedPath = prevSorted[t.selectedIndex]?.path;

          const newSorted = sortDirectoryEntries(
            listing.entries,
            t.sort,
            calculatedSizesRef.current
          );

          let nextIndex = t.selectedIndex;
          if (pending?.targetPath || pending?.targetName) {
            const matchIdx = newSorted.findIndex(
              (e) =>
                (pending.targetPath && e.path === pending.targetPath) ||
                (pending.targetName && e.name === pending.targetName)
            );
            nextIndex = matchIdx >= 0 ? matchIdx : 0;
          } else if (pending?.resetToTop) {
            nextIndex = 0;
          } else if (t.listing && t.listing.path === listing.path && prevFocusedPath) {
            // Preserve focused row by exact entry path during in-place refresh
            const sameIdx = newSorted.findIndex((e) => e.path === prevFocusedPath);
            if (sameIdx >= 0) {
              nextIndex = sameIdx;
            } else {
              nextIndex = Math.min(t.selectedIndex, Math.max(0, newSorted.length - 1));
            }
          } else {
            nextIndex = Math.min(t.selectedIndex, Math.max(0, newSorted.length - 1));
          }

          // Keep selections only for entries that still exist in the directory
          const validEntryPaths = new Set(listing.entries.map((e) => e.path));
          const nextSelected = new Set<string>();
          t.selectedPaths.forEach((p) => {
            if (validEntryPaths.has(p)) {
              nextSelected.add(p);
            }
          });

          return {
            ...t,
            path: targetPath,
            showHidden,
            listing,
            selectedIndex: nextIndex,
            selectedPaths: nextSelected,
            loading: false,
          };
        });
      } catch (err: any) {
        if (tabReqSeqRef.current[targetTabId] !== reqSeq) {
          return;
        }
        delete pendingFocusRef.current[targetTabId];
        updateTab(pane, targetTabId, (t) => ({ ...t, loading: false }));

        if (options?.silentFallbackToHome) {
          const fallbackHome = homeDirRef.current || '/';
          if (fallbackHome !== targetPath) {
            updateTab(pane, targetTabId, (t) => ({
              ...t,
              path: fallbackHome,
              selectedPaths: new Set(),
            }));
            pendingFocusRef.current[targetTabId] = { resetToTop: true };
            await refreshTab(pane, targetTabId, fallbackHome, showHidden, { silent: true });
          }
        } else if (!options?.silent) {
          console.error(`Failed to list ${pane} directory:`, err);
          const msg = typeof err === 'string' ? err : err?.message || JSON.stringify(err);
          setErrorAlert({
            open: true,
            title: 'DIRECTORY READ ERROR',
            message: `Failed to open directory:\n${targetPath}\n\n${msg}`,
          });
          if (
            targetPath.startsWith('ftp://') ||
            targetPath.startsWith('ftps://') ||
            targetPath.startsWith('sftp://') ||
            targetPath.startsWith('/Volumes/')
          ) {
            const fallbackHome = homeDirRef.current;
            if (fallbackHome && fallbackHome !== targetPath) {
              updateTab(pane, targetTabId, (t) => ({
                ...t,
                path: fallbackHome,
                selectedPaths: new Set(),
              }));
              pendingFocusRef.current[targetTabId] = { resetToTop: true };
              refreshTab(pane, targetTabId, fallbackHome, showHidden);
            }
          }
        }
      }
    },
    [updateTab]
  );

  const refreshLeft = useCallback(
    (path?: string, options?: { silent?: boolean }) =>
      refreshTab('left', activeLeftTabIdRef.current, path, undefined, options),
    [refreshTab]
  );

  const refreshRight = useCallback(
    (path?: string, options?: { silent?: boolean }) =>
      refreshTab('right', activeRightTabIdRef.current, path, undefined, options),
    [refreshTab]
  );

  const refreshBoth = useCallback(
    async (options?: { silent?: boolean }) => {
      await Promise.all([refreshLeft(undefined, options), refreshRight(undefined, options)]);
    },
    [refreshLeft, refreshRight]
  );

  // Initial load (restores last opened folders & tabs from previous session)
  useEffect(() => {
    const init = async () => {
      try {
        const home = await api.getHomeDirectory();
        setHomeDir(home);
        homeDirRef.current = home;

        const downloads = `${home}/Downloads`;
        const saved = loadSavedWorkspaceSession();

        const sanitizeSavedPath = (p: string, fallback: string) => {
          if (!p) return fallback;
          // Unconnected remote sessions at cold boot fallback cleanly to local folder
          if (p.startsWith('ftp://') || p.startsWith('ftps://') || p.startsWith('sftp://')) {
            return fallback;
          }
          return p;
        };

        let initLeftTabs: PanelTab[];
        let initLeftActiveId: string;
        let initRightTabs: PanelTab[];
        let initRightActiveId: string;

        if (saved && saved.leftTabs?.length > 0 && saved.rightTabs?.length > 0) {
          if (saved.activePane === 'left' || saved.activePane === 'right') {
            setActivePane(saved.activePane);
          }
          initLeftTabs = saved.leftTabs.map((st) => ({
            id: `left-tab-${++tabSeqRef.current}`,
            path: sanitizeSavedPath(st.path, home),
            listing: null,
            selectedIndex: 0,
            selectedPaths: new Set(),
            showHidden: Boolean(st.showHidden),
            sort: st.sort || { field: 'name', direction: 'asc' },
            loading: false,
          }));
          const lIdx = Math.min(Math.max(0, saved.activeLeftIndex || 0), initLeftTabs.length - 1);
          initLeftActiveId = initLeftTabs[lIdx].id;

          initRightTabs = saved.rightTabs.map((st) => ({
            id: `right-tab-${++tabSeqRef.current}`,
            path: sanitizeSavedPath(st.path, downloads),
            listing: null,
            selectedIndex: 0,
            selectedPaths: new Set(),
            showHidden: Boolean(st.showHidden),
            sort: st.sort || { field: 'name', direction: 'asc' },
            loading: false,
          }));
          const rIdx = Math.min(Math.max(0, saved.activeRightIndex || 0), initRightTabs.length - 1);
          initRightActiveId = initRightTabs[rIdx].id;
        } else {
          initLeftTabs = [
            {
              id: 'left-1',
              path: home,
              listing: null,
              selectedIndex: 0,
              selectedPaths: new Set(),
              showHidden: false,
              sort: { field: 'name', direction: 'asc' },
              loading: false,
            },
          ];
          initLeftActiveId = 'left-1';

          initRightTabs = [
            {
              id: 'right-1',
              path: downloads,
              listing: null,
              selectedIndex: 0,
              selectedPaths: new Set(),
              showHidden: false,
              sort: { field: 'name', direction: 'asc' },
              loading: false,
            },
          ];
          initRightActiveId = 'right-1';
        }

        setLeftTabs(initLeftTabs);
        leftTabsRef.current = initLeftTabs;
        setActiveLeftTabId(initLeftActiveId);
        activeLeftTabIdRef.current = initLeftActiveId;

        setRightTabs(initRightTabs);
        rightTabsRef.current = initRightTabs;
        setActiveRightTabId(initRightActiveId);
        activeRightTabIdRef.current = initRightActiveId;

        const vols = await api.getVolumes();
        setVolumes(vols);

        const activeL = initLeftTabs.find((t) => t.id === initLeftActiveId)!;
        const activeR = initRightTabs.find((t) => t.id === initRightActiveId)!;

        await Promise.all([
          refreshTab('left', activeL.id, activeL.path, activeL.showHidden, {
            silentFallbackToHome: true,
          }),
          refreshTab('right', activeR.id, activeR.path, activeR.showHidden, {
            silentFallbackToHome: true,
          }),
        ]);
        sessionReadyRef.current = true;
      } catch (e) {
        console.error('Initialization error:', e);
        sessionReadyRef.current = true;
      }
    };
    init();
  }, [refreshTab]);

  // Persist open folders & tabs automatically on change and on app exit
  useEffect(() => {
    if (!sessionReadyRef.current) return;
    saveWorkspaceSession(activePane, leftTabs, activeLeftTabId, rightTabs, activeRightTabId);
  }, [activePane, leftTabs, activeLeftTabId, rightTabs, activeRightTabId]);

  useEffect(() => {
    const persistOnExit = () => {
      if (!sessionReadyRef.current) return;
      saveWorkspaceSession(
        activePaneRef.current,
        leftTabsRef.current,
        activeLeftTabIdRef.current,
        rightTabsRef.current,
        activeRightTabIdRef.current
      );
    };
    window.addEventListener('beforeunload', persistOnExit);
    window.addEventListener('pagehide', persistOnExit);
    return () => {
      window.removeEventListener('beforeunload', persistOnExit);
      window.removeEventListener('pagehide', persistOnExit);
    };
  }, []);

  // Real-time external disk mount/unmount subscription + window focus auto-refresh for local panels
  useEffect(() => {
    let unlistenFn: (() => void) | undefined;

    listen<VolumeInfo[]>('volumes-changed', (event) => {
      setVolumes(event.payload);
    })
      .then((unlisten) => {
        unlistenFn = unlisten;
      })
      .catch((err) => {
        console.warn('Volume event listener fallback:', err);
      });

    const onFocus = () => {
      refreshVolumes();
      const lTab = leftTabsRef.current.find((t) => t.id === activeLeftTabIdRef.current);
      const rTab = rightTabsRef.current.find((t) => t.id === activeRightTabIdRef.current);
      if (lTab && lTab.path && !isRemoteOrArchivePath(lTab.path)) {
        refreshTab('left', lTab.id, undefined, undefined, { silent: true });
      }
      if (rTab && rTab.path && !isRemoteOrArchivePath(rTab.path)) {
        refreshTab('right', rTab.id, undefined, undefined, { silent: true });
      }
    };
    window.addEventListener('focus', onFocus);

    return () => {
      if (unlistenFn) unlistenFn();
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshVolumes, refreshTab]);

  const anyModalOpen =
    helpOpen ||
    menuOpen ||
    siteManagerOpen ||
    sourceSelectorState.open ||
    settingsState.open ||
    viewState.open ||
    editState.open ||
    mkdirOpen ||
    deleteState.open ||
    copyMoveState.open ||
    duplicateState.open ||
    archiveState.open ||
    errorAlert.open;

  // Lightweight background sync for active LOCAL tabs when focused and idle
  // (ensures files copied/downloaded externally in Finder/Browser appear automatically)
  useEffect(() => {
    if (anyModalOpen || quickSearch.query) return;
    const timer = window.setInterval(() => {
      if (!document.hasFocus()) return;
      const lTab = leftTabsRef.current.find((t) => t.id === activeLeftTabIdRef.current);
      const rTab = rightTabsRef.current.find((t) => t.id === activeRightTabIdRef.current);
      if (lTab && lTab.path && !isRemoteOrArchivePath(lTab.path) && !lTab.loading) {
        refreshTab('left', lTab.id, undefined, undefined, { silent: true });
      }
      if (rTab && rTab.path && !isRemoteOrArchivePath(rTab.path) && !rTab.loading) {
        refreshTab('right', rTab.id, undefined, undefined, { silent: true });
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [anyModalOpen, quickSearch.query, refreshTab]);

  // Handle unplugged external drives gracefully across ALL tabs if any tab was inside /Volumes/<Drive>
  useEffect(() => {
    if (!homeDir || volumes.length === 0) return;

    const isStillMounted = (p: string) => {
      if (!p.startsWith('/Volumes/') || p === '/Volumes') return true;
      return volumes.some(
        (v) => v.mount_point !== '/' && (p === v.mount_point || p.startsWith(`${v.mount_point}/`))
      );
    };

    for (const tab of leftTabsRef.current) {
      if (tab.path && !isStillMounted(tab.path)) {
        pendingFocusRef.current[tab.id] = { resetToTop: true };
        updateTab('left', tab.id, (t) => ({ ...t, path: homeDir, selectedPaths: new Set() }));
        if (tab.id === activeLeftTabIdRef.current) {
          refreshTab('left', tab.id, homeDir, tab.showHidden);
        }
      }
    }

    for (const tab of rightTabsRef.current) {
      if (tab.path && !isStillMounted(tab.path)) {
        pendingFocusRef.current[tab.id] = { resetToTop: true };
        updateTab('right', tab.id, (t) => ({ ...t, path: homeDir, selectedPaths: new Set() }));
        if (tab.id === activeRightTabIdRef.current) {
          refreshTab('right', tab.id, homeDir, tab.showHidden);
        }
      }
    }
  }, [volumes, homeDir, updateTab, refreshTab]);

  // If active tab is currently viewing /Volumes directly, refresh it when disks change
  useEffect(() => {
    if (leftPath === '/Volumes') refreshLeft('/Volumes', { silent: true });
    if (rightPath === '/Volumes') refreshRight('/Volumes', { silent: true });
  }, [volumes, leftPath, rightPath, refreshLeft, refreshRight]);

  // Reset quick-jump buffer & hover preview when changing panel or directory
  useEffect(() => {
    clearQuickSearch();
    setHoverPreview(null);
  }, [activePane, leftPath, rightPath, activeLeftTabId, activeRightTabId, clearQuickSearch]);

  useEffect(() => {
    return () => {
      if (quickSearchTimerRef.current !== null) {
        window.clearTimeout(quickSearchTimerRef.current);
      }
    };
  }, []);

  // Trigger async recursive size calculation on item/directory
  const triggerSizeCalculation = useCallback((entry: FileEntry) => {
    if (entry.name === '..') return;
    if (!entry.is_dir) {
      setCalculatedSizes((prev) => ({ ...prev, [entry.path]: entry.size }));
      return;
    }

    setCalculatingPaths((prev) => {
      const next = new Set(prev);
      next.add(entry.path);
      return next;
    });

    api
      .calculateItemSize(entry.path)
      .then((bytes) => {
        setCalculatedSizes((prev) => ({ ...prev, [entry.path]: bytes }));
      })
      .catch((err) => {
        console.warn('Size calculation error:', err);
      })
      .finally(() => {
        setCalculatingPaths((prev) => {
          const next = new Set(prev);
          next.delete(entry.path);
          return next;
        });
      });
  }, []);

  const leftViewListing = useMemo<DirectoryListing | null>(() => {
    if (!leftListing) return null;
    return {
      ...leftListing,
      entries: sortDirectoryEntries(leftListing.entries, leftSort, calculatedSizes),
    };
  }, [leftListing, leftSort, calculatedSizes]);

  const rightViewListing = useMemo<DirectoryListing | null>(() => {
    if (!rightListing) return null;
    return {
      ...rightListing,
      entries: sortDirectoryEntries(rightListing.entries, rightSort, calculatedSizes),
    };
  }, [rightListing, rightSort, calculatedSizes]);

  const setActiveTabIndex = useCallback(
    (pane: 'left' | 'right', nextOrUpdater: number | ((prev: number) => number)) => {
      const tabId = pane === 'left' ? activeLeftTabIdRef.current : activeRightTabIdRef.current;
      if (!tabId) return;
      updateTab(pane, tabId, (t) => {
        const nextIdx =
          typeof nextOrUpdater === 'function' ? nextOrUpdater(t.selectedIndex) : nextOrUpdater;
        return { ...t, selectedIndex: nextIdx };
      });
    },
    [updateTab]
  );

  const setActiveTabSelected = useCallback(
    (pane: 'left' | 'right', nextSet: Set<string>) => {
      const tabId = pane === 'left' ? activeLeftTabIdRef.current : activeRightTabIdRef.current;
      if (!tabId) return;
      updateTab(pane, tabId, (t) => ({ ...t, selectedPaths: nextSet }));
    },
    [updateTab]
  );

  const handleSortChange = useCallback(
    (pane: 'left' | 'right', field: SortField) => {
      clearQuickSearch();
      const isLeft = pane === 'left';
      const tabId = isLeft ? activeLeftTabIdRef.current : activeRightTabIdRef.current;
      const tab = (isLeft ? leftTabsRef.current : rightTabsRef.current).find((t) => t.id === tabId);
      if (!tab) return;

      const viewListing = isLeft ? leftViewListing : rightViewListing;
      const rawListing = tab.listing;
      const curIdx = tab.selectedIndex;
      const focusedEntry = viewListing?.entries[curIdx];

      const nextDirection =
        tab.sort.field === field
          ? tab.sort.direction === 'asc'
            ? 'desc'
            : 'asc'
          : field === 'size' || field === 'modified'
          ? 'desc'
          : 'asc';

      const nextSort: SortConfig = { field, direction: nextDirection };

      updateTab(pane, tabId, (t) => {
        let nextIdx = t.selectedIndex;
        if (rawListing && focusedEntry) {
          if (focusedEntry.name === '..') {
            nextIdx = 0;
          } else {
            const reordered = sortDirectoryEntries(
              rawListing.entries,
              nextSort,
              calculatedSizesRef.current
            );
            const newIdx = reordered.findIndex((e) => e.path === focusedEntry.path);
            if (newIdx >= 0) nextIdx = newIdx;
          }
        }
        return { ...t, sort: nextSort, selectedIndex: nextIdx };
      });
    },
    [clearQuickSearch, leftViewListing, rightViewListing, updateTab]
  );

  const activeListing = activePane === 'left' ? leftViewListing : rightViewListing;
  const activeIndex = activePane === 'left' ? leftIndex : rightIndex;
  const activeSelected = activePane === 'left' ? leftSelected : rightSelected;
  const currentItem = activeListing?.entries[activeIndex];
  const oppositePath = activePane === 'left' ? rightPath : leftPath;

  // Toggle mark on item + calculate item/directory size when selected
  const handleToggleMark = (entry: FileEntry, advanceCursor = true) => {
    if (entry.name === '..') return;
    const isLeft = activePane === 'left';
    const currentSet = new Set(isLeft ? leftSelected : rightSelected);

    const isAdding = !currentSet.has(entry.path);
    if (isAdding) {
      currentSet.add(entry.path);
      triggerSizeCalculation(entry);
    } else {
      currentSet.delete(entry.path);
    }

    setActiveTabSelected(activePane, currentSet);
    if (advanceCursor) {
      const len = (isLeft ? leftViewListing?.entries.length : rightViewListing?.entries.length) || 0;
      const curIdx = isLeft ? leftIndex : rightIndex;
      if (curIdx < len - 1) {
        setActiveTabIndex(activePane, curIdx + 1);
      }
    }
  };

  // Navigate active tab of a pane to an arbitrary path
  const navigatePaneTo = useCallback(
    (pane: 'left' | 'right', destinationPath: string, focus?: PendingFocus) => {
      const tabId = pane === 'left' ? activeLeftTabIdRef.current : activeRightTabIdRef.current;
      if (!tabId) return;
      const tab = (pane === 'left' ? leftTabsRef.current : rightTabsRef.current).find(
        (t) => t.id === tabId
      );
      pendingFocusRef.current[tabId] = focus || { resetToTop: true };
      updateTab(pane, tabId, (t) => ({
        ...t,
        path: destinationPath,
        selectedPaths: new Set(),
      }));
      refreshTab(pane, tabId, destinationPath, tab?.showHidden ?? false);
    },
    [updateTab, refreshTab]
  );

  // Tab management handlers
  const handleAddTab = useCallback(
    (pane: 'left' | 'right' = activePane, customPath?: string) => {
      clearQuickSearch();
      const tabs = pane === 'left' ? leftTabsRef.current : rightTabsRef.current;
      const currentTabId =
        pane === 'left' ? activeLeftTabIdRef.current : activeRightTabIdRef.current;
      const currentTab = tabs.find((t) => t.id === currentTabId) || tabs[0];
      const basePath = customPath || currentTab?.path || homeDirRef.current || '/';
      const newTabId = `${pane}-tab-${++tabSeqRef.current}`;

      const newTab: PanelTab = {
        id: newTabId,
        path: basePath,
        listing: null,
        selectedIndex: 0,
        selectedPaths: new Set(),
        showHidden: currentTab?.showHidden ?? false,
        sort: currentTab?.sort ? { ...currentTab.sort } : { field: 'name', direction: 'asc' },
        loading: true,
      };

      pendingFocusRef.current[newTabId] = { resetToTop: true };

      if (pane === 'left') {
        setLeftTabs((prev) => [...prev, newTab]);
        setActiveLeftTabId(newTabId);
        activeLeftTabIdRef.current = newTabId;
      } else {
        setRightTabs((prev) => [...prev, newTab]);
        setActiveRightTabId(newTabId);
        activeRightTabIdRef.current = newTabId;
      }

      refreshTab(pane, newTabId, basePath, newTab.showHidden);
    },
    [activePane, clearQuickSearch, refreshTab]
  );

  const handleCloseTab = useCallback(
    (pane: 'left' | 'right' = activePane, targetTabId?: string) => {
      clearQuickSearch();
      const tabs = pane === 'left' ? leftTabsRef.current : rightTabsRef.current;
      if (tabs.length <= 1) return;

      const curActiveId =
        pane === 'left' ? activeLeftTabIdRef.current : activeRightTabIdRef.current;
      const idToClose = targetTabId || curActiveId;
      const idx = tabs.findIndex((t) => t.id === idToClose);
      if (idx < 0) return;

      const remaining = tabs.filter((t) => t.id !== idToClose);
      if (pane === 'left') {
        setLeftTabs(remaining);
        if (idToClose === curActiveId) {
          const nextTab = remaining[Math.min(idx, remaining.length - 1)];
          setActiveLeftTabId(nextTab.id);
          activeLeftTabIdRef.current = nextTab.id;
        }
      } else {
        setRightTabs(remaining);
        if (idToClose === curActiveId) {
          const nextTab = remaining[Math.min(idx, remaining.length - 1)];
          setActiveRightTabId(nextTab.id);
          activeRightTabIdRef.current = nextTab.id;
        }
      }
    },
    [activePane, clearQuickSearch]
  );

  const handleSelectTab = useCallback(
    (pane: 'left' | 'right', tabId: string) => {
      clearQuickSearch();
      const tabs = pane === 'left' ? leftTabsRef.current : rightTabsRef.current;
      const chosen = tabs.find((t) => t.id === tabId);
      if (!chosen) return;

      if (pane === 'left') {
        setActiveLeftTabId(tabId);
        activeLeftTabIdRef.current = tabId;
      } else {
        setActiveRightTabId(tabId);
        activeRightTabIdRef.current = tabId;
      }

      if (!chosen.listing || !isRemoteOrArchivePath(chosen.path)) {
        refreshTab(pane, tabId, chosen.path, chosen.showHidden, { silent: Boolean(chosen.listing) });
      }
    },
    [clearQuickSearch, refreshTab]
  );

  const handleCycleTab = useCallback(
    (pane: 'left' | 'right' = activePane, delta: 1 | -1) => {
      const tabs = pane === 'left' ? leftTabsRef.current : rightTabsRef.current;
      if (tabs.length <= 1) return;
      const curId = pane === 'left' ? activeLeftTabIdRef.current : activeRightTabIdRef.current;
      const curIdx = tabs.findIndex((t) => t.id === curId);
      const nextIdx = (curIdx + delta + tabs.length) % tabs.length;
      handleSelectTab(pane, tabs[nextIdx].id);
    },
    [activePane, handleSelectTab]
  );

  // Navigate on Enter / Double-Click / Backspace
  const handleEnter = async (entry: FileEntry) => {
    if (entry.name === '..') {
      const effectiveCurrent =
        (activePane === 'left' ? leftListing?.path || leftPath : rightListing?.path || rightPath) ||
        '';
      const exited = getExitedChildInfo(effectiveCurrent);
      navigatePaneTo(activePane, entry.path, {
        targetPath: exited.targetPath,
        targetName: exited.targetName,
      });
      return;
    }

    if (entry.is_dir) {
      navigatePaneTo(activePane, entry.path, { resetToTop: true });
      return;
    }

    if (entry.is_archive) {
      const archiveUrl = `archive://${entry.path}#`;
      navigatePaneTo(activePane, archiveUrl, { resetToTop: true });
      return;
    }

    // Regular file: open native or view
    try {
      await api.openFileNative(entry.path);
    } catch {
      handleF3View();
    }
  };

  // F1 Help
  const handleF1Help = () => setHelpOpen(true);

  // F2 Menu
  const handleF2Menu = () => {
    refreshVolumes();
    setMenuOpen(true);
  };

  // F3 View (supports huge multi-GB files via windowed chunks & HTTP 206 media streaming)
  const openF3ForPath = useCallback(async (targetPath: string) => {
    setSpacePreviewOpen(false);
    setHoverPreview(null);
    setViewState({ open: true, preview: null, loading: true });
    try {
      const preview = await api.readFilePreview(targetPath, false, 0);
      setViewState({ open: true, preview, loading: false });
    } catch (err: any) {
      alert(`Cannot preview file: ${err}`);
      setViewState({ open: false, preview: null, loading: false });
    }
  }, []);

  const handleF3View = async () => {
    if (!currentItem || currentItem.name === '..' || currentItem.is_dir) return;
    await openF3ForPath(currentItem.path);
  };

  // F4 Edit (with truncation guard for large files)
  const openF4ForPath = useCallback(async (targetPath: string, displayName?: string) => {
    try {
      const preview = await api.readFilePreview(targetPath, false, 0);
      if (preview.is_truncated) {
        setErrorAlert({
          open: true,
          title: 'FILE TROPPO GRANDE PER EDIT (F4)',
          message: `Il file "${preview.filename}" (${(preview.size / (1024 * 1024)).toFixed(
            2
          )} MB) supera il limite di modifica diretta in memoria.\nUsa F3 (View) per consultarlo rapidamente o aprilo in un editor esterno.`,
        });
        return;
      }
      setEditState({
        open: true,
        filename: displayName || preview.filename,
        path: targetPath,
        content: preview.text_content || '',
      });
    } catch (err: any) {
      alert(`Cannot open editor: ${err}`);
    }
  }, []);

  const handleF4Edit = async () => {
    if (!currentItem || currentItem.name === '..' || currentItem.is_dir) return;
    await openF4ForPath(currentItem.path, currentItem.name);
  };

  // Collect items for Copy/Move/Delete/Archive
  const getSelectedOrCurrentItems = () => {
    if (!activeListing) return { paths: [], names: [] };
    const marked = activeListing.entries.filter((e) => activeSelected.has(e.path) && e.name !== '..');
    if (marked.length > 0) {
      return {
        paths: marked.map((e) => e.path),
        names: marked.map((e) => e.name),
      };
    }
    if (currentItem && currentItem.name !== '..') {
      return {
        paths: [currentItem.path],
        names: [currentItem.name],
      };
    }
    return { paths: [], names: [] };
  };

  // F5 Copy
  const handleF5Copy = () => {
    const { paths, names } = getSelectedOrCurrentItems();
    if (paths.length === 0) return;
    setCopyMoveState({
      open: true,
      mode: 'copy',
      sources: paths,
      sourceNames: names,
      defaultDest: oppositePath,
    });
  };

  // F6 Move / Rename
  const handleF6Move = () => {
    const { paths, names } = getSelectedOrCurrentItems();
    if (paths.length === 0) return;
    setCopyMoveState({
      open: true,
      mode: 'move',
      sources: paths,
      sourceNames: names,
      defaultDest: oppositePath,
    });
  };

  // F7 MkDir
  const handleF7MkDir = () => {
    setMkdirOpen(true);
  };

  // F8 Delete
  const handleF8Delete = () => {
    const { paths, names } = getSelectedOrCurrentItems();
    if (paths.length === 0) return;
    setDeleteState({
      open: true,
      paths,
      names,
    });
  };

  // F9 Connect
  const handleF9Connect = (targetPane?: 'left' | 'right') => {
    setSiteManagerTargetPane(targetPane ?? null);
    setSiteManagerOpen(true);
  };

  // F10 Quit
  const handleF10Quit = () => {
    if (confirm('Quit Norton Commander?')) {
      window.close();
    }
  };

  // Pack Archive Modal
  const handleOpenPackArchive = () => {
    const { paths, names } = getSelectedOrCurrentItems();
    if (paths.length === 0) {
      alert('Select at least one file or folder to pack into an archive.');
      return;
    }
    const curPath = activePane === 'left' ? leftPath : rightPath;
    setArchiveState({
      open: true,
      sources: paths,
      sourceNames: names,
      currentDir: curPath,
    });
  };

  // Duplicate File / Folder Modal (Local or FTP/FTPS/SFTP)
  const handleOpenDuplicate = () => {
    if (!activeListing) return;
    const curRawPath = activePane === 'left' ? leftPath : rightPath;
    const curDisplayPath = activeListing.display_path || curRawPath;
    if (curRawPath.startsWith('archive://')) {
      setErrorAlert({
        open: true,
        title: 'ARCHIVE READ-ONLY',
        message: 'Gli archivi virtuali sono in sola lettura.\nEstrai prima i file con F5 per poterli duplicare.',
      });
      return;
    }

    const markedEntries = activeListing.entries.filter(
      (e) => activeSelected.has(e.path) && e.name !== '..'
    );
    const itemsToDup =
      markedEntries.length > 0
        ? markedEntries
        : currentItem && currentItem.name !== '..'
        ? [currentItem]
        : [];

    if (itemsToDup.length === 0) return;

    setDuplicateState({
      open: true,
      items: itemsToDup,
      currentDir: curDisplayPath,
    });
  };

  // Selection actions
  const handleSelectAll = () => {
    if (!activeListing) return;
    const validEntries = activeListing.entries.filter((e) => e.name !== '..');
    const all = new Set(validEntries.map((e) => e.path));
    validEntries.forEach((e) => triggerSizeCalculation(e));
    setActiveTabSelected(activePane, all);
  };

  const handleInvertSelect = () => {
    if (!activeListing) return;
    const inverted = new Set<string>();
    for (const e of activeListing.entries) {
      if (e.name !== '..' && !activeSelected.has(e.path)) {
        inverted.add(e.path);
        triggerSizeCalculation(e);
      }
    }
    setActiveTabSelected(activePane, inverted);
  };

  const handleClearSelect = () => {
    setActiveTabSelected(activePane, new Set());
  };

  // Numpad '*' selects all items in the active panel (or clears if all are already selected)
  const handleNumpadSelectAll = () => {
    if (!activeListing) return;
    const validEntries = activeListing.entries.filter((e) => e.name !== '..');
    if (validEntries.length === 0) return;
    const allAlreadySelected = validEntries.every((e) => activeSelected.has(e.path));
    if (allAlreadySelected) {
      handleClearSelect();
    } else {
      handleSelectAll();
    }
  };

  // Toggle Hidden per active tab
  const handleToggleHidden = () => {
    const isLeft = activePane === 'left';
    const tabId = isLeft ? activeLeftTabIdRef.current : activeRightTabIdRef.current;
    const tab = (isLeft ? leftTabsRef.current : rightTabsRef.current).find((t) => t.id === tabId);
    if (!tab) return;
    const nextHidden = !tab.showHidden;
    updateTab(activePane, tabId, (t) => ({ ...t, showHidden: nextHidden }));
    refreshTab(activePane, tabId, tab.path, nextHidden);
  };

  // Manual Refresh handlers
  const handleRefreshActive = (both = false) => {
    refreshVolumes();
    if (both) {
      refreshBoth();
    } else if (activePane === 'left') {
      refreshLeft();
    } else {
      refreshRight();
    }
  };

  const dispatchShortcutAction = (action: ShortcutActionId) => {
    clearQuickSearch();
    switch (action) {
      case 'sourceLeft':
        setSourceSelectorState({ open: true, targetPane: 'left' });
        break;
      case 'sourceRight':
        setSourceSelectorState({ open: true, targetPane: 'right' });
        break;
      case 'refreshActive':
        handleRefreshActive(false);
        break;
      case 'refreshBoth':
        handleRefreshActive(true);
        break;
      case 'newTab':
        handleAddTab(activePane);
        break;
      case 'closeTab':
        handleCloseTab(activePane);
        break;
      case 'nextTab':
        handleCycleTab(activePane, 1);
        break;
      case 'prevTab':
        handleCycleTab(activePane, -1);
        break;
      case 'switchPane':
        setActivePane((prev) => (prev === 'left' ? 'right' : 'left'));
        break;
      case 'toggleHidden':
        handleToggleHidden();
        break;
      case 'openSettings':
        setSettingsState({ open: true, section: 'shortcuts' });
        break;
      case 'duplicate':
        handleOpenDuplicate();
        break;
      case 'packArchive':
        handleOpenPackArchive();
        break;
      case 'selectAll':
        handleSelectAll();
        break;
      case 'invertSelect':
        handleInvertSelect();
        break;
      case 'clearSelect':
        handleClearSelect();
        break;
      case 'f1Help':
        handleF1Help();
        break;
      case 'f2Menu':
        handleF2Menu();
        break;
      case 'f3View':
        handleF3View();
        break;
      case 'f4Edit':
        handleF4Edit();
        break;
      case 'f5Copy':
        handleF5Copy();
        break;
      case 'f6Move':
        handleF6Move();
        break;
      case 'f7MkDir':
        handleF7MkDir();
        break;
      case 'f8Delete':
        handleF8Delete();
        break;
      case 'f9Connect':
        handleF9Connect();
        break;
      case 'f10Quit':
        handleF10Quit();
        break;
    }
  };

  // Master Global Keyboard Listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInput =
        target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';

      // Allow ESC or Enter to close error dialog
      if (errorAlert.open && (e.key === 'Escape' || e.key === 'Enter')) {
        e.preventDefault();
        setErrorAlert({ open: false, title: '', message: '' });
        return;
      }

      // When Settings or SourceSelector modal is open, they manage their own Escape/keyboard events
      if (settingsState.open || sourceSelectorState.open) {
        return;
      }

      // ESC closes open modals, Finder Quick Look preview, or clears quick-jump buffer
      if (e.key === 'Escape') {
        if (!anyModalOpen && (spacePreviewOpen || hoverPreview)) {
          e.preventDefault();
          setSpacePreviewOpen(false);
          setHoverPreview(null);
          return;
        }
        if (!anyModalOpen && quickSearch.query) {
          e.preventDefault();
          clearQuickSearch();
          return;
        }
        if (helpOpen) setHelpOpen(false);
        if (menuOpen) setMenuOpen(false);
        if (siteManagerOpen) setSiteManagerOpen(false);
        if (viewState.open) setViewState({ open: false, preview: null, loading: false });
        if (mkdirOpen) setMkdirOpen(false);
        if (deleteState.open) setDeleteState({ open: false, paths: [], names: [] });
        if (copyMoveState.open) setCopyMoveState((prev) => ({ ...prev, open: false }));
        if (duplicateState.open) setDuplicateState((prev) => ({ ...prev, open: false }));
        if (archiveState.open) setArchiveState((prev) => ({ ...prev, open: false }));
        return;
      }

      // Open Settings (Cmd+, or customized shortcut) even from non-modal inputs if matching
      const pressed = eventToShortcut(e);
      if (pressed && shortcuts.openSettings && pressed === shortcuts.openSettings && !anyModalOpen) {
        e.preventDefault();
        dispatchShortcutAction('openSettings');
        return;
      }

      // Toggle Hidden Files shortcut fallback (Cmd+. / Ctrl+H)
      if (
        !anyModalOpen &&
        ((e.metaKey && e.key === '.') || (e.ctrlKey && (e.key === 'h' || e.key === 'H')))
      ) {
        if (!shortcuts.toggleHidden || pressed === shortcuts.toggleHidden || e.ctrlKey) {
          e.preventDefault();
          handleToggleHidden();
          return;
        }
      }

      // Don't hijack panel navigation keys when a modal is open or an input is focused
      if (isInput || anyModalOpen) return;

      // 1. Check user-configurable shortcuts map
      if (pressed) {
        const matchedAction = findActionByShortcut(shortcuts, pressed);
        if (matchedAction) {
          e.preventDefault();
          dispatchShortcutAction(matchedAction);
          return;
        }
      }

      // 2. Keep built-in secondary aliases working unless explicitly overridden above
      if (e.shiftKey && e.key === 'F5') {
        e.preventDefault();
        clearQuickSearch();
        handleOpenDuplicate();
        return;
      }

      if (
        e.code === 'NumpadMultiply' ||
        (e.key === '*' && !e.metaKey && !e.ctrlKey && !e.altKey)
      ) {
        e.preventDefault();
        clearQuickSearch();
        handleNumpadSelectAll();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault();
        clearQuickSearch();
        handleSelectAll();
        return;
      }

      // Shift + Arrow keys -> Mark / unmark selection & calculate directory size!
      if (
        e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        (e.key === 'ArrowUp' ||
          e.key === 'ArrowDown' ||
          e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight')
      ) {
        e.preventDefault();
        clearQuickSearch();
        const maxIdx = (activeListing?.entries.length || 1) - 1;
        if (currentItem && currentItem.name !== '..') {
          handleToggleMark(currentItem, false);
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
          setActiveTabIndex(activePane, (prev) => Math.max(0, prev - 1));
        } else {
          setActiveTabIndex(activePane, (prev) => Math.min(maxIdx, prev + 1));
        }
        return;
      }

      // Arrow navigation
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        clearQuickSearch();
        setActiveTabIndex(activePane, (prev) => Math.max(0, prev - 1));
        return;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        clearQuickSearch();
        const maxIdx = (activeListing?.entries.length || 1) - 1;
        setActiveTabIndex(activePane, (prev) => Math.min(maxIdx, prev + 1));
        return;
      }

      if (e.key === 'PageUp') {
        e.preventDefault();
        clearQuickSearch();
        setActiveTabIndex(activePane, (prev) => Math.max(0, prev - 10));
        return;
      }

      if (e.key === 'PageDown') {
        e.preventDefault();
        clearQuickSearch();
        const maxIdx = (activeListing?.entries.length || 1) - 1;
        setActiveTabIndex(activePane, (prev) => Math.min(maxIdx, prev + 10));
        return;
      }

      if (e.key === 'Home') {
        e.preventDefault();
        clearQuickSearch();
        setActiveTabIndex(activePane, 0);
        return;
      }

      if (e.key === 'End') {
        e.preventDefault();
        clearQuickSearch();
        const maxIdx = (activeListing?.entries.length || 1) - 1;
        setActiveTabIndex(activePane, maxIdx);
        return;
      }

      // Insert still marks item; Spacebar toggles macOS Finder Quick Look Preview on opposite panel!
      if (e.key === 'Insert') {
        e.preventDefault();
        if (currentItem && currentItem.name !== '..') {
          handleToggleMark(currentItem, true);
        }
        return;
      }

      if (e.key === ' ') {
        e.preventDefault();
        if (quickSearch.query.length > 0) {
          const entries = activeListing?.entries || [];
          const candidateWithSpace = quickSearch.query + ' ';
          const { matchIndex } = resolveQuickJump(entries, candidateWithSpace, activeIndex);
          if (matchIndex >= 0) {
            setQuickSearch({ query: candidateWithSpace, matched: true });
            scheduleQuickSearchReset();
            setActiveTabIndex(activePane, matchIndex);
            return;
          }
          clearQuickSearch();
        }
        if (currentItem && currentItem.name !== '..') {
          if (!spacePreviewOpen && currentItem.is_dir) {
            triggerSizeCalculation(currentItem);
          }
          setSpacePreviewOpen((prev) => !prev);
        } else {
          setSpacePreviewOpen(false);
        }
        return;
      }

      // Enter
      if (e.key === 'Enter') {
        e.preventDefault();
        clearQuickSearch();
        if (currentItem) {
          handleEnter(currentItem);
        }
        return;
      }

      // Backspace: edit quick-jump query if active, otherwise go up to parent ('..')
      if (e.key === 'Backspace') {
        e.preventDefault();
        if (quickSearch.query.length > 0) {
          const shortened = quickSearch.query.slice(0, -1);
          if (!shortened) {
            clearQuickSearch();
          } else {
            const entries = activeListing?.entries || [];
            const { matchIndex, effectiveQuery } = resolveQuickJump(entries, shortened, 0);
            setQuickSearch({ query: effectiveQuery, matched: matchIndex >= 0 });
            scheduleQuickSearchReset();
            if (matchIndex >= 0) {
              setActiveTabIndex(activePane, matchIndex);
            }
          }
          return;
        }
        const parentEntry = activeListing?.entries.find((en) => en.name === '..');
        if (parentEntry) {
          handleEnter(parentEntry);
        }
        return;
      }

      // Type-ahead Quick Jump: printable characters jump directly to matching entry prefix
      if (
        e.key.length === 1 &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        e.key !== ' '
      ) {
        e.preventDefault();
        const entries = activeListing?.entries || [];
        const candidate = quickSearch.query + e.key;
        const { matchIndex, effectiveQuery } = resolveQuickJump(entries, candidate, activeIndex);
        setQuickSearch({ query: effectiveQuery, matched: matchIndex >= 0 });
        scheduleQuickSearchReset();
        if (matchIndex >= 0) {
          setActiveTabIndex(activePane, matchIndex);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const activePath = activePane === 'left' ? leftPath : rightPath;

  // Listen to native macOS Context Menu callbacks
  const nativeActionHandlerRef = useRef<(payload: { action: string; path: string }) => void>(
    () => {}
  );
  nativeActionHandlerRef.current = (payload) => {
    const { action, path } = payload;
    const baseName = path.replace(/\/+$/, '').split('/').pop() || path;
    switch (action) {
      case 'refresh':
        refreshBoth();
        break;
      case 'open_dir':
        navigatePaneTo(activePane, path, { resetToTop: true });
        break;
      case 'quicklook':
        setSpacePreviewOpen(true);
        break;
      case 'view':
        openF3ForPath(path);
        break;
      case 'edit':
        openF4ForPath(path, baseName);
        break;
      case 'copy':
        setCopyMoveState({
          open: true,
          mode: 'copy',
          sources: [path],
          sourceNames: [baseName],
          defaultDest: oppositePath,
        });
        break;
      case 'move':
        setCopyMoveState({
          open: true,
          mode: 'move',
          sources: [path],
          sourceNames: [baseName],
          defaultDest: oppositePath,
        });
        break;
      case 'duplicate':
        handleOpenDuplicate();
        break;
      case 'delete':
        setDeleteState({
          open: true,
          paths: [path],
          names: [baseName],
        });
        break;
    }
  };

  useEffect(() => {
    let unlistenFn: (() => void) | undefined;
    listen<{ action: string; path: string }>('native-context-action', (evt) => {
      nativeActionHandlerRef.current(evt.payload);
    })
      .then((u) => {
        unlistenFn = u;
      })
      .catch(console.warn);
    return () => {
      if (unlistenFn) unlistenFn();
    };
  }, []);

  // Compute Finder Preview target for each panel (displayed on the OPPOSITE panel!)
  const leftFinderPreview = useMemo<{ entry: FileEntry; pinned: boolean } | null>(() => {
    if (anyModalOpen) return null;
    if (spacePreviewOpen && activePane === 'right' && currentItem && currentItem.name !== '..') {
      return { entry: currentItem, pinned: true };
    }
    if (hoverPreview?.sourcePane === 'right') {
      return { entry: hoverPreview.entry, pinned: false };
    }
    return null;
  }, [anyModalOpen, spacePreviewOpen, activePane, currentItem, hoverPreview]);

  const rightFinderPreview = useMemo<{ entry: FileEntry; pinned: boolean } | null>(() => {
    if (anyModalOpen) return null;
    if (spacePreviewOpen && activePane === 'left' && currentItem && currentItem.name !== '..') {
      return { entry: currentItem, pinned: true };
    }
    if (hoverPreview?.sourcePane === 'left') {
      return { entry: hoverPreview.entry, pinned: false };
    }
    return null;
  }, [anyModalOpen, spacePreviewOpen, activePane, currentItem, hoverPreview]);

  return (
    <div className="w-screen h-screen flex flex-col bg-nc-black text-nc-white font-mono select-none overflow-hidden">
      {/* Top Header Bar */}
      <HeaderBar
        volumes={volumes}
        currentVolume={activeListing?.path || activePath}
        showHidden={activePane === 'left' ? leftShowHidden : rightShowHidden}
        refreshShortcutLabel={formatShortcutForDisplay(shortcuts.refreshActive)}
        settingsShortcutLabel={formatShortcutForDisplay(shortcuts.openSettings)}
        duplicateShortcutLabel={formatShortcutForDisplay(shortcuts.duplicate)}
        hiddenShortcutLabel={formatShortcutForDisplay(shortcuts.toggleHidden)}
        onToggleHidden={handleToggleHidden}
        onOpenMenu={handleF2Menu}
        onOpenTheme={() => setSettingsState({ open: true, section: 'colors' })}
        onOpenShortcuts={() => setSettingsState({ open: true, section: 'shortcuts' })}
        onRefreshActive={handleRefreshActive}
        onDuplicate={handleOpenDuplicate}
        onRefreshVolumes={refreshVolumes}
        onSelectVolume={(mount) => {
          navigatePaneTo(activePane, mount, { resetToTop: true });
        }}
      />

      {/* Dual Panel Workspace with Multi-Tab Support */}
      <div className="flex-1 flex p-1 space-x-1 overflow-hidden min-h-0">
        <FilePanel
          panelId="left"
          isActive={activePane === 'left'}
          listing={leftViewListing}
          selectedIndex={leftIndex}
          selectedPaths={leftSelected}
          calculatedSizes={calculatedSizes}
          calculatingPaths={calculatingPaths}
          sortConfig={leftSort}
          quickSearch={activePane === 'left' ? quickSearch : null}
          tabs={leftTabs}
          activeTabId={activeLeftTabId}
          isRefreshing={Boolean(activeLeftTab?.loading)}
          newTabShortcutLabel={formatShortcutForDisplay(shortcuts.newTab)}
          refreshShortcutLabel={formatShortcutForDisplay(shortcuts.refreshActive)}
          sourceShortcutLabel={formatShortcutForDisplay(shortcuts.sourceLeft)}
          finderPreview={leftFinderPreview}
          onHoverEntry={(en) => handleHoverEntry('left', en)}
          onContextMenuEntry={(en) => api.showContextMenu(en.path).catch(console.warn)}
          onOverlayMouseEnter={handleOverlayMouseEnter}
          onOverlayMouseLeave={handleOverlayMouseLeave}
          onCloseFinderPreview={() => {
            setSpacePreviewOpen(false);
            setHoverPreview(null);
          }}
          onOpenF3FromPreview={(en) => openF3ForPath(en.path)}
          onRefreshPanels={() => refreshBoth()}
          onSelectTab={(tabId) => handleSelectTab('left', tabId)}
          onAddTab={() => handleAddTab('left')}
          onCloseTab={(tabId) => handleCloseTab('left', tabId)}
          onRefresh={() => {
            refreshVolumes();
            refreshLeft();
          }}
          onOpenSourceSelector={() =>
            setSourceSelectorState({ open: true, targetPane: 'left' })
          }
          onSortChange={(field) => handleSortChange('left', field)}
          onSelectIndex={(idx) => {
            clearQuickSearch();
            setActiveTabIndex('left', idx);
          }}
          onToggleMark={handleToggleMark}
          onEnter={handleEnter}
          onActivate={() => setActivePane('left')}
          onNavigateTo={(p) => navigatePaneTo('left', p, { resetToTop: true })}
        />

        <FilePanel
          panelId="right"
          isActive={activePane === 'right'}
          listing={rightViewListing}
          selectedIndex={rightIndex}
          selectedPaths={rightSelected}
          calculatedSizes={calculatedSizes}
          calculatingPaths={calculatingPaths}
          sortConfig={rightSort}
          quickSearch={activePane === 'right' ? quickSearch : null}
          tabs={rightTabs}
          activeTabId={activeRightTabId}
          isRefreshing={Boolean(activeRightTab?.loading)}
          newTabShortcutLabel={formatShortcutForDisplay(shortcuts.newTab)}
          refreshShortcutLabel={formatShortcutForDisplay(shortcuts.refreshActive)}
          sourceShortcutLabel={formatShortcutForDisplay(shortcuts.sourceRight)}
          finderPreview={rightFinderPreview}
          onHoverEntry={(en) => handleHoverEntry('right', en)}
          onContextMenuEntry={(en) => api.showContextMenu(en.path).catch(console.warn)}
          onOverlayMouseEnter={handleOverlayMouseEnter}
          onOverlayMouseLeave={handleOverlayMouseLeave}
          onCloseFinderPreview={() => {
            setSpacePreviewOpen(false);
            setHoverPreview(null);
          }}
          onOpenF3FromPreview={(en) => openF3ForPath(en.path)}
          onRefreshPanels={() => refreshBoth()}
          onSelectTab={(tabId) => handleSelectTab('right', tabId)}
          onAddTab={() => handleAddTab('right')}
          onCloseTab={(tabId) => handleCloseTab('right', tabId)}
          onRefresh={() => {
            refreshVolumes();
            refreshRight();
          }}
          onOpenSourceSelector={() =>
            setSourceSelectorState({ open: true, targetPane: 'right' })
          }
          onSortChange={(field) => handleSortChange('right', field)}
          onSelectIndex={(idx) => {
            clearQuickSearch();
            setActiveTabIndex('right', idx);
          }}
          onToggleMark={handleToggleMark}
          onEnter={handleEnter}
          onActivate={() => setActivePane('right')}
          onNavigateTo={(p) => navigatePaneTo('right', p, { resetToTop: true })}
        />
      </div>

      {/* Integrated Shell Prompt */}
      <ShellPrompt
        currentPath={activePath}
        onExecute={async (cmd) => {
          const res = await api.executeShellCommand(activePath, cmd);
          await refreshBoth();
          return res;
        }}
      />

      {/* Permanent F1-F10 Function Keys Bar */}
      <FunctionBar
        onF1={handleF1Help}
        onF2={handleF2Menu}
        onF3={handleF3View}
        onF4={handleF4Edit}
        onF5={handleF5Copy}
        onF6={handleF6Move}
        onF7={handleF7MkDir}
        onF8={handleF8Delete}
        onF9={() => handleF9Connect()}
        onF10={handleF10Quit}
      />

      {/* Modals */}
      {helpOpen && <HelpModal shortcuts={shortcuts} onClose={() => setHelpOpen(false)} />}

      {menuOpen && (
        <MenuModal
          volumes={volumes}
          homeDir={homeDir}
          onNavigate={(p) => {
            navigatePaneTo(activePane, p, { resetToTop: true });
          }}
          onRefreshActive={() => handleRefreshActive(false)}
          onRefreshBoth={() => handleRefreshActive(true)}
          onNewTab={() => handleAddTab(activePane)}
          onOpenSourceLeft={() => setSourceSelectorState({ open: true, targetPane: 'left' })}
          onOpenSourceRight={() => setSourceSelectorState({ open: true, targetPane: 'right' })}
          onDuplicate={handleOpenDuplicate}
          onPackArchive={handleOpenPackArchive}
          onSelectAll={handleSelectAll}
          onInvertSelect={handleInvertSelect}
          onClearSelect={handleClearSelect}
          onOpenSiteManager={() => handleF9Connect()}
          onOpenTheme={() => setSettingsState({ open: true, section: 'colors' })}
          onOpenShortcuts={() => setSettingsState({ open: true, section: 'shortcuts' })}
          onClose={() => setMenuOpen(false)}
        />
      )}

      {sourceSelectorState.open && (
        <SourceSelectorModal
          initialTargetPane={sourceSelectorState.targetPane}
          leftCurrentPath={leftPath}
          rightCurrentPath={rightPath}
          volumes={volumes}
          homeDir={homeDir}
          onSelectLocalPath={(pane, path) => {
            setActivePane(pane);
            navigatePaneTo(pane, path, { resetToTop: true });
          }}
          onConnectRemoteSite={(pane, mountUrl) => {
            setActivePane(pane);
            navigatePaneTo(pane, mountUrl, { resetToTop: true });
          }}
          onOpenSiteManager={(pane) => {
            setActivePane(pane);
            handleF9Connect(pane);
          }}
          onRefreshVolumes={refreshVolumes}
          onClose={() => setSourceSelectorState((prev) => ({ ...prev, open: false }))}
        />
      )}

      {settingsState.open && (
        <SettingsModal
          initialSection={settingsState.section}
          initialTheme={themeColors}
          initialShortcuts={shortcuts}
          onSaveTheme={(newTheme) => {
            setThemeColors(newTheme);
            saveThemeToStorage(newTheme);
          }}
          onSaveShortcuts={(newShortcuts) => {
            setShortcuts(newShortcuts);
            saveShortcutsToStorage(newShortcuts);
          }}
          onClose={() => setSettingsState((prev) => ({ ...prev, open: false }))}
        />
      )}

      {viewState.open && (
        <ViewModal
          preview={viewState.preview}
          loading={viewState.loading}
          onClose={() => setViewState({ open: false, preview: null, loading: false })}
        />
      )}

      {editState.open && (
        <EditModal
          filename={editState.filename}
          initialContent={editState.content}
          onSave={async (newContent) => {
            await api.saveFileContent(editState.path, newContent);
            await refreshBoth();
          }}
          onClose={() => setEditState({ open: false, filename: '', path: '', content: '' })}
        />
      )}

      {copyMoveState.open && (
        <CopyMoveModal
          mode={copyMoveState.mode}
          sourceNames={copyMoveState.sourceNames}
          defaultDest={copyMoveState.defaultDest}
          onConfirm={async (destDir, overwrite) => {
            if (copyMoveState.mode === 'copy') {
              await api.copyItems(copyMoveState.sources, destDir, overwrite);
              handleClearSelect();
            } else {
              await api.moveItems(copyMoveState.sources, destDir, overwrite);
              handleClearSelect();
            }
            await refreshBoth();
          }}
          onClose={() => setCopyMoveState((prev) => ({ ...prev, open: false }))}
        />
      )}

      {mkdirOpen && (
        <MkDirModal
          currentDir={activePath}
          onCreate={async (dirName) => {
            await api.createDirectory(activePath, dirName);
            await refreshBoth();
          }}
          onClose={() => setMkdirOpen(false)}
        />
      )}

      {deleteState.open && (
        <DeleteModal
          names={deleteState.names}
          onConfirm={async (permanent) => {
            await api.deleteItems(deleteState.paths, permanent);
            handleClearSelect();
            await refreshBoth();
          }}
          onClose={() => setDeleteState({ open: false, paths: [], names: [] })}
        />
      )}

      {siteManagerOpen && (
        <SiteManagerModal
          onConnect={(mountUrl) => {
            const target = siteManagerTargetPane || activePane;
            setActivePane(target);
            navigatePaneTo(target, mountUrl, { resetToTop: true });
            setSiteManagerTargetPane(null);
          }}
          onClose={() => {
            setSiteManagerTargetPane(null);
            setSiteManagerOpen(false);
          }}
        />
      )}

      {duplicateState.open && (
        <DuplicateModal
          currentDir={duplicateState.currentDir}
          items={duplicateState.items}
          existingEntries={activeListing?.entries || []}
          onConfirm={async (newName) => {
            const createdNames = await api.duplicateItems(
              duplicateState.items.map((i) => i.path),
              newName
            );
            const activeTabId =
              activePane === 'left' ? activeLeftTabIdRef.current : activeRightTabIdRef.current;
            if (createdNames.length > 0 && activeTabId) {
              pendingFocusRef.current[activeTabId] = {
                targetName: createdNames[createdNames.length - 1],
              };
            }
            await refreshBoth();
          }}
          onClose={() => setDuplicateState((prev) => ({ ...prev, open: false }))}
        />
      )}

      {archiveState.open && (
        <ArchiveModal
          sourceNames={archiveState.sourceNames}
          currentDir={archiveState.currentDir}
          onConfirm={async (archivePath, archiveType) => {
            await api.createArchive(archiveState.sources, archivePath, archiveType);
            await refreshBoth();
          }}
          onClose={() => setArchiveState((prev) => ({ ...prev, open: false }))}
        />
      )}

      {/* Global Retro DOS Error Dialog */}
      {errorAlert.open && (
        <div className="fixed inset-0 bg-nc-black/85 flex items-center justify-center p-3 z-50 font-mono select-none">
          <div className="bg-nc-blue border-4 border-nc-brightred text-nc-white w-full max-w-lg shadow-2xl flex flex-col">
            <div className="bg-nc-brightred text-nc-white px-3 py-1 font-black text-xs flex justify-between items-center">
              <span>⚠️ {errorAlert.title}</span>
              <button
                onClick={() => setErrorAlert({ open: false, title: '', message: '' })}
                className="bg-nc-black text-nc-white hover:bg-nc-yellow hover:text-nc-black px-1.5 py-0.5 text-xs font-bold"
              >
                ✕ ESC
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="text-xs font-mono whitespace-pre-wrap bg-nc-darkblue p-3 border border-nc-cyan text-nc-yellow leading-relaxed max-h-60 overflow-y-auto">
                {errorAlert.message}
              </div>
              <div className="flex justify-end pt-2">
                <button
                  onClick={() => setErrorAlert({ open: false, title: '', message: '' })}
                  className="bg-nc-yellow text-nc-black hover:bg-nc-white font-black px-5 py-1.5 text-xs border border-nc-black shadow"
                  autoFocus
                >
                  OK (ENTER / ESC)
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
