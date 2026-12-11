import React, { useEffect, useRef } from 'react';
import { DirectoryListing, FileEntry, PanelTab, SortConfig, SortField } from '../types';
import { FinderPreviewOverlay } from './FinderPreviewOverlay';

interface FilePanelProps {
  panelId: 'left' | 'right';
  isActive: boolean;
  listing: DirectoryListing | null;
  selectedIndex: number;
  selectedPaths: Set<string>;
  calculatedSizes: Record<string, number>;
  calculatingPaths: Set<string>;
  sortConfig: SortConfig;
  quickSearch?: { query: string; matched: boolean } | null;
  tabs?: PanelTab[];
  activeTabId?: string;
  isRefreshing?: boolean;
  newTabShortcutLabel?: string;
  refreshShortcutLabel?: string;
  sourceShortcutLabel?: string;
  finderPreview?: { entry: FileEntry; pinned: boolean } | null;
  onHoverEntry?: (entry: FileEntry | null) => void;
  onContextMenuEntry?: (entry: FileEntry) => void;
  onOverlayMouseEnter?: () => void;
  onOverlayMouseLeave?: () => void;
  onCloseFinderPreview?: () => void;
  onOpenF3FromPreview?: (entry: FileEntry) => void;
  onRefreshPanels?: () => void;
  onSelectTab?: (tabId: string) => void;
  onAddTab?: () => void;
  onCloseTab?: (tabId: string) => void;
  onRefresh?: () => void;
  onOpenSourceSelector?: () => void;
  onSortChange: (field: SortField) => void;
  onSelectIndex: (idx: number) => void;
  onToggleMark: (entry: FileEntry, advanceCursor?: boolean) => void;
  onEnter: (entry: FileEntry) => void;
  onActivate: () => void;
  onNavigateTo?: (path: string) => void;
}

