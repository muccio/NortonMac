import React, { useEffect, useState, useRef } from 'react';
import { api } from '../api';
import { FileEntry, FinderPreviewInfo } from '../types';

interface FinderPreviewOverlayProps {
  entry: FileEntry;
  pinned: boolean;
  calculatedSize?: number;
  onMouseEnterOverlay: () => void;
  onMouseLeaveOverlay: () => void;
  onClose: () => void;
  onOpenF3View: (entry: FileEntry) => void;
  onRefreshPanels: () => void;
}

function formatFinderBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2).replace('.', ',')} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} byte`;
}

export const FinderPreviewOverlay: React.FC<FinderPreviewOverlayProps> = ({
  entry,
  pinned,
  calculatedSize,
  onMouseEnterOverlay,
  onMouseLeaveOverlay,
  onClose,
  onOpenF3View,
  onRefreshPanels,
}) => {
  const [info, setInfo] = useState<FinderPreviewInfo | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [showMore, setShowMore] = useState<boolean>(false);
  const [detectedDims, setDetectedDims] = useState<string | null>(null);
  const [imgBust, setImgBust] = useState<number>(0);
  const [rotating, setRotating] = useState<boolean>(false);
  const [addingTag, setAddingTag] = useState<boolean>(false);
  const [tagInput, setTagInput] = useState<string>('');
  const [playingVideo, setPlayingVideo] = useState<boolean>(false);
  const reqIdRef = useRef<number>(0);

  const loadInfo = (targetPath: string) => {
    const reqId = ++reqIdRef.current;
    setLoading(true);
    setDetectedDims(null);
    setPlayingVideo(false);

    api
      .getFinderPreview(targetPath)
      .then((res) => {
        if (reqIdRef.current !== reqId) return;
        setInfo(res);
        setLoading(false);
      })
      .catch(() => {
        if (reqIdRef.current !== reqId) return;
        setInfo(null);
        setLoading(false);
      });
  };

  useEffect(() => {
    setAddingTag(false);
    setTagInput('');
    loadInfo(entry.path);
  }, [entry.path]);

  const effectiveSize =
    entry.is_dir && calculatedSize !== undefined
      ? calculatedSize
      : info?.size ?? entry.size;

  const isImage =
    info?.media_type === 'image' ||
    /\.(jpe?g|png|gif|webp|bmp|heic|heif|tiff?|avif|svg)$/i.test(entry.name);
  const isAudio = info?.media_type === 'audio';
  const isVideo = info?.media_type === 'video';

  const handleRotateLeft = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!info?.is_local || rotating) return;
    setRotating(true);
    try {
      await api.rotateImageFile(entry.path, 270);
      setImgBust(Date.now());
      loadInfo(entry.path);
      onRefreshPanels();
    } catch (err) {
      console.warn('Rotate error:', err);
    } finally {
      setRotating(false);
    }
  };

  const handleEditOrOpen = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (info?.is_local) {
      try {
        await api.openFileNative(entry.path);
        return;
      } catch {
        // fallback to F3 viewer
      }
    }
    onOpenF3View(entry);
  };

  const handleMoreMenu = (e: React.MouseEvent) => {
    e.stopPropagation();
    api.showContextMenu(entry.path).catch(console.warn);
  };

  const handleAddTagSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const clean = tagInput.trim();
    if (!clean || !info || !info.is_local) {
      setAddingTag(false);
      return;
    }
    const nextTags = Array.from(new Set([...info.tags, clean]));
    try {
      await api.setFinderTags(info.path, nextTags);
      setInfo({ ...info, tags: nextTags });
    } catch (err) {
      console.warn('Failed to set tag:', err);
    }
    setTagInput('');
    setAddingTag(false);
  };

  const handleRemoveTag = async (tagToRemove: string) => {
    if (!info || !info.is_local) return;
    const nextTags = info.tags.filter((t) => t !== tagToRemove);
    try {
      await api.setFinderTags(info.path, nextTags);
      setInfo({ ...info, tags: nextTags });
    } catch (err) {
      console.warn('Failed to remove tag:', err);
    }
  };

  const thumbSrc = info?.thumbnail_url
    ? imgBust
      ? `${info.thumbnail_url}&rot=${imgBust}`
      : info.thumbnail_url
    : null;

  const dimensionsLabel = info?.dimensions || detectedDims;

  return (
    <div
      onMouseEnter={onMouseEnterOverlay}
      onMouseLeave={onMouseLeaveOverlay}
      onClick={(e) => e.stopPropagation()}
      className="absolute inset-0 z-30 bg-[#1c1c1e]/95 backdrop-blur-md text-[#f2f2f7] flex flex-col justify-between p-4 overflow-y-auto select-none font-sans"
    >
      {/* Top Preview Area + Metadata */}
      <div className="space-y-3.5">
        {/* Subtle Quick Look Mode Pill */}
        <div className="flex items-center justify-between text-[11px] text-[#98989d]">
          <span className="flex items-center gap-1.5 font-medium">
            <span className="inline-block w-2 h-2 rounded-full bg-[#0a84ff]" />
            {pinned ? 'Quick Look Finder (Spazio / ESC per chiudere)' : 'Anteprima Finder'}
          </span>
          <div className="flex items-center gap-2">
            {!entry.is_dir && (
              <button
                type="button"
                onClick={() => onOpenF3View(entry)}
                className="text-[#0a84ff] hover:underline font-medium"
              >
                F3 View
              </button>
            )}
            {pinned && (
              <button
                type="button"
                onClick={onClose}
                className="w-5 h-5 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center text-xs leading-none"
                title="Chiudi anteprima (Spazio / ESC)"
              >
                ✕
              </button>
            )}
          </div>
        </div>

        {/* Visual Media / Thumbnail Box */}
        <div className="w-full h-60 rounded-xl bg-[#111113] border border-white/10 flex items-center justify-center overflow-hidden relative shadow-lg">
          {loading && !info ? (
            <div className="text-xs text-[#8e8e93] animate-pulse">Caricamento anteprima…</div>
          ) : isVideo && (pinned || playingVideo) && info?.stream_url ? (
            <video
              src={info.stream_url}
              controls
              autoPlay
              className="w-full h-full object-contain bg-black"
            />
          ) : thumbSrc ? (
            <div className="relative w-full h-full flex items-center justify-center">
              <img
                src={thumbSrc}
                alt={entry.name}
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (isImage && img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setDetectedDims(`${img.naturalWidth}×${img.naturalHeight}`);
                  }
                }}
                className="max-w-full max-h-full object-contain rounded-lg"
              />
              {isVideo && info?.stream_url && (
                <button
                  type="button"
                  onClick={() => setPlayingVideo(true)}
                  className="absolute inset-0 m-auto w-12 h-12 rounded-full bg-black/65 hover:bg-black/85 border border-white/30 text-white flex items-center justify-center text-lg shadow-xl"
                  title="Riproduci video"
                >
                  ▶
                </button>
              )}
            </div>
          ) : isAudio && info?.stream_url ? (
            <div className="flex flex-col items-center justify-center space-y-3 p-4 w-full">
              <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-[#ff375f] to-[#bf5af2] flex items-center justify-center text-3xl shadow-md">
                🎵
              </div>
              <audio
                src={info.stream_url}
                controls
                autoPlay={pinned}
                className="w-full max-w-xs h-8"
              />
            </div>
          ) : info?.text_snippet !== undefined && info?.text_snippet !== null ? (
            <div className="w-full h-full p-3 overflow-hidden bg-[#161618] text-left">
              <pre className="text-[10px] leading-relaxed font-mono text-[#d1d1d6] whitespace-pre-wrap break-all line-clamp-[13]">
                {info.text_snippet || '(File vuoto)'}
              </pre>
            </div>
          ) : entry.is_dir ? (
            <div className="flex flex-col items-center justify-center space-y-1">
              <span className="text-7xl drop-shadow">📁</span>
              {info?.item_count !== undefined && (
                <span className="text-xs text-[#98989d]">{info.item_count} elementi</span>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center space-y-1.5">
              <span className="text-6xl drop-shadow">
                {entry.is_archive ? '📦' : isVideo ? '🎬' : isAudio ? '🎵' : '📄'}
              </span>
              <span className="text-[11px] uppercase tracking-wider text-[#8e8e93] font-semibold">
                {entry.extension || 'FILE'}
              </span>
            </div>
          )}
        </div>

        {/* Title & Kind-Size */}
        <div className="pt-1">
          <div className="text-[16px] font-bold text-white leading-snug break-words">
            {info?.name || entry.name}
          </div>
          <div className="text-[12px] text-[#98989d] mt-0.5">
            {info?.kind_label || (entry.is_dir ? 'Cartella' : 'Documento')}
            {(!entry.is_dir || calculatedSize !== undefined) &&
              ` - ${formatFinderBytes(effectiveSize)}`}
          </div>
        </div>

        {/* Informazioni Section (Finder style) */}
        <div className="pt-1">
          <div className="flex items-center justify-between pb-1.5">
            <span className="text-[13px] font-bold text-white">Informazioni</span>
            <button
              type="button"
              onClick={() => setShowMore((v) => !v)}
              className="text-[12px] text-[#0a84ff] hover:underline font-normal"
            >
              {showMore ? 'Mostra meno' : 'Mostra altro'}
            </button>
          </div>

          <div className="divide-y divide-white/10 text-[12px]">
            <div className="py-1.5 flex justify-between gap-3">
              <span className="text-[#98989d] flex-shrink-0">Creato</span>
              <span className="text-white font-semibold text-right truncate">
                {info?.created && info.created !== '-' ? info.created : entry.modified || '-'}
              </span>
            </div>

            <div className="py-1.5 flex justify-between gap-3">
              <span className="text-[#98989d] flex-shrink-0">Modificato</span>
              <span className="text-white font-semibold text-right truncate">
                {info?.modified && info.modified !== '-' ? info.modified : entry.modified || '-'}
              </span>
            </div>

            {dimensionsLabel && (
              <div className="py-1.5 flex justify-between gap-3">
                <span className="text-[#98989d] flex-shrink-0">Dimensioni</span>
                <span className="text-white font-semibold text-right">{dimensionsLabel}</span>
              </div>
            )}

            {info?.duration && (
              <div className="py-1.5 flex justify-between gap-3">
                <span className="text-[#98989d] flex-shrink-0">Durata</span>
                <span className="text-white font-semibold text-right">{info.duration}</span>
              </div>
            )}

            {info?.item_count !== undefined && (
              <div className="py-1.5 flex justify-between gap-3">
                <span className="text-[#98989d] flex-shrink-0">Contenuto</span>
                <span className="text-white font-semibold text-right">
                  {info.item_count} elementi
                </span>
              </div>
            )}

            {showMore && (
              <>
                {info?.last_opened && info.last_opened !== '-' && (
                  <div className="py-1.5 flex justify-between gap-3">
                    <span className="text-[#98989d] flex-shrink-0">Ultima apertura</span>
                    <span className="text-white font-semibold text-right truncate">
                      {info.last_opened}
                    </span>
                  </div>
                )}
                <div className="py-1.5 flex justify-between gap-3">
                  <span className="text-[#98989d] flex-shrink-0">Permessi</span>
                  <span className="text-white font-mono text-[11px] text-right">
                    {info?.permissions || entry.permissions}
                  </span>
                </div>
                <div className="py-1.5 flex justify-between gap-3">
                  <span className="text-[#98989d] flex-shrink-0">Percorso</span>
                  <span
                    className="text-[#d1d1d6] text-[11px] text-right truncate max-w-[240px]"
                    title={entry.path}
                  >
                    {entry.path}
                  </span>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Tag Section */}
        {info?.is_local && (
          <div className="pt-1">
            <div className="text-[13px] font-bold text-white mb-1">Tag</div>
            <div className="flex flex-wrap items-center gap-1.5">
              {info.tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/10 text-[11px] text-white border border-white/15"
                >
                  <span>{tag}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveTag(tag)}
                    className="text-[#98989d] hover:text-white leading-none"
                    title="Rimuovi tag"
                  >
                    ×
                  </button>
                </span>
              ))}

              {addingTag ? (
                <form onSubmit={handleAddTagSubmit} className="inline-flex">
                  <input
                    type="text"
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onBlur={() => setAddingTag(false)}
                    placeholder="Nome tag…"
                    autoFocus
                    className="bg-white/10 text-white text-[11px] px-2 py-0.5 rounded border border-[#0a84ff] outline-none w-28"
                  />
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setAddingTag(true)}
                  className="text-[12px] text-[#636366] hover:text-[#98989d] transition-colors"
                >
                  Aggiungi tag...
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Finder Quick Action Buttons */}
      <div className="pt-4 mt-3 border-t border-white/10 flex items-start justify-around text-[#98989d]">
        {isImage && info?.is_local ? (
          <button
            type="button"
            onClick={handleRotateLeft}
            disabled={rotating}
            className="flex flex-col items-center gap-1 hover:text-white transition-colors group"
            title="Ruota immagine di 90° a sinistra"
          >
            <span className="w-7 h-7 rounded-md border border-white/15 group-hover:bg-white/10 flex items-center justify-center text-sm">
              ↺
            </span>
            <span className="text-[11px] leading-tight text-center">
              Ruota a<br />sinistra
            </span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onOpenF3View(entry)}
            disabled={entry.is_dir}
            className="flex flex-col items-center gap-1 hover:text-white disabled:opacity-40 transition-colors group"
          >
            <span className="w-7 h-7 rounded-md border border-white/15 group-hover:bg-white/10 flex items-center justify-center text-sm">
              👁
            </span>
            <span className="text-[11px] leading-tight text-center">Visualizza</span>
          </button>
        )}

        <button
          type="button"
          onClick={handleEditOrOpen}
          className="flex flex-col items-center gap-1 hover:text-white transition-colors group"
          title="Apri / Modifica con applicazione predefinita macOS"
        >
          <span className="w-7 h-7 rounded-full border border-white/20 group-hover:bg-white/10 flex items-center justify-center text-xs">
            ✎
          </span>
          <span className="text-[11px] leading-tight text-center">
            {entry.is_dir ? 'Apri Finder' : 'Modifica'}
          </span>
        </button>

        <button
          type="button"
          onClick={handleMoreMenu}
          className="flex flex-col items-center gap-1 hover:text-white transition-colors group"
          title="Menu contestuale macOS ed estensioni"
        >
          <span className="w-7 h-7 rounded-full border border-white/20 group-hover:bg-white/10 flex items-center justify-center text-xs tracking-tighter">
            •••
          </span>
          <span className="text-[11px] leading-tight text-center">Altro...</span>
        </button>
      </div>
    </div>
  );
};
