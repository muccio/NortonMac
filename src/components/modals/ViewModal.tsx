import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { FilePreview } from '../../types';
import { api } from '../../api';

import Prism from 'prismjs';
import 'prismjs/components/prism-clike';
import 'prismjs/components/prism-javascript';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-rust';
import 'prismjs/components/prism-python';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-toml';
import 'prismjs/components/prism-yaml';
import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-markdown';
import 'prismjs/components/prism-c';
import 'prismjs/components/prism-cpp';
import 'prismjs/components/prism-css';

interface ViewModalProps {
  preview: FilePreview | null;
  loading: boolean;
  onClose: () => void;
}

type ViewMode = 'image' | 'audio' | 'video' | 'pdf' | 'syntax' | 'text' | 'hex';

const EXTENSION_LANG_MAP: Record<string, string> = {
  rs: 'rust',
  ts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'jsx',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  sh: 'bash',
  zsh: 'bash',
  bash: 'bash',
  json: 'json',
  toml: 'toml',
  yaml: 'yaml',
  yml: 'yaml',
  sql: 'sql',
  md: 'markdown',
  markdown: 'markdown',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  cc: 'cpp',
  html: 'markup',
  htm: 'markup',
  xml: 'markup',
  svg: 'markup',
  css: 'css',
};

