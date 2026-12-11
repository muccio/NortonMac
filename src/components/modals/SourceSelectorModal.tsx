import React, { useEffect, useState, useMemo, useRef, useCallback } from 'react';
import { api } from '../../api';
import { SiteConfig, VolumeInfo } from '../../types';

interface SourceSelectorModalProps {
  initialTargetPane: 'left' | 'right';
  leftCurrentPath: string;
  rightCurrentPath: string;
  volumes: VolumeInfo[];
  homeDir: string;
  onSelectLocalPath: (pane: 'left' | 'right', path: string) => void;
  onConnectRemoteSite: (pane: 'left' | 'right', mountUrl: string) => void;
  onOpenSiteManager: (pane: 'left' | 'right') => void;
  onRefreshVolumes: () => void;
  onClose: () => void;
}

type SourceItem =
  | {
      kind: 'volume';
      key: string;
      icon: string;
      label: string;
      detail: string;
      path: string;
    }
  | {
      kind: 'remote';
      key: string;
      icon: string;
      label: string;
      detail: string;
      site: SiteConfig;
    }
  | {
      kind: 'quick';
      key: string;
      icon: string;
      label: string;
      detail: string;
      path: string;
    }
  | {
      kind: 'manage-sites';
      key: string;
      icon: string;
      label: string;
      detail: string;
    };

function formatSpaceFree(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB free`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(0)} MB free`;
  }
  return `${Math.round(bytes / 1024)} KB free`;
}