function getTabShortLabel(tab: PanelTab): { icon: string; name: string } {
  const p = tab.path || '';
  if (p.startsWith('archive://')) {
    const afterHash = p.split('#')[1]?.replace(/^\/+|\/+$/g, '') || '';
    if (afterHash) {
      const seg = afterHash.split('/').pop() || afterHash;
      return { icon: '📦', name: seg };
    }
    const archFile = p.slice('archive://'.length).split('#')[0];
    return { icon: '📦', name: archFile.split('/').pop() || 'Archivio' };
  }
  if (p.startsWith('ftp://') || p.startsWith('ftps://') || p.startsWith('sftp://')) {
    const rest = p.replace(/^(ftp|ftps|sftp):\/\//, '');
    const slashIdx = rest.indexOf('/');
    const remotePath = slashIdx >= 0 ? rest.slice(slashIdx) : '/';
    const clean = remotePath.replace(/\/+$/, '');
    const name = !clean || clean === '/' ? tab.listing?.volume_name || '/' : clean.split('/').pop() || '/';
    return { icon: '🌐', name };
  }
  const clean = p.replace(/\/+$/, '');
  if (!clean) return { icon: '💾', name: '/' };
  const name = clean.split('/').pop() || clean;
  return { icon: '📁', name };
}

export const FilePanel: React.FC<FilePanelProps> = ({
  panelId,
  isActive,
  listing,
  selectedIndex,
  selectedPaths,
  calculatedSizes,
  calculatingPaths,
  sortConfig,
  quickSearch,
  tabs = [],
  activeTabId,
  isRefreshing = false,
  newTabShortcutLabel,
  refreshShortcutLabel,
  sourceShortcutLabel,
  finderPreview = null,
  onHoverEntry,
  onContextMenuEntry,
  onOverlayMouseEnter,
  onOverlayMouseLeave,
  onCloseFinderPreview,
  onOpenF3FromPreview,
  onRefreshPanels,
  onSelectTab,
  onAddTab,
  onCloseTab,
  onRefresh,
  onOpenSourceSelector,
  onSortChange,
  onSelectIndex,
  onToggleMark,
  onEnter,
  onActivate,
}) => {
  const tableRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const prevScrollKeyRef = useRef<string>('');

  // Keep active/focused row visible when cursor, active state, path, or active tab changes
  useEffect(() => {
    const scrollKey = `${activeTabId || ''}|${listing?.path || ''}|${selectedIndex}|${isActive}`;
    if (prevScrollKeyRef.current === scrollKey) return;
    prevScrollKeyRef.current = scrollKey;

    const el = rowRefs.current[selectedIndex];
    if (el) {
      el.scrollIntoView({
        block: 'nearest',
        behavior: 'auto',
      });
    }
  }, [selectedIndex, isActive, listing?.path, activeTabId]);

  const formatBytesCompact = (bytes: number) => {
    if (bytes >= 1024 * 1024 * 1024) return (bytes / (1024 * 1024 * 1024)).toFixed(2) + 'G';
    if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + 'M';
    if (bytes >= 1024) return (bytes / 1024).toFixed(1) + 'k';
    return bytes.toLocaleString() + ' B';
  };

  const formatSize = (entry: FileEntry) => {
    if (entry.name === '..') return '<UP-DIR>';
    if (calculatingPaths.has(entry.path)) return '⏳ CALC...';
    if (entry.is_dir) {
      if (calculatedSizes[entry.path] !== undefined) {
        return formatBytesCompact(calculatedSizes[entry.path]);
      }
      return '<DIR>';
    }
    return formatBytesCompact(entry.size);
  };

  const formatDiskSpace = (bytes: number) => {
    if (bytes === 0) return '0 B';
    if (bytes >= 1024 * 1024 * 1024) {
      return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    }
    if (bytes >= 1024 * 1024) {
      return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    }
    if (bytes >= 1024) {
      return `${(bytes / 1024).toFixed(1)} KB`;
    }
    return `${bytes.toLocaleString()} B`;
  };

  const entries = listing?.entries || [];
  const markedEntries = entries.filter((e) => selectedPaths.has(e.path) && e.name !== '..');
  const selectedCount = markedEntries.length;
  const selectedBytes = markedEntries.reduce((acc, curr) => {
    const sz =
      curr.is_dir && calculatedSizes[curr.path] !== undefined
        ? calculatedSizes[curr.path]
        : curr.size;
    return acc + sz;
  }, 0);
  const anyCalculating = markedEntries.some((e) => calculatingPaths.has(e.path));

  const borderColor = isActive ? 'border-nc-brightcyan' : 'border-nc-cyan';
  const headerBg = isActive ? 'bg-nc-cyan text-nc-black' : 'bg-nc-darkblue text-nc-cyan';

  return (
    <div
      onClick={onActivate}
      className={`flex-1 flex flex-col h-full bg-nc-blue border-2 ${borderColor} font-mono text-xs select-none overflow-hidden relative shadow-inner`}
    >
      {/* Top Header Bar */}
      <div className={`${headerBg} px-2 py-0.5 font-bold flex items-center justify-between border-b border-nc-cyan gap-1`}>
        <div className="truncate flex-1 font-bold" title={listing?.display_path || ''}>
          {panelId === 'left' ? 'LEFT: ' : 'RIGHT: '}
          <span className={isActive ? 'text-nc-yellow bg-nc-darkblue/80 px-1 rounded-sm' : 'text-nc-yellow'}>
            {listing?.display_path || 'Loading...'}
          </span>
        </div>
        <div className="flex items-center space-x-1 flex-shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onActivate();
              onOpenSourceSelector?.();
            }}
            className="text-[10px] uppercase px-1.5 py-0.2 bg-nc-darkblue text-nc-white hover:bg-nc-yellow hover:text-nc-black rounded border border-nc-cyan/60 transition-colors"
            title={`Seleziona sorgente ${panelId === 'left' ? 'Sinistra' : 'Destra'}${
              sourceShortcutLabel ? ` (${sourceShortcutLabel})` : ''
            }`}
          >
            {listing?.volume_name || 'DISK'}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onActivate();
              onRefresh?.();
            }}
            className={`text-[11px] font-black px-1.5 py-0 bg-nc-darkblue text-nc-brightcyan hover:bg-nc-yellow hover:text-nc-black rounded border border-nc-cyan/60 transition-colors ${
              isRefreshing ? 'animate-spin text-nc-yellow' : ''
            }`}
            title={`Aggiorna pannello${refreshShortcutLabel ? ` (${refreshShortcutLabel})` : ''}`}
          >
            ↻
          </button>
        </div>
      </div>

      {/* Folder Tabs Bar */}
      {tabs.length > 0 && (
        <div className="bg-nc-black/90 border-b border-nc-cyan/70 px-1 py-0.5 flex items-center gap-1 overflow-x-auto no-scrollbar">
          {tabs.map((tab) => {
            const isTabActive = tab.id === activeTabId;
            const { icon, name } = getTabShortLabel(tab);
            const canClose = tabs.length > 1;

            return (
              <div
                key={tab.id}
                onClick={(e) => {
                  e.stopPropagation();
                  onActivate();
                  onSelectTab?.(tab.id);
                }}
                onMouseDown={(e) => {
                  if (e.button === 1 && canClose) {
                    e.preventDefault();
                    e.stopPropagation();
                    onCloseTab?.(tab.id);
                  }
                }}
                title={tab.listing?.display_path || tab.path}
                className={`group flex items-center gap-1 px-1.5 py-[1px] border text-[10px] cursor-pointer max-w-[165px] flex-shrink-0 transition-colors ${
                  isTabActive
                    ? isActive
                      ? 'bg-nc-cyan text-nc-black border-nc-white font-black'
                      : 'bg-nc-blue text-nc-yellow border-nc-brightcyan font-bold'
                    : 'bg-nc-darkblue text-nc-gray border-nc-cyan/40 hover:text-nc-white hover:border-nc-cyan'
                }`}
              >
                <span className="flex-shrink-0">{icon}</span>
                <span className="truncate">{name}</span>
                {tab.loading && (
                  <span className="text-[9px] animate-pulse flex-shrink-0">↻</span>
                )}
                {canClose && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab?.(tab.id);
                    }}
                    title="Chiudi tab"
                    className={`ml-0.5 px-0.5 leading-none rounded-sm font-black flex-shrink-0 ${
                      isTabActive && isActive
                        ? 'text-nc-black/80 hover:bg-nc-red hover:text-nc-white'
                        : 'text-nc-gray hover:bg-nc-red hover:text-nc-white'
                    }`}
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onActivate();
              onAddTab?.();
            }}
            title={`Nuovo Tab${newTabShortcutLabel ? ` (${newTabShortcutLabel})` : ''}`}
            className="px-1.5 py-[1px] text-[10px] font-black bg-nc-darkblue text-nc-brightcyan border border-nc-cyan/60 hover:bg-nc-yellow hover:text-nc-black flex-shrink-0 transition-colors"
          >
            +
          </button>
        </div>
      )}

      {/* Column Headers (Clickable for Sorting) */}
      <div className="bg-nc-darkblue text-nc-brightcyan font-bold grid grid-cols-12 px-2 py-0.5 border-b border-nc-cyan text-[11px]">
        <div className="col-span-5 border-r border-nc-cyan/40 pr-1 flex items-center justify-between gap-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onActivate();
              onSortChange('name');
            }}
            className={`flex items-center gap-1 hover:text-nc-yellow transition-colors truncate ${
              sortConfig.field === 'name' ? 'text-nc-yellow underline decoration-nc-cyan/70' : ''
            }`}
            title="Ordina per nome (A-Z / Z-A)"
          >
            <span>Name</span>
            {sortConfig.field === 'name' && (
              <span className="text-[10px]">{sortConfig.direction === 'asc' ? '▲' : '▼'}</span>
            )}
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onActivate();
              onSortChange('ext');
            }}
            className={`px-1 rounded text-[10px] hover:text-nc-yellow transition-colors flex-shrink-0 ${
              sortConfig.field === 'ext'
                ? 'bg-nc-cyan/20 text-nc-yellow border border-nc-yellow/60'
                : 'text-nc-cyan/90 hover:bg-nc-cyan/10'
            }`}
            title="Ordina per estensione (.ext)"
          >
            Ext{sortConfig.field === 'ext' ? (sortConfig.direction === 'asc' ? '▲' : '▼') : ''}
          </button>
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onActivate();
            onSortChange('size');
          }}
          className={`col-span-2 text-right border-r border-nc-cyan/40 px-1 flex items-center justify-end gap-1 hover:text-nc-yellow transition-colors ${
            sortConfig.field === 'size' ? 'text-nc-yellow underline decoration-nc-cyan/70' : ''
          }`}
          title="Ordina per dimensione"
        >
          <span>Size</span>
          {sortConfig.field === 'size' && (
            <span className="text-[10px]">{sortConfig.direction === 'asc' ? '▲' : '▼'}</span>
          )}
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onActivate();
            onSortChange('modified');
          }}
          className={`col-span-3 text-center border-r border-nc-cyan/40 px-1 flex items-center justify-center gap-1 hover:text-nc-yellow transition-colors ${
            sortConfig.field === 'modified' ? 'text-nc-yellow underline decoration-nc-cyan/70' : ''
          }`}
          title="Ordina per data e ora di modifica"
        >
          <span>Date Time</span>
          {sortConfig.field === 'modified' && (
            <span className="text-[10px]">{sortConfig.direction === 'asc' ? '▲' : '▼'}</span>
          )}
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onActivate();
            onSortChange('permissions');
          }}
          className={`col-span-2 text-center pl-1 flex items-center justify-center gap-1 hover:text-nc-yellow transition-colors ${
            sortConfig.field === 'permissions' ? 'text-nc-yellow underline decoration-nc-cyan/70' : ''
          }`}
          title="Ordina per permessi"
        >
          <span>Perms</span>
          {sortConfig.field === 'permissions' && (
            <span className="text-[10px]">{sortConfig.direction === 'asc' ? '▲' : '▼'}</span>
          )}
        </button>
      </div>

      {/* File List Body (with optional Finder Preview Overlay on opposite pane) */}
      <div className="flex-1 relative overflow-hidden flex flex-col min-h-0">
        <div
          ref={tableRef}
          onMouseLeave={() => onHoverEntry?.(null)}
          className="flex-1 overflow-y-auto overflow-x-hidden focus:outline-none divide-y divide-transparent"
          tabIndex={-1}
        >
          {entries.length === 0 ? (
            <div className="p-4 text-center text-nc-gray italic">
              Directory is empty
            </div>
          ) : (
            entries.map((entry, index) => {
              const isCursor = index === selectedIndex && isActive;
              const isMarked = selectedPaths.has(entry.path);

              let rowClass = 'hover:bg-nc-darkblue/70 cursor-pointer ';
              let itemTextClass = entry.name === '..'
                ? 'text-nc-updir font-bold'
                : entry.is_dir
                ? 'text-nc-dir font-bold'
                : entry.is_archive
                ? 'text-nc-archive font-bold'
                : 'text-nc-file';

              if (isMarked) {
                itemTextClass = 'text-nc-marked font-bold';
              }

              if (isCursor) {
                rowClass = isMarked
                  ? 'bg-nc-cursormarkedbg text-nc-cursormarkedtext font-bold'
                  : 'bg-nc-cursorbg text-nc-cursortext font-bold';
                itemTextClass = isMarked
                  ? 'text-nc-cursormarkedtext font-bold'
                  : 'text-nc-cursortext font-bold';
              } else if (!isActive && index === selectedIndex) {
                rowClass = 'border border-dashed border-nc-cyan bg-nc-darkblue/80';
              }

              return (
                <div
                  key={entry.path || `${entry.name}-${index}`}
                  ref={(el) => {
                    rowRefs.current[index] = el;
                  }}
                  onMouseEnter={() => {
                    if (entry.name !== '..' && !entry.is_dir) {
                      onHoverEntry?.(entry);
                    } else {
                      onHoverEntry?.(null);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onActivate();
                    onSelectIndex(index);
                    if (entry.name !== '..') {
                      onContextMenuEntry?.(entry);
                    }
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onActivate();
                    onSelectIndex(index);
                    if (e.shiftKey && entry.name !== '..') {
                      onToggleMark(entry, false);
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onActivate();
                    onEnter(entry);
                  }}
                  className={`grid grid-cols-12 px-2 py-[2px] items-center text-[11px] leading-tight ${rowClass} ${itemTextClass}`}
                >
                  {/* Name */}
                  <div className="col-span-5 flex items-center space-x-1 truncate pr-1">
                    {isMarked && (
                      <span className={isCursor ? 'font-black' : 'text-nc-marked font-black'}>
                        ★
                      </span>
                    )}
                    {entry.name === '..' ? (
                      <span className="truncate">▲ [ .. ]</span>
                    ) : entry.is_dir ? (
                      <span className="truncate">📁 [{entry.name}]</span>
                    ) : entry.is_archive ? (
                      <span className="truncate">📦 {entry.name}</span>
                    ) : (
                      <span className="truncate">{entry.name}</span>
                    )}
                  </div>

                  {/* Size */}
                  <div
                    className={`col-span-2 text-right font-mono px-1 ${
                      entry.is_dir && calculatedSizes[entry.path] !== undefined && !isCursor && !isMarked
                        ? 'text-nc-yellow font-bold'
                        : ''
                    }`}
                  >
                    {formatSize(entry)}
                  </div>

                  {/* Date & Time */}
                  <div className="col-span-3 text-center font-mono text-[10px] px-1 opacity-90">
                    {entry.modified || '-'}
                  </div>

                  {/* Permissions */}
                  <div className="col-span-2 text-center font-mono text-[10px] pl-1 opacity-80">
                    {entry.permissions || '-'}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Finder Preview Overlay on Opposite Tab */}
        {finderPreview && (
          <FinderPreviewOverlay
            entry={finderPreview.entry}
            pinned={finderPreview.pinned}
            calculatedSize={calculatedSizes[finderPreview.entry.path]}
            onMouseEnterOverlay={() => onOverlayMouseEnter?.()}
            onMouseLeaveOverlay={() => onOverlayMouseLeave?.()}
            onClose={() => onCloseFinderPreview?.()}
            onOpenF3View={(en) => onOpenF3FromPreview?.(en)}
            onRefreshPanels={() => onRefreshPanels?.()}
          />
        )}
      </div>

      {/* Type-Ahead Quick Jump Indicator */}
      {isActive && quickSearch && quickSearch.query && (
        <div
          className={`absolute bottom-7 left-2 z-20 px-2.5 py-0.5 border-2 shadow-lg font-mono text-xs font-bold flex items-center space-x-1.5 ${
            quickSearch.matched
              ? 'bg-nc-darkblue border-nc-yellow text-nc-yellow'
              : 'bg-nc-red border-nc-white text-nc-white'
          }`}
        >
          <span className={quickSearch.matched ? 'text-nc-brightcyan' : 'text-nc-yellow'}>
            JUMP:
          </span>
          <span>{quickSearch.query}</span>
          <span className="animate-pulse">█</span>
        </div>
      )}

      {/* Bottom Panel Status Bar */}
      <div className="bg-nc-darkblue text-nc-brightcyan px-2 py-0.5 border-t border-nc-cyan flex items-center justify-between text-[11px] font-bold">
        <div className="truncate">
          {selectedCount > 0 ? (
            <span className="text-nc-marked">
              {selectedCount} sel — {formatDiskSpace(selectedBytes)} ({selectedBytes.toLocaleString()} B)
              {anyCalculating ? ' ⏳' : ''}
            </span>
          ) : (
            <span>
              {entries.filter((e) => e.name !== '..').length} items
            </span>
          )}
        </div>
        <div className="text-[10px] text-nc-white flex-shrink-0 ml-2">
          Free: {formatDiskSpace(listing?.free_space || 0)}
        </div>
      </div>
    </div>
  );
};