const formatTime = (seconds: number): string => {
  if (isNaN(seconds) || seconds < 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
};

const formatHumanSize = (bytes: number): string => {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes.toLocaleString()} B`;
};

export const ViewModal: React.FC<ViewModalProps> = ({ preview, loading, onClose }) => {
  const [activePreview, setActivePreview] = useState<FilePreview | null>(preview);
  const [chunkLoading, setChunkLoading] = useState<boolean>(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setActivePreview(preview);
  }, [preview]);

  const extension = useMemo(() => {
    if (!activePreview?.filename) return '';
    return activePreview.filename.split('.').pop()?.toLowerCase() || '';
  }, [activePreview?.filename]);

  const detectedLanguage = useMemo(() => {
    return EXTENSION_LANG_MAP[extension] || '';
  }, [extension]);

  const initialMode = useMemo<ViewMode>(() => {
    if (preview?.media_type === 'image') return 'image';
    if (preview?.media_type === 'audio') return 'audio';
    if (preview?.media_type === 'video') return 'video';
    if (preview?.media_type === 'pdf' || preview?.is_pdf) return 'pdf';
    if (preview?.is_binary) return 'hex';
    if (detectedLanguage) return 'syntax';
    return 'text';
  }, [preview, detectedLanguage]);

  const [mode, setMode] = useState<ViewMode>(initialMode);
  const [selectedLanguage, setSelectedLanguage] = useState<string>(detectedLanguage || 'javascript');
  const [mediaBlobUrl, setMediaBlobUrl] = useState<string | null>(null);

  // Image controls
  const [imageZoom, setImageZoom] = useState<'fit' | number>('fit');
  const [imageDimensions, setImageDimensions] = useState<{ width: number; height: number } | null>(null);

  // Audio controls
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [audioVolume, setAudioVolume] = useState<number>(0.85);
  const [audioBars, setAudioBars] = useState<number[]>(new Array(16).fill(1));

  // Video info
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoResolution, setVideoResolution] = useState<string>('');

  // Reset state when opening a different file
  useEffect(() => {
    setMode(initialMode);
    if (detectedLanguage) {
      setSelectedLanguage(detectedLanguage);
    }
    setImageZoom('fit');
    setImageDimensions(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, [preview?.path, initialMode, detectedLanguage]);

  // Prepare fallback Blob URL ONLY when stream_url is unavailable (e.g. virtual archive / FTP)
  useEffect(() => {
    if (activePreview?.stream_url) {
      setMediaBlobUrl(null);
      return;
    }
    const base64Data = activePreview?.media_data_base64 || activePreview?.pdf_data_base64;
    const mime = activePreview?.mime_type || (activePreview?.is_pdf ? 'application/pdf' : '');

    if (base64Data && mime) {
      try {
        const byteCharacters = atob(base64Data);
        const byteNumbers = new Array(byteCharacters.length);
        for (let i = 0; i < byteCharacters.length; i++) {
          byteNumbers[i] = byteCharacters.charCodeAt(i);
        }
        const byteArray = new Uint8Array(byteNumbers);
        const blob = new Blob([byteArray], { type: mime });
        const url = URL.createObjectURL(blob);
        setMediaBlobUrl(url);

        return () => {
          URL.revokeObjectURL(url);
          setMediaBlobUrl(null);
        };
      } catch (err) {
        console.error('Failed to parse media base64 data:', err);
        setMediaBlobUrl(null);
      }
    } else {
      setMediaBlobUrl(null);
    }
  }, [
    activePreview?.stream_url,
    activePreview?.media_data_base64,
    activePreview?.pdf_data_base64,
    activePreview?.mime_type,
    activePreview?.is_pdf,
  ]);

  const effectiveMediaUrl = activePreview?.stream_url || mediaBlobUrl;

  // Auto-play audio immediately when F3 opens an audio file
  useEffect(() => {
    if (mode !== 'audio' || !effectiveMediaUrl || loading) return;
    const el = audioRef.current;
    if (!el) return;
    el.volume = audioVolume;
    const playPromise = el.play();
    if (playPromise !== undefined) {
      playPromise
        .then(() => setIsPlaying(true))
        .catch((err) => console.warn('Audio autoplay prevented:', err));
    }
  }, [mode, effectiveMediaUrl, loading]);

  // Simulated retro equalizer bars when playing audio
  useEffect(() => {
    if (!isPlaying) {
      setAudioBars(new Array(16).fill(1));
      return;
    }
    const interval = setInterval(() => {
      setAudioBars(Array.from({ length: 16 }, () => Math.floor(Math.random() * 8) + 1));
    }, 120);
    return () => clearInterval(interval);
  }, [isPlaying]);

  // Load arbitrary chunk offset for large files (O(1) RAM)
  const loadChunkAtOffset = useCallback(
    async (targetOffset: number, forceHex?: boolean) => {
      if (!activePreview || chunkLoading) return;
      const useHex = forceHex !== undefined ? forceHex : mode === 'hex';
      const stepSize = useHex ? 64 * 1024 : 256 * 1024;
      const clamped = Math.max(
        0,
        Math.min(targetOffset, Math.max(0, activePreview.size - 1))
      );
      setChunkLoading(true);
      try {
        const next = await api.readFilePreview(activePreview.path, useHex, clamped, stepSize);
        setActivePreview(next);
        if (scrollContainerRef.current) {
          scrollContainerRef.current.scrollTop = 0;
        }
      } catch (err) {
        console.error('Chunk read error:', err);
      } finally {
        setChunkLoading(false);
      }
    },
    [activePreview, chunkLoading, mode]
  );

  const switchMode = useCallback(
    (nextMode: ViewMode) => {
      setMode(nextMode);
      if (
        activePreview &&
        nextMode === 'hex' &&
        activePreview.hex_lines.length === 0 &&
        activePreview.size > 0
      ) {
        loadChunkAtOffset(activePreview.offset, true);
      } else if (
        activePreview &&
        (nextMode === 'text' || nextMode === 'syntax') &&
        activePreview.text_content === undefined &&
        !activePreview.is_binary
      ) {
        loadChunkAtOffset(activePreview.offset, false);
      }
    },
    [activePreview, loadChunkAtOffset]
  );

  const handleTogglePlayAudio = useCallback(() => {
    if (!audioRef.current) return;
    if (!audioRef.current.paused) {
      audioRef.current.pause();
      setIsPlaying(false);
    } else {
      audioRef.current
        .play()
        .then(() => setIsPlaying(true))
        .catch(console.error);
    }
  }, []);

  // Keyboard controls inside F3 Viewer (Tab cycles modes, Space pauses/plays audio, PgUp/PgDn chunks)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === ' ' && mode === 'audio') {
        e.preventDefault();
        e.stopPropagation();
        handleTogglePlayAudio();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        if (!activePreview) return;
        let next: ViewMode = 'text';
        if (activePreview.media_type === 'image') {
          if (mode === 'image') next = activePreview.text_content ? 'text' : 'hex';
          else if (mode === 'text') next = 'hex';
          else next = 'image';
        } else if (activePreview.media_type === 'audio') {
          next = mode === 'audio' ? 'hex' : 'audio';
        } else if (activePreview.media_type === 'video') {
          next = mode === 'video' ? 'hex' : 'video';
        } else if (activePreview.is_pdf) {
          next = mode === 'pdf' ? 'hex' : 'pdf';
        } else if (mode === 'syntax') {
          next = 'text';
        } else if (mode === 'text') {
          next = 'hex';
        } else {
          next = detectedLanguage && !activePreview.is_binary ? 'syntax' : 'text';
        }
        switchMode(next);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activePreview, detectedLanguage, mode, switchMode, handleTogglePlayAudio]);

  const lines = useMemo(() => {
    return (activePreview?.text_content || '').split('\n');
  }, [activePreview?.text_content]);

  // Guard Prism against ultra-long minified single lines so huge bundles never stall the UI
  const hasMinifiedLongLine = useMemo(() => {
    return lines.some((l) => l.length > 8000);
  }, [lines]);

  const highlightedCodeHtml = useMemo(() => {
    if (!activePreview?.text_content || mode !== 'syntax') return '';
    if (hasMinifiedLongLine) {
      return activePreview.text_content
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }
    const lang = selectedLanguage || 'clike';
    const grammar = Prism.languages[lang] || Prism.languages.clike;
    try {
      return Prism.highlight(activePreview.text_content, grammar, lang);
    } catch {
      return activePreview.text_content;
    }
  }, [activePreview?.text_content, selectedLanguage, mode, hasMinifiedLongLine]);

  const handleOpenNative = async () => {
    if (!activePreview?.path) return;
    try {
      await api.openFileNative(activePreview.path);
    } catch (err) {
      alert(`Could not open file in external application: ${err}`);
    }
  };

  const handleStopAudio = () => {
    if (!audioRef.current) return;
    audioRef.current.pause();
    audioRef.current.currentTime = 0;
    setIsPlaying(false);
    setCurrentTime(0);
  };

  const handleAudioTimeUpdate = () => {
    if (!audioRef.current) return;
    setCurrentTime(audioRef.current.currentTime);
  };

  const handleAudioLoadedMetadata = () => {
    if (!audioRef.current) return;
    setDuration(audioRef.current.duration || 0);
  };

  const handleAudioSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseFloat(e.target.value);
    if (audioRef.current) {
      audioRef.current.currentTime = val;
      setCurrentTime(val);
    }
  };

  const handleAudioVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseFloat(e.target.value);
    setAudioVolume(val);
    if (audioRef.current) {
      audioRef.current.volume = val;
    }
  };

  const stepBytes = mode === 'hex' ? 64 * 1024 : 256 * 1024;
  const isChunkedView =
    Boolean(activePreview) &&
    (mode === 'text' || mode === 'syntax' || mode === 'hex') &&
    (activePreview!.is_truncated || activePreview!.size > (activePreview!.chunk_size || stepBytes));

  const windowStart = activePreview?.offset || 0;
  const windowEnd = Math.min(
    activePreview?.size || 0,
    windowStart + (activePreview?.chunk_size || 0)
  );
  const windowPct =
    activePreview && activePreview.size > 0
      ? Math.min(100, (windowEnd / activePreview.size) * 100)
      : 100;

  return (
    <div className="fixed inset-0 bg-nc-black/85 flex items-center justify-center p-3 z-50 font-mono select-none">
      <div className="bg-nc-blue border-4 border-nc-cyan text-nc-white w-full max-w-6xl h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Title Bar */}
        <div className="bg-nc-cyan text-nc-black px-3 py-1 font-bold flex justify-between items-center text-xs border-b border-nc-brightcyan gap-2">
          <div className="flex items-center space-x-2 truncate">
            <span className="text-nc-darkblue bg-nc-yellow px-1 font-black">F3 VIEW</span>
            <span className="text-nc-darkblue bg-nc-white px-1.5 py-0.5 font-bold font-mono truncate max-w-md">
              {activePreview?.filename || 'Loading...'}
            </span>
            <span className="text-nc-black text-[11px] flex-shrink-0">
              ({formatHumanSize(activePreview?.size || 0)})
            </span>
            {activePreview?.media_type && (
              <span className="bg-nc-darkblue text-nc-yellow px-1 text-[10px] font-black uppercase flex-shrink-0">
                {activePreview.media_type}
              </span>
            )}
          </div>

          {/* Mode Switchers */}
          <div className="flex items-center space-x-1.5 flex-shrink-0">
            {activePreview?.media_type === 'image' && (
              <button
                onClick={() => switchMode('image')}
                className={`px-2 py-0.5 text-xs font-bold border transition-colors ${
                  mode === 'image'
                    ? 'bg-nc-yellow text-nc-black border-nc-black'
                    : 'bg-nc-darkblue text-nc-white border-nc-cyan hover:bg-nc-black'
                }`}
              >
                🖼 IMAGE
              </button>
            )}

            {activePreview?.media_type === 'audio' && (
              <button
                onClick={() => switchMode('audio')}
                className={`px-2 py-0.5 text-xs font-bold border transition-colors ${
                  mode === 'audio'
                    ? 'bg-nc-yellow text-nc-black border-nc-black'
                    : 'bg-nc-darkblue text-nc-white border-nc-cyan hover:bg-nc-black'
                }`}
              >
                🎵 AUDIO
              </button>
            )}

            {activePreview?.media_type === 'video' && (
              <button
                onClick={() => switchMode('video')}
                className={`px-2 py-0.5 text-xs font-bold border transition-colors ${
                  mode === 'video'
                    ? 'bg-nc-yellow text-nc-black border-nc-black'
                    : 'bg-nc-darkblue text-nc-white border-nc-cyan hover:bg-nc-black'
                }`}
              >
                🎬 VIDEO
              </button>
            )}

            {(activePreview?.is_pdf || activePreview?.media_type === 'pdf') && (
              <button
                onClick={() => switchMode('pdf')}
                className={`px-2 py-0.5 text-xs font-bold border transition-colors ${
                  mode === 'pdf'
                    ? 'bg-nc-yellow text-nc-black border-nc-black'
                    : 'bg-nc-darkblue text-nc-white border-nc-cyan hover:bg-nc-black'
                }`}
              >
                📄 PDF
              </button>
            )}

            {(!activePreview?.is_binary || activePreview?.text_content !== null) &&
              activePreview?.text_content !== undefined &&
              activePreview?.text_content !== null && (
                <>
                  <button
                    onClick={() => switchMode('syntax')}
                    className={`px-2 py-0.5 text-xs font-bold border transition-colors ${
                      mode === 'syntax'
                        ? 'bg-nc-yellow text-nc-black border-nc-black'
                        : 'bg-nc-darkblue text-nc-brightcyan border-nc-cyan hover:bg-nc-black'
                    }`}
                    title="Syntax Highlighting (Tab)"
                  >
                    ⚡ SYNTAX
                  </button>

                  <button
                    onClick={() => switchMode('text')}
                    className={`px-2 py-0.5 text-xs font-bold border transition-colors ${
                      mode === 'text'
                        ? 'bg-nc-yellow text-nc-black border-nc-black'
                        : 'bg-nc-darkblue text-nc-white border-nc-cyan hover:bg-nc-black'
                    }`}
                    title="Plain Text Mode (Tab)"
                  >
                    🔡 TEXT
                  </button>
                </>
              )}

            <button
              onClick={() => switchMode('hex')}
              className={`px-2 py-0.5 text-xs font-bold border transition-colors ${
                mode === 'hex'
                  ? 'bg-nc-yellow text-nc-black border-nc-black'
                  : 'bg-nc-darkblue text-nc-white border-nc-cyan hover:bg-nc-black'
              }`}
              title="Hex Viewer Mode (Tab)"
            >
              010 HEX
            </button>

            <button
              onClick={handleOpenNative}
              className="bg-nc-darkblue text-nc-yellow hover:bg-nc-black px-2 py-0.5 text-xs font-bold border border-nc-yellow"
              title="Open file in macOS default application"
            >
              ↗ OPEN EXTERNAL
            </button>

            <button
              onClick={onClose}
              className="bg-nc-red text-nc-white hover:bg-nc-brightred px-2 py-0.5 text-xs font-bold"
            >
              ✕ ESC
            </button>
          </div>
        </div>

        {/* Large File Chunk / Offset Seek Bar */}
        {isChunkedView && activePreview && (
          <div className="bg-nc-black text-nc-yellow px-3 py-1.5 text-[11px] border-b border-nc-cyan flex flex-wrap items-center justify-between gap-2 font-bold">
            <div className="flex items-center space-x-2">
              <span className="bg-nc-yellow text-nc-black px-1.5 py-0.2 font-black text-[10px]">
                LARGE FILE STREAM
              </span>
              <span className="text-nc-brightcyan">
                Finestra: {formatHumanSize(windowStart)} – {formatHumanSize(windowEnd)} su{' '}
                {formatHumanSize(activePreview.size)} ({windowPct.toFixed(1)}%)
              </span>
              {chunkLoading && (
                <span className="text-nc-white animate-pulse">⏳ Lettura blocco…</span>
              )}
            </div>

            <div className="flex items-center space-x-1.5">
              <button
                type="button"
                disabled={windowStart === 0 || chunkLoading}
                onClick={() => loadChunkAtOffset(0)}
                className="px-2 py-0.5 bg-nc-darkblue text-nc-white border border-nc-cyan hover:bg-nc-cyan hover:text-nc-black disabled:opacity-35"
                title="Vai all'inizio del file"
              >
                ⏮ Inizio
              </button>
              <button
                type="button"
                disabled={windowStart === 0 || chunkLoading}
                onClick={() => loadChunkAtOffset(Math.max(0, windowStart - stepBytes))}
                className="px-2 py-0.5 bg-nc-darkblue text-nc-white border border-nc-cyan hover:bg-nc-cyan hover:text-nc-black disabled:opacity-35"
              >
                ◀ -{formatHumanSize(stepBytes)}
              </button>

              <input
                type="range"
                min={0}
                max={Math.max(0, activePreview.size - stepBytes)}
                step={Math.max(16, Math.floor(activePreview.size / 500))}
                value={Math.min(windowStart, Math.max(0, activePreview.size - stepBytes))}
                onChange={(e) => loadChunkAtOffset(Number(e.target.value))}
                className="w-28 accent-nc-yellow cursor-pointer"
                title="Scorri rapidamente in qualsiasi punto del file"
              />

              <button
                type="button"
                disabled={!activePreview.has_more || chunkLoading}
                onClick={() => loadChunkAtOffset(windowStart + stepBytes)}
                className="px-2 py-0.5 bg-nc-darkblue text-nc-white border border-nc-cyan hover:bg-nc-cyan hover:text-nc-black disabled:opacity-35"
              >
                +{formatHumanSize(stepBytes)} ▶
              </button>
              <button
                type="button"
                disabled={!activePreview.has_more || chunkLoading}
                onClick={() =>
                  loadChunkAtOffset(Math.max(0, activePreview.size - stepBytes))
                }
                className="px-2 py-0.5 bg-nc-darkblue text-nc-white border border-nc-cyan hover:bg-nc-cyan hover:text-nc-black disabled:opacity-35"
                title="Vai agli ultimi byte del file (tail)"
              >
                Fine ⏭
              </button>
            </div>
          </div>
        )}

        {/* Sub-header for Syntax mode */}
        {mode === 'syntax' && (
          <div className="bg-nc-darkblue text-nc-brightcyan px-3 py-1 text-xs border-b border-nc-cyan flex items-center justify-between font-bold">
            <div className="flex items-center space-x-2">
              <span>SYNTAX HIGHLIGHT:</span>
              <span className="text-nc-yellow uppercase">
                [{selectedLanguage || 'PLAIN TEXT'}]
              </span>
              {hasMinifiedLongLine && (
                <span className="text-nc-gray text-[10px]">
                  (righe minificate &gt; 8k caratteri: rendering veloce attivo)
                </span>
              )}
            </div>
            <div className="flex items-center space-x-2">
              <span className="text-[11px] text-nc-white">Override Language:</span>
              <select
                value={selectedLanguage}
                onChange={(e) => setSelectedLanguage(e.target.value)}
                className="bg-nc-blue text-nc-yellow text-xs border border-nc-cyan px-1.5 py-0.5 outline-none cursor-pointer"
              >
                <option value="rust">Rust</option>
                <option value="typescript">TypeScript</option>
                <option value="javascript">JavaScript</option>
                <option value="tsx">TSX / React</option>
                <option value="jsx">JSX / React</option>
                <option value="python">Python</option>
                <option value="bash">Shell / Bash</option>
                <option value="json">JSON</option>
                <option value="toml">TOML</option>
                <option value="yaml">YAML</option>
                <option value="markdown">Markdown</option>
                <option value="sql">SQL</option>
                <option value="c">C</option>
                <option value="cpp">C++</option>
                <option value="css">CSS</option>
                <option value="markup">HTML / XML / SVG</option>
              </select>
            </div>
          </div>
        )}

        {/* Sub-header for Image mode */}
        {mode === 'image' && (
          <div className="bg-nc-darkblue text-nc-brightcyan px-3 py-1 text-xs border-b border-nc-cyan flex items-center justify-between font-bold">
            <div className="flex items-center space-x-3">
              <span>IMAGE VIEWER</span>
              {imageDimensions && (
                <span className="text-nc-yellow">
                  [{imageDimensions.width} × {imageDimensions.height} px]
                </span>
              )}
              <span className="text-nc-white text-[11px]">
                Type: {activePreview?.mime_type || 'image'}
              </span>
            </div>
            <div className="flex items-center space-x-2">
              <span className="text-[11px] text-nc-white">Zoom:</span>
              <button
                onClick={() =>
                  setImageZoom((prev) => (prev === 'fit' ? 0.75 : Math.max(0.25, prev - 0.25)))
                }
                className="px-2 py-0.5 bg-nc-blue text-nc-white border border-nc-cyan hover:bg-nc-cyan hover:text-nc-black"
              >
                -
              </button>
              <button
                onClick={() => setImageZoom('fit')}
                className={`px-2 py-0.5 border text-xs ${
                  imageZoom === 'fit'
                    ? 'bg-nc-yellow text-nc-black border-nc-black font-black'
                    : 'bg-nc-blue text-nc-white border-nc-cyan hover:bg-nc-cyan hover:text-nc-black'
                }`}
              >
                Fit
              </button>
              <button
                onClick={() => setImageZoom(1)}
                className={`px-2 py-0.5 border text-xs ${
                  imageZoom === 1
                    ? 'bg-nc-yellow text-nc-black border-nc-black font-black'
                    : 'bg-nc-blue text-nc-white border-nc-cyan hover:bg-nc-cyan hover:text-nc-black'
                }`}
              >
                100%
              </button>
              <button
                onClick={() => setImageZoom(2)}
                className={`px-2 py-0.5 border text-xs ${
                  imageZoom === 2
                    ? 'bg-nc-yellow text-nc-black border-nc-black font-black'
                    : 'bg-nc-blue text-nc-white border-nc-cyan hover:bg-nc-cyan hover:text-nc-black'
                }`}
              >
                200%
              </button>
              <button
                onClick={() =>
                  setImageZoom((prev) => (prev === 'fit' ? 1.25 : Math.min(5, prev + 0.25)))
                }
                className="px-2 py-0.5 bg-nc-blue text-nc-white border border-nc-cyan hover:bg-nc-cyan hover:text-nc-black"
              >
                +
              </button>
            </div>
          </div>
        )}

        {/* Content Area */}
        <div className="flex-1 bg-nc-darkblue overflow-hidden relative">
          {loading ? (
            <div className="flex items-center justify-center h-full text-nc-yellow text-sm font-bold animate-pulse">
              READING FILE CONTENT...
            </div>
          ) : !activePreview ? (
            <div className="text-nc-brightred text-center mt-10">
              Failed to load preview for this file.
            </div>
          ) : mode === 'image' ? (
            <div
              className="w-full h-full overflow-auto flex items-center justify-center p-4"
              style={{
                backgroundImage:
                  'linear-gradient(45deg, #111 25%, transparent 25%), linear-gradient(-45deg, #111 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #111 75%), linear-gradient(-45deg, transparent 75%, #111 75%)',
                backgroundSize: '24px 24px',
                backgroundPosition: '0 0, 0 12px, 12px -12px, -12px 0px',
                backgroundColor: '#1c1c1c',
              }}
            >
              {effectiveMediaUrl ? (
                <img
                  src={effectiveMediaUrl}
                  alt={activePreview.filename}
                  onLoad={(e) => {
                    const img = e.currentTarget;
                    setImageDimensions({ width: img.naturalWidth, height: img.naturalHeight });
                  }}
                  style={{
                    maxHeight: imageZoom === 'fit' ? '100%' : undefined,
                    maxWidth: imageZoom === 'fit' ? '100%' : undefined,
                    transform: typeof imageZoom === 'number' ? `scale(${imageZoom})` : 'none',
                    transformOrigin: 'center center',
                    transition: 'transform 0.15s ease-out',
                  }}
                  className="shadow-2xl border border-nc-cyan select-none pointer-events-auto"
                />
              ) : (
                <div className="flex flex-col items-center space-y-3 text-nc-yellow">
                  <p>Image preview unavailable.</p>
                  <button
                    onClick={handleOpenNative}
                    className="bg-nc-cyan text-nc-black px-4 py-1.5 font-bold hover:bg-nc-yellow border border-nc-white text-xs"
                  >
                    Open in macOS Preview.app
                  </button>
                </div>
              )}
            </div>
          ) : mode === 'audio' ? (
            <div className="w-full h-full flex flex-col items-center justify-center p-6 bg-[#000044]">
              {effectiveMediaUrl && (
                <audio
                  ref={audioRef}
                  src={effectiveMediaUrl}
                  autoPlay
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onTimeUpdate={handleAudioTimeUpdate}
                  onLoadedMetadata={handleAudioLoadedMetadata}
                  onEnded={() => setIsPlaying(false)}
                />
              )}

              <div className="w-full max-w-xl bg-nc-blue border-4 border-nc-cyan shadow-2xl p-5 flex flex-col space-y-5">
                <div className="bg-nc-cyan text-nc-black px-3 py-1 font-black text-xs flex justify-between items-center">
                  <span>SOUND BLASTER 16 / NORTON AUDIO PLAYER</span>
                  <span>{activePreview.mime_type || 'AUDIO'}</span>
                </div>

                <div className="border-2 border-nc-cyan bg-nc-black/60 p-3 flex flex-col space-y-1">
                  <div className="text-nc-brightcyan text-[11px] font-bold">TRACK NAME:</div>
                  <div className="text-nc-yellow font-black text-sm truncate">
                    {activePreview.filename}
                  </div>
                  <div className="text-nc-white text-[11px] flex justify-between pt-1">
                    <span>SIZE: {formatHumanSize(activePreview.size)}</span>
                    <span>LENGTH: {formatTime(duration)}</span>
                  </div>
                </div>

                <div className="border border-nc-cyan/60 bg-nc-black/80 p-3">
                  <div className="text-[10px] text-nc-cyan font-bold mb-2 flex justify-between">
                    <span>SPECTRUM ANALYZER</span>
                    <span>{isPlaying ? 'ACTIVE [AUTO-PLAY]' : 'PAUSED'}</span>
                  </div>
                  <div className="flex items-end justify-between h-20 gap-1.5 px-2">
                    {audioBars.map((height, i) => (
                      <div
                        key={i}
                        className="flex-1 flex flex-col justify-end items-center h-full gap-0.5"
                      >
                        {Array.from({ length: 8 }).map((_, blockIdx) => {
                          const isLit = 8 - blockIdx <= height;
                          const blockColor =
                            blockIdx < 2
                              ? 'bg-nc-brightred'
                              : blockIdx < 4
                              ? 'bg-nc-yellow'
                              : 'bg-nc-brightcyan';
                          return (
                            <div
                              key={blockIdx}
                              className={`w-full h-1.5 transition-colors ${
                                isLit ? blockColor : 'bg-nc-black/50 opacity-20'
                              }`}
                            />
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex flex-col space-y-1">
                  <div className="flex justify-between text-xs font-bold text-nc-brightcyan">
                    <span>{formatTime(currentTime)}</span>
                    <span>{formatTime(duration)}</span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max={duration || 100}
                    step="0.1"
                    value={currentTime}
                    onChange={handleAudioSeek}
                    className="w-full accent-nc-yellow cursor-pointer h-2 bg-nc-darkblue border border-nc-cyan"
                  />
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-nc-cyan/40">
                  <div className="flex items-center space-x-2">
                    <button
                      onClick={handleTogglePlayAudio}
                      className="px-4 py-1.5 bg-nc-yellow text-nc-black font-black text-xs border border-nc-black hover:bg-nc-white active:bg-nc-cyan shadow"
                    >
                      {isPlaying ? '⏸ PAUSE (Space)' : '▶ PLAY (Space)'}
                    </button>
                    <button
                      onClick={handleStopAudio}
                      className="px-3 py-1.5 bg-nc-red text-nc-white font-black text-xs border border-nc-white hover:bg-nc-brightred shadow"
                    >
                      ■ STOP
                    </button>
                  </div>

                  <div className="flex items-center space-x-2 text-xs">
                    <span className="text-nc-cyan font-bold">VOL:</span>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.05"
                      value={audioVolume}
                      onChange={handleAudioVolumeChange}
                      className="w-24 accent-nc-yellow cursor-pointer h-1.5 bg-nc-darkblue border border-nc-cyan"
                    />
                    <span className="text-nc-yellow font-bold text-[11px] w-8">
                      {Math.round(audioVolume * 100)}%
                    </span>
                  </div>
                </div>
              </div>
            </div>
          ) : mode === 'video' ? (
            <div className="w-full h-full flex flex-col items-center justify-center p-4 bg-black">
              {effectiveMediaUrl ? (
                <div className="w-full h-full max-w-5xl max-h-[80vh] flex flex-col border-2 border-nc-cyan bg-nc-black shadow-2xl">
                  <div className="bg-nc-cyan text-nc-black px-3 py-1 font-bold text-xs flex justify-between items-center">
                    <span>VIDEO STREAMING: {activePreview.filename}</span>
                    <span>{videoResolution || activePreview.mime_type || 'VIDEO'}</span>
                  </div>
                  <div className="flex-1 bg-black flex items-center justify-center overflow-hidden">
                    <video
                      ref={videoRef}
                      src={effectiveMediaUrl}
                      controls
                      autoPlay
                      onLoadedMetadata={(e) => {
                        const vid = e.currentTarget;
                        setVideoResolution(`${vid.videoWidth} × ${vid.videoHeight}`);
                      }}
                      className="w-full h-full max-h-[72vh] object-contain"
                    />
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center space-y-3 text-nc-yellow">
                  <p>Video exceeds remote/archive buffer limit.</p>
                  <button
                    onClick={handleOpenNative}
                    className="bg-nc-cyan text-nc-black px-4 py-1.5 font-bold hover:bg-nc-yellow border border-nc-white text-xs"
                  >
                    Open in QuickTime / macOS Player
                  </button>
                </div>
              )}
            </div>
          ) : mode === 'pdf' && (activePreview.is_pdf || activePreview.media_type === 'pdf') ? (
            <div className="w-full h-full flex flex-col bg-neutral-900">
              {effectiveMediaUrl ? (
                <iframe
                  src={effectiveMediaUrl}
                  className="w-full h-full border-0 bg-white"
                  title={activePreview.filename}
                />
              ) : (
                <div className="flex flex-col items-center justify-center h-full text-nc-yellow space-y-3">
                  <div className="text-sm font-bold">Rendering PDF preview...</div>
                  <button
                    onClick={handleOpenNative}
                    className="bg-nc-cyan text-nc-black hover:bg-nc-yellow px-4 py-1.5 text-xs font-bold border border-nc-white"
                  >
                    Open in macOS Preview.app
                  </button>
                </div>
              )}
            </div>
          ) : mode === 'syntax' ? (
            <div
              ref={scrollContainerRef}
              className="h-full overflow-auto p-3 text-xs font-mono select-text bg-[#000055]"
            >
              <div className="flex font-mono leading-relaxed min-w-full">
                <div className="select-none pr-3 text-right text-nc-cyan font-bold border-r border-nc-cyan/40 opacity-70">
                  {lines.map((_, i) => (
                    <div key={i}>{i + 1}</div>
                  ))}
                </div>
                <pre
                  className="pl-3 overflow-x-visible whitespace-pre font-mono text-nc-white flex-1"
                  dangerouslySetInnerHTML={{ __html: highlightedCodeHtml }}
                />
              </div>
              {activePreview.has_more && (
                <div className="mt-4 pt-2 border-t border-nc-cyan/40 text-center">
                  <button
                    type="button"
                    disabled={chunkLoading}
                    onClick={() => loadChunkAtOffset(windowStart + stepBytes)}
                    className="bg-nc-yellow text-nc-black hover:bg-nc-white font-black px-4 py-1 text-xs border border-nc-black"
                  >
                    {chunkLoading
                      ? '⏳ Caricamento blocco successivo…'
                      : `Carica blocco successivo (+${formatHumanSize(stepBytes)}) ▶`}
                  </button>
                </div>
              )}
            </div>
          ) : mode === 'hex' || activePreview.is_binary ? (
            <div ref={scrollContainerRef} className="h-full overflow-auto p-3 text-xs font-mono">
              <div className="text-nc-cyan font-bold border-b border-nc-cyan/40 pb-1 mb-2 grid grid-cols-12 text-[11px]">
                <div className="col-span-2">OFFSET</div>
                <div className="col-span-7">HEX BYTES (00 - 0F)</div>
                <div className="col-span-3">ASCII DUMP</div>
              </div>
              {activePreview.hex_lines.map((line, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-12 font-mono text-[11px] leading-tight hover:bg-nc-blue"
                >
                  <div className="col-span-2 text-nc-yellow">{line.offset}</div>
                  <div className="col-span-7 text-nc-brightcyan tracking-wider">
                    {line.hex_bytes}
                  </div>
                  <div className="col-span-3 text-nc-white font-mono bg-nc-black/30 px-1 border-l border-nc-cyan/30">
                    {line.ascii}
                  </div>
                </div>
              ))}
              {activePreview.has_more && (
                <div className="mt-4 pt-2 border-t border-nc-cyan/40 text-center">
                  <button
                    type="button"
                    disabled={chunkLoading}
                    onClick={() => loadChunkAtOffset(windowStart + 64 * 1024, true)}
                    className="bg-nc-yellow text-nc-black hover:bg-nc-white font-black px-4 py-1 text-xs border border-nc-black"
                  >
                    {chunkLoading ? '⏳ Caricamento…' : 'Blocco Hex successivo (+64 KB) ▶'}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div
              ref={scrollContainerRef}
              className="h-full overflow-auto p-3 text-xs font-mono select-text bg-nc-darkblue"
            >
              <div className="flex font-mono leading-relaxed min-w-full">
                <div className="select-none pr-3 text-right text-nc-cyan font-bold border-r border-nc-cyan/40 opacity-60">
                  {lines.map((_, i) => (
                    <div key={i}>{i + 1}</div>
                  ))}
                </div>
                <pre className="pl-3 overflow-x-visible whitespace-pre-wrap font-mono text-nc-white flex-1">
                  {activePreview.text_content || 'Empty file.'}
                </pre>
              </div>
              {activePreview.has_more && (
                <div className="mt-4 pt-2 border-t border-nc-cyan/40 text-center">
                  <button
                    type="button"
                    disabled={chunkLoading}
                    onClick={() => loadChunkAtOffset(windowStart + stepBytes)}
                    className="bg-nc-yellow text-nc-black hover:bg-nc-white font-black px-4 py-1 text-xs border border-nc-black"
                  >
                    {chunkLoading
                      ? '⏳ Caricamento blocco successivo…'
                      : `Carica blocco successivo (+${formatHumanSize(stepBytes)}) ▶`}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Bottom Status Bar */}
        <div className="bg-nc-cyan text-nc-black px-3 py-1 text-[11px] font-bold flex justify-between items-center border-t border-nc-brightcyan">
          <div className="flex items-center space-x-3">
            <span>Encoding: {activePreview?.encoding || 'Auto'}</span>
            {activePreview?.text_content && lines.length > 0 && <span>Lines: {lines.length}</span>}
            <span className="text-nc-darkblue hidden sm:inline">
              Mode: <span className="uppercase font-black text-nc-red">[{mode}]</span>
            </span>
          </div>

          <div className="flex items-center space-x-3">
            <span className="hidden md:inline text-[10px]">
              Press <span className="underline">Tab</span> to switch mode |{' '}
              <span className="underline">ESC</span> to exit
            </span>
            <button
              onClick={onClose}
              className="bg-nc-darkblue text-nc-white hover:bg-nc-yellow hover:text-nc-black px-3 py-0.5 border border-nc-black"
            >
              Done (ESC)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