export const SourceSelectorModal: React.FC<SourceSelectorModalProps> = ({
  initialTargetPane,
  leftCurrentPath,
  rightCurrentPath,
  volumes,
  homeDir,
  onSelectLocalPath,
  onConnectRemoteSite,
  onOpenSiteManager,
  onRefreshVolumes,
  onClose,
}) => {
  const [targetPane, setTargetPane] = useState<'left' | 'right'>(initialTargetPane);
  const [savedSites, setSavedSites] = useState<SiteConfig[]>([]);
  const [cursorIdx, setCursorIdx] = useState<number>(0);
  const [connectingSiteId, setConnectingSiteId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    onRefreshVolumes();
    api
      .getSavedSites()
      .then((sites) => setSavedSites(sites))
      .catch((err) => console.warn('Failed to load saved sites:', err));
  }, [onRefreshVolumes]);

  const isCloudVolume = (mp: string) =>
    mp.includes('/Library/CloudStorage/') || mp.includes('/Mobile Documents/com~apple~CloudDocs');

  const diskVolumes = useMemo(
    () => volumes.filter((v) => !isCloudVolume(v.mount_point)),
    [volumes]
  );
  const cloudVolumes = useMemo(
    () => volumes.filter((v) => isCloudVolume(v.mount_point)),
    [volumes]
  );

  const items = useMemo<SourceItem[]>(() => {
    const list: SourceItem[] = [];

    for (const v of diskVolumes) {
      const freeText = formatSpaceFree(v.available_space);
      list.push({
        kind: 'volume',
        key: `vol-${v.mount_point}`,
        icon: v.is_removable ? '⏏' : '💾',
        label: v.name,
        detail: `${v.mount_point}${freeText ? `  •  ${freeText}` : ''}`,
        path: v.mount_point,
      });
    }

    for (const v of cloudVolumes) {
      const freeText = formatSpaceFree(v.available_space);
      list.push({
        kind: 'volume',
        key: `cloud-${v.mount_point}`,
        icon: '☁️',
        label: v.name,
        detail: freeText || v.mount_point,
        path: v.mount_point,
      });
    }

    for (const site of savedSites) {
      list.push({
        kind: 'remote',
        key: `site-${site.id}`,
        icon: '🌐',
        label: `${site.name} (${site.protocol.toUpperCase()})`,
        detail: `${site.username ? `${site.username}@` : ''}${site.host}:${site.port}${site.default_path || '/'}`,
        site,
      });
    }

    const quickFolders = [
      { label: 'Home (~)', path: homeDir || '/', icon: '🏠' },
      { label: 'Desktop', path: `${homeDir}/Desktop`, icon: '🖥️' },
      { label: 'Documents', path: `${homeDir}/Documents`, icon: '📁' },
      { label: 'Downloads', path: `${homeDir}/Downloads`, icon: '⬇️' },
      { label: 'Applications', path: '/Applications', icon: '🧩' },
      { label: 'Volumes (/Volumes)', path: '/Volumes', icon: '💿' },
      { label: 'Root (/)', path: '/', icon: '🗄️' },
    ];

    for (const q of quickFolders) {
      if (!q.path) continue;
      list.push({
        kind: 'quick',
        key: `quick-${q.path}`,
        icon: q.icon,
        label: q.label,
        detail: q.path,
        path: q.path,
      });
    }

    list.push({
      kind: 'manage-sites',
      key: 'manage-sites',
      icon: '⚙️',
      label: 'Apri Gestore Siti SFTP / FTP (F9)...',
      detail: 'Configura o importa nuovi server remoti',
    });

    return list;
  }, [diskVolumes, cloudVolumes, savedSites, homeDir]);

  const currentPanePath = targetPane === 'left' ? leftCurrentPath : rightCurrentPath;

  // Highlight active volume/location when opening or switching target pane
  useEffect(() => {
    if (items.length === 0) return;
    let bestIdx = 0;
    let bestLen = -1;

    items.forEach((it, idx) => {
      if (it.kind === 'volume' || it.kind === 'quick') {
        const p = it.path;
        if (currentPanePath === p || (p !== '/' && currentPanePath.startsWith(`${p}/`))) {
          if (p.length > bestLen) {
            bestLen = p.length;
            bestIdx = idx;
          }
        }
      } else if (it.kind === 'remote') {
        const prefix = `${it.site.protocol}://${it.site.id}/`;
        if (currentPanePath.startsWith(prefix)) {
          bestIdx = idx;
          bestLen = 9999;
        }
      }
    });

    setCursorIdx(bestIdx);
  }, [targetPane, currentPanePath, items.length]);

  useEffect(() => {
    const el = rowRefs.current[cursorIdx];
    if (el) {
      el.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }
  }, [cursorIdx]);

  const activateItem = useCallback(
    async (item: SourceItem) => {
      if (connectingSiteId) return;
      setErrorMsg('');

      if (item.kind === 'volume' || item.kind === 'quick') {
        onSelectLocalPath(targetPane, item.path);
        onClose();
        return;
      }

      if (item.kind === 'manage-sites') {
        onClose();
        onOpenSiteManager(targetPane);
        return;
      }

      if (item.kind === 'remote') {
        setConnectingSiteId(item.site.id);
        try {
          const mountUrl = await api.connectSite(item.site.id);
          onConnectRemoteSite(targetPane, mountUrl);
          onClose();
        } catch (err: any) {
          setErrorMsg(
            `Connessione fallita (${item.site.name}): ${
              typeof err === 'string' ? err : err?.message || String(err)
            }`
          );
          setConnectingSiteId(null);
        }
      }
    },
    [
      connectingSiteId,
      targetPane,
      onSelectLocalPath,
      onConnectRemoteSite,
      onOpenSiteManager,
      onClose,
    ]
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      if (connectingSiteId) return;

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setCursorIdx((prev) => (prev > 0 ? prev - 1 : items.length - 1));
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        setCursorIdx((prev) => (prev < items.length - 1 ? prev + 1 : 0));
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        setTargetPane('left');
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        setTargetPane('right');
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        setTargetPane((prev) => (prev === 'left' ? 'right' : 'left'));
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        const chosen = items[cursorIdx];
        if (chosen) {
          activateItem(chosen);
        }
        return;
      }

      // 1-9 quick pick
      if (/^[1-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const idx = parseInt(e.key, 10) - 1;
        if (idx >= 0 && idx < items.length) {
          e.preventDefault();
          e.stopPropagation();
          setCursorIdx(idx);
          activateItem(items[idx]);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [items, cursorIdx, connectingSiteId, activateItem, onClose]);

  const disksCount = diskVolumes.length;
  const cloudsStart = disksCount;
  const cloudsCount = cloudVolumes.length;
  const remotesStart = disksCount + cloudsCount;
  const quicksStart = remotesStart + savedSites.length;

  return (
    <div className="fixed inset-0 bg-nc-black/80 flex items-center justify-center p-4 z-50 font-mono select-none">
      <div className="bg-nc-blue border-4 border-nc-brightcyan text-nc-white max-w-xl w-full shadow-2xl flex flex-col max-h-[82vh]">
        {/* Header */}
        <div className="bg-nc-cyan text-nc-black px-3 py-1.5 font-black text-xs flex justify-between items-center">
          <span>
            SELEZIONA SORGENTE — TAB ATTIVO{' '}
            {targetPane === 'left' ? 'SINISTRO (⌥F1)' : 'DESTRO (⌥F2)'}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="bg-nc-red text-nc-white hover:bg-nc-brightred px-2 py-0.5 text-[11px] font-bold"
          >
            ✕ ESC
          </button>
        </div>

        {/* Pane Switcher */}
        <div className="grid grid-cols-2 bg-nc-darkblue border-b border-nc-cyan text-xs font-bold">
          <button
            type="button"
            onClick={() => setTargetPane('left')}
            className={`py-1.5 px-3 text-left border-r border-nc-cyan flex items-center justify-between transition-colors ${
              targetPane === 'left'
                ? 'bg-nc-yellow text-nc-black font-black'
                : 'text-nc-brightcyan hover:bg-nc-blue'
            }`}
          >
            <span>◀ PANNELLO SINISTRO (⌥F1)</span>
            <span className="text-[10px] opacity-80 truncate max-w-[140px]">
              {leftCurrentPath}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setTargetPane('right')}
            className={`py-1.5 px-3 text-left flex items-center justify-between transition-colors ${
              targetPane === 'right'
                ? 'bg-nc-yellow text-nc-black font-black'
                : 'text-nc-brightcyan hover:bg-nc-blue'
            }`}
          >
            <span>PANNELLO DESTRO (⌥F2) ▶</span>
            <span className="text-[10px] opacity-80 truncate max-w-[140px]">
              {rightCurrentPath}
            </span>
          </button>
        </div>

        {/* Source List */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1 bg-nc-darkblue">
          {items.map((item, idx) => {
            const isSelected = idx === cursorIdx;
            const isConnecting = item.kind === 'remote' && connectingSiteId === item.site.id;

            let sectionHeader: string | null = null;
            if (idx === 0 && disksCount > 0) {
              sectionHeader = 'DISCHI & VOLUMI MONTATI';
            } else if (idx === cloudsStart && cloudsCount > 0) {
              sectionHeader = 'CLOUD & GOOGLE DRIVE (FINDER)';
            } else if (idx === remotesStart && savedSites.length > 0) {
              sectionHeader = 'SERVER REMOTI SALVATI (FTP / FTPS / SFTP)';
            } else if (idx === quicksStart) {
              sectionHeader = 'CARTELLE RAPIDE MAC';
            }

            return (
              <React.Fragment key={item.key}>
                {sectionHeader && (
                  <div className="text-[10px] font-black text-nc-yellow border-b border-nc-cyan/30 px-1 pt-1.5 pb-0.5 uppercase tracking-wider">
                    {sectionHeader}
                  </div>
                )}
                <button
                  ref={(el) => {
                    rowRefs.current[idx] = el;
                  }}
                  type="button"
                  disabled={Boolean(connectingSiteId)}
                  onMouseEnter={() => setCursorIdx(idx)}
                  onClick={() => activateItem(item)}
                  className={`w-full text-left px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 border transition-colors ${
                    isSelected
                      ? 'bg-nc-cursorbg text-nc-cursortext border-nc-white font-bold'
                      : 'bg-nc-blue/60 text-nc-white border-transparent hover:border-nc-cyan/60'
                  }`}
                >
                  <div className="flex items-center space-x-2 min-w-0 flex-1">
                    <span className="text-[10px] opacity-70 w-4 text-right flex-shrink-0">
                      {idx < 9 ? `${idx + 1}.` : ''}
                    </span>
                    <span className="flex-shrink-0">{item.icon}</span>
                    <span className="truncate font-bold">{item.label}</span>
                  </div>
                  <div
                    className={`text-[10px] truncate max-w-[240px] ${
                      isSelected ? 'text-nc-cursortext opacity-90' : 'text-nc-gray'
                    }`}
                  >
                    {isConnecting ? '⏳ Connessione...' : item.detail}
                  </div>
                </button>
              </React.Fragment>
            );
          })}
        </div>

        {errorMsg && (
          <div className="bg-nc-red text-nc-white px-3 py-1.5 text-xs font-bold text-center break-words border-t border-nc-white/30">
            {errorMsg}
          </div>
        )}

        {/* Footer Hints */}
        <div className="bg-nc-cyan text-nc-black px-3 py-1 text-[11px] font-bold flex justify-between items-center">
          <span>↑↓ Naviga • 1-9 Rapido • ←→ / Tab Cambia Pannello • Enter Apri</span>
          <span>ESC Chiudi</span>
        </div>
      </div>
    </div>
  );
};
