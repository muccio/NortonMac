import React, { useState, useEffect, useMemo } from 'react';
import {
  ThemeColors,
  DEFAULT_THEME,
  THEME_PRESETS,
  applyThemeToDocument,
  normalizeHex,
} from '../../theme';
import {
  SHORTCUT_DEFINITIONS,
  DEFAULT_SHORTCUTS,
  ShortcutActionId,
  ShortcutCategory,
  ShortcutMap,
  eventToShortcut,
  formatShortcutForDisplay,
  isValidAssignableShortcut,
} from '../../shortcuts';

export type SettingsSection = 'shortcuts' | 'colors';

interface SettingsModalProps {
  initialSection?: SettingsSection;
  initialTheme: ThemeColors;
  initialShortcuts: ShortcutMap;
  onSaveTheme: (theme: ThemeColors) => void;
  onSaveShortcuts: (shortcuts: ShortcutMap) => void;
  onClose: () => void;
}

type ColorCategoryId = 'selection' | 'gui' | 'elements';

interface ColorFieldSpec {
  key: keyof ThemeColors;
  label: string;
  hint: string;
}

const SELECTION_FIELDS: ColorFieldSpec[] = [
  {
    key: 'cursorBg',
    label: 'Sfondo Barra Cursore',
    hint: 'Riga attualmente evidenziata dal cursore nel pannello attivo',
  },
  {
    key: 'cursorText',
    label: 'Testo Barra Cursore',
    hint: 'Colore del testo sulla riga del cursore attivo',
  },
  {
    key: 'markedText',
    label: 'Elemento Selezionato (Spazio ★)',
    hint: 'Colore di file e cartelle marcati con la barra spaziatrice',
  },
  {
    key: 'cursorMarkedBg',
    label: 'Sfondo Cursore + Selezionato',
    hint: 'Sfondo quando il cursore si trova sopra un elemento già selezionato',
  },
  {
    key: 'cursorMarkedText',
    label: 'Testo Cursore + Selezionato',
    hint: 'Testo quando il cursore si trova sopra un elemento selezionato',
  },
];

const GUI_FIELDS: ColorFieldSpec[] = [
  {
    key: 'blue',
    label: 'Sfondo Pannelli File',
    hint: 'Colore di fondo principale dei due pannelli e delle finestre',
  },
  {
    key: 'darkblue',
    label: 'Sfondo Intestazioni & Barre Stato',
    hint: 'Testata colonne, barra inferiore del pannello e riquadri interni',
  },
  {
    key: 'black',
    label: 'Sfondo Finestra & Terminale',
    hint: 'Cornice esterna, prompt shell e testo scuro ad alto contrasto',
  },
  {
    key: 'cyan',
    label: 'Barra Superiore & Bordi Standard',
    hint: 'Menu in alto, tasti funzione F1-F10 e bordo pannello inattivo',
  },
  {
    key: 'brightcyan',
    label: 'Bordo Pannello Attivo & Colonne',
    hint: 'Cornice del pannello con focus e titoli colonne (Name, Size...)',
  },
];

const ELEMENT_FIELDS: ColorFieldSpec[] = [
  {
    key: 'dirText',
    label: 'Cartelle [DIR]',
    hint: 'Colore del nome delle directory nella lista file',
  },
  {
    key: 'fileText',
    label: 'File Standard',
    hint: 'Colore dei file normali non selezionati',
  },
  {
    key: 'archiveText',
    label: 'Archivi Compressi (.zip/.tar)',
    hint: 'Colore dei pacchetti archivio navigabili',
  },
  {
    key: 'updirText',
    label: 'Riga Risalita [ .. ]',
    hint: 'Colore della voce [ .. ] per salire alla cartella superiore',
  },
  {
    key: 'yellow',
    label: 'Accenti, Percorsi & Totali',
    hint: 'Percorso attivo, conteggio byte selezionati e badge evidenziati',
  },
  {
    key: 'white',
    label: 'Testo Chiaro Generale',
    hint: 'Testi primari delle finestre di dialogo e pulsanti',
  },
  {
    key: 'gray',
    label: 'Testo Secondario / Info',
    hint: 'Metadati secondari, date, permessi e suggerimenti',
  },
  {
    key: 'red',
    label: 'Rosso Avvisi / Eliminazione',
    hint: 'Pulsanti critici (Delete / Esc) e notifiche errore',
  },
  {
    key: 'brightred',
    label: 'Rosso Brillante / Errori',
    hint: 'Bordi finestre di errore e output stderr shell',
  },
  {
    key: 'brightgreen',
    label: 'Verde Output Terminale',
    hint: 'Output stdout della shell integrata e conferme',
  },
];

const CATEGORY_LABELS: { id: 'all' | ShortcutCategory; label: string }[] = [
  { id: 'all', label: 'TUTTE' },
  { id: 'panels', label: 'PANNELLI & REFRESH' },
  { id: 'tabs', label: 'TAB' },
  { id: 'operations', label: 'OPERAZIONI' },
  { id: 'functionKeys', label: 'F1 - F10' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  initialSection = 'shortcuts',
  initialTheme,
  initialShortcuts,
  onSaveTheme,
  onSaveShortcuts,
  onClose,
}) => {
  const [section, setSection] = useState<SettingsSection>(initialSection);

  // Theme Draft State
  const [themeDraft, setThemeDraft] = useState<ThemeColors>({ ...initialTheme });
  const [colorTab, setColorTab] = useState<ColorCategoryId>('selection');

  // Shortcuts Draft State
  const [shortcutDraft, setShortcutDraft] = useState<ShortcutMap>({ ...initialShortcuts });
  const [shortcutCat, setShortcutCat] = useState<'all' | ShortcutCategory>('all');
  const [shortcutFilter, setShortcutFilter] = useState<string>('');
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);

  const [statusMsg, setStatusMsg] = useState<string>('');
  const [statusTone, setStatusTone] = useState<'info' | 'warn'>('info');

  const showStatus = (msg: string, tone: 'info' | 'warn' = 'info', ms = 3200) => {
    setStatusMsg(msg);
    setStatusTone(tone);
    if (ms > 0) {
      window.setTimeout(() => {
        setStatusMsg((cur) => (cur === msg ? '' : cur));
      }, ms);
    }
  };

  // Capture keystrokes while recording a shortcut, or ESC to close modal
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (recordingId) {
        e.preventDefault();
        e.stopPropagation();

        if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
          setRecordingId(null);
          showStatus('Registrazione shortcut annullata.', 'info', 2000);
          return;
        }

        const combo = eventToShortcut(e);
        if (!combo) {
          return;
        }

        if (!isValidAssignableShortcut(combo)) {
          showStatus(
            `Combinazione '${combo}' non consentita: usa almeno ⌘ Cmd / ⌥ Option / ⌃ Ctrl oppure un tasto F1-F12 / Numpad per mantenere attivo il Quick Jump.`,
            'warn',
            4500
          );
          return;
        }

        const targetDef = SHORTCUT_DEFINITIONS.find((d) => d.id === recordingId);
        let displacedLabel = '';

        setShortcutDraft((prev) => {
          const next = { ...prev };
          for (const def of SHORTCUT_DEFINITIONS) {
            if (def.id !== recordingId && next[def.id] === combo) {
              displacedLabel = def.label;
              next[def.id] = '';
            }
          }
          next[recordingId] = combo;
          return next;
        });

        setRecordingId(null);
        if (displacedLabel) {
          showStatus(
            `Assegnato ${formatShortcutForDisplay(combo)} a "${targetDef?.label}" (rimosso da "${displacedLabel}").`,
            'warn',
            4200
          );
        } else {
          showStatus(
            `Assegnato ${formatShortcutForDisplay(combo)} a "${targetDef?.label}".`,
            'info',
            2600
          );
        }
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        applyThemeToDocument(initialTheme);
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [recordingId, initialTheme, onClose]);

  const updateColor = (key: keyof ThemeColors, value: string) => {
    const next = { ...themeDraft, [key]: value };
    setThemeDraft(next);
    if (/^#[0-9a-fA-F]{6}$/.test(value.trim())) {
      applyThemeToDocument(next);
    }
  };

  const applyPreset = (colors: ThemeColors, presetName: string) => {
    const next = { ...colors };
    setThemeDraft(next);
    applyThemeToDocument(next);
    showStatus(`Preset "${presetName}" applicato in anteprima.`);
  };

  const handleCancel = () => {
    applyThemeToDocument(initialTheme);
    onClose();
  };

  const handleConfirmSave = () => {
    const sanitizedTheme: ThemeColors = { ...DEFAULT_THEME };
    (Object.keys(DEFAULT_THEME) as Array<keyof ThemeColors>).forEach((k) => {
      sanitizedTheme[k] = normalizeHex(themeDraft[k], DEFAULT_THEME[k]);
    });
    applyThemeToDocument(sanitizedTheme);
    onSaveTheme(sanitizedTheme);
    onSaveShortcuts(shortcutDraft);
    onClose();
  };

  const handleExportTheme = () => {
    const blob = new Blob([JSON.stringify(themeDraft, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'norton-mac-theme.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleImportTheme = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const parsed = JSON.parse(String(evt.target?.result || '{}'));
        const next: ThemeColors = { ...themeDraft };
        (Object.keys(DEFAULT_THEME) as Array<keyof ThemeColors>).forEach((k) => {
          if (typeof parsed[k] === 'string') {
            next[k] = normalizeHex(parsed[k], themeDraft[k]);
          }
        });
        setThemeDraft(next);
        applyThemeToDocument(next);
        showStatus(`Tema importato da ${file.name}`);
      } catch {
        showStatus('File JSON tema non valido.', 'warn');
      }
    };
    reader.readAsText(file);
  };

  const resetSingleShortcut = (id: ShortcutActionId) => {
    const defVal = DEFAULT_SHORTCUTS[id];
    setShortcutDraft((prev) => {
      const next = { ...prev };
      if (defVal) {
        for (const def of SHORTCUT_DEFINITIONS) {
          if (def.id !== id && next[def.id] === defVal) {
            next[def.id] = '';
          }
        }
      }
      next[id] = defVal;
      return next;
    });
  };

  const resetAllShortcuts = () => {
    setRecordingId(null);
    setShortcutDraft({ ...DEFAULT_SHORTCUTS });
    showStatus('Tutte le scorciatoie ripristinate ai valori predefiniti.');
  };

  const filteredShortcuts = useMemo(() => {
    const q = shortcutFilter.trim().toLowerCase();
    return SHORTCUT_DEFINITIONS.filter((def) => {
      if (shortcutCat !== 'all' && def.category !== shortcutCat) {
        return false;
      }
      if (!q) return true;
      const binding = shortcutDraft[def.id] || '';
      const displayBinding = formatShortcutForDisplay(binding).toLowerCase();
      return (
        def.label.toLowerCase().includes(q) ||
        def.description.toLowerCase().includes(q) ||
        binding.toLowerCase().includes(q) ||
        displayBinding.includes(q)
      );
    });
  }, [shortcutCat, shortcutFilter, shortcutDraft]);

  const activeColorFields =
    colorTab === 'selection'
      ? SELECTION_FIELDS
      : colorTab === 'gui'
      ? GUI_FIELDS
      : ELEMENT_FIELDS;

  return (
    <div className="fixed inset-0 bg-nc-black/85 flex items-center justify-center p-3 z-50 font-mono select-none">
      <div className="bg-nc-blue border-4 border-nc-brightcyan text-nc-white w-full max-w-5xl h-[88vh] flex flex-col shadow-2xl">
        {/* Top Modal Title + Section Tabs */}
        <div className="bg-nc-cyan text-nc-black px-3 py-1.5 font-bold flex flex-wrap justify-between items-center text-xs gap-2">
          <div className="flex items-center space-x-2">
            <span className="bg-nc-yellow text-nc-black px-2 py-0.5 font-black">
              ⚙️ IMPOSTAZIONI
            </span>
            <button
              type="button"
              onClick={() => {
                setRecordingId(null);
                setSection('shortcuts');
              }}
              className={`px-3 py-0.5 font-black border transition-colors ${
                section === 'shortcuts'
                  ? 'bg-nc-darkblue text-nc-yellow border-nc-white'
                  : 'bg-nc-blue text-nc-white border-nc-black hover:bg-nc-darkblue'
              }`}
            >
              ⌨️ ASSEGNAZIONE SHORTCUT
            </button>
            <button
              type="button"
              onClick={() => {
                setRecordingId(null);
                setSection('colors');
              }}
              className={`px-3 py-0.5 font-black border transition-colors ${
                section === 'colors'
                  ? 'bg-nc-darkblue text-nc-yellow border-nc-white'
                  : 'bg-nc-blue text-nc-white border-nc-black hover:bg-nc-darkblue'
              }`}
            >
              🎨 COLORI GUI &amp; TEMI
            </button>
          </div>
          <button
            type="button"
            onClick={handleCancel}
            className="bg-nc-red text-nc-white hover:bg-nc-brightred px-2.5 py-0.5 font-bold"
          >
            ✕ ESC
          </button>
        </div>

        {/* SECTION 1: SHORTCUT ASSIGNMENT */}
        {section === 'shortcuts' ? (
          <div className="flex-1 flex flex-col p-3 gap-2.5 overflow-hidden bg-nc-blue">
            {/* Toolbar: Category filter + Search */}
            <div className="bg-nc-darkblue border border-nc-cyan p-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                {CATEGORY_LABELS.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setShortcutCat(cat.id)}
                    className={`px-2.5 py-1 text-[11px] font-black border transition-colors ${
                      shortcutCat === cat.id
                        ? 'bg-nc-yellow text-nc-black border-nc-white'
                        : 'bg-nc-blue text-nc-brightcyan border-nc-cyan/60 hover:bg-nc-cyan hover:text-nc-black'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center space-x-2">
                <input
                  type="text"
                  value={shortcutFilter}
                  disabled={Boolean(recordingId)}
                  onChange={(e) => setShortcutFilter(e.target.value)}
                  placeholder="Cerca comando o tasto..."
                  className="bg-nc-black text-nc-yellow border border-nc-cyan px-2 py-1 text-xs outline-none w-52 placeholder:text-nc-gray"
                />
                {shortcutFilter && (
                  <button
                    type="button"
                    onClick={() => setShortcutFilter('')}
                    className="bg-nc-red text-nc-white px-2 py-1 text-xs font-bold"
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>

            {/* Recording Help Banner */}
            <div className="bg-nc-darkblue/80 border border-nc-cyan/50 px-3 py-1.5 text-[11px] flex items-center justify-between text-nc-brightcyan">
              <span>
                {recordingId ? (
                  <span className="text-nc-yellow font-black animate-pulse">
                    🎹 PREMI ORA LA COMBINAZIONE DI TASTI DESIDERATA (es. ⌥F1, ⌘R, ⌘⇧W, F11)... — ESC per annullare
                  </span>
                ) : (
                  <span>
                    Clicca <strong className="text-nc-yellow">[ Assegna ]</strong> su una riga e premi la combinazione (es. <span className="text-nc-white font-bold">⌥F1</span>, <span className="text-nc-white font-bold">⌘R</span>, <span className="text-nc-white font-bold">⌘T</span>, <span className="text-nc-white font-bold">F1-F12</span>).
                  </span>
                )}
              </span>
              <span className="text-nc-gray text-[10px] hidden md:inline">
                ⌘=Cmd • ⌥=Option • ⌃=Ctrl • ⇧=Shift
              </span>
            </div>

            {/* Shortcut List */}
            <div className="flex-1 overflow-y-auto bg-nc-darkblue border border-nc-cyan p-2 space-y-1.5">
              {filteredShortcuts.map((def) => {
                const current = shortcutDraft[def.id] || '';
                const isRecording = recordingId === def.id;
                const isCustom = current !== def.defaultBinding;

                return (
                  <div
                    key={def.id}
                    className={`border p-2 flex items-center justify-between gap-3 transition-colors ${
                      isRecording
                        ? 'bg-nc-black border-2 border-nc-yellow'
                        : 'bg-nc-blue/80 border-nc-cyan/40 hover:border-nc-brightcyan'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center space-x-2">
                        <span className="text-xs font-bold text-nc-white">
                          {def.label}
                        </span>
                        {isCustom && (
                          <span className="text-[9px] bg-nc-yellow text-nc-black px-1 font-black">
                            MODIFICATA
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-nc-gray truncate">
                        {def.description}
                      </div>
                    </div>

                    <div className="flex items-center space-x-2 flex-shrink-0">
                      <div
                        title={current ? `Codice: ${current}` : 'Nessuna scorciatoia assegnata'}
                        className={`min-w-[110px] text-center px-2.5 py-1 border text-xs font-black ${
                          isRecording
                            ? 'bg-nc-yellow text-nc-black border-nc-white animate-pulse'
                            : current
                            ? 'bg-nc-black text-nc-yellow border-nc-brightcyan'
                            : 'bg-nc-darkblue text-nc-gray border-nc-cyan/40'
                        }`}
                      >
                        {isRecording
                          ? 'PREMI TASTI...'
                          : current
                          ? formatShortcutForDisplay(current)
                          : '— Nessuna —'}
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setRecordingId((prev) => (prev === def.id ? null : def.id))
                        }
                        className={`px-3 py-1 text-xs font-bold border transition-colors ${
                          isRecording
                            ? 'bg-nc-red text-nc-white border-nc-white'
                            : 'bg-nc-cyan text-nc-black border-nc-white hover:bg-nc-yellow'
                        }`}
                      >
                        {isRecording ? 'Annulla' : 'Assegna'}
                      </button>

                      <button
                        type="button"
                        disabled={!current}
                        onClick={() => {
                          setRecordingId(null);
                          setShortcutDraft((prev) => ({ ...prev, [def.id]: '' }));
                        }}
                        title="Rimuovi scorciatoia"
                        className="px-2 py-1 text-xs font-bold border border-nc-cyan/50 bg-nc-darkblue text-nc-brightred hover:bg-nc-red hover:text-nc-white disabled:opacity-30"
                      >
                        ✕
                      </button>

                      <button
                        type="button"
                        disabled={!isCustom}
                        onClick={() => resetSingleShortcut(def.id)}
                        title={`Ripristina default (${formatShortcutForDisplay(def.defaultBinding)})`}
                        className="px-2 py-1 text-xs font-bold border border-nc-cyan/50 bg-nc-darkblue text-nc-brightcyan hover:bg-nc-cyan hover:text-nc-black disabled:opacity-30"
                      >
                        ↺
                      </button>
                    </div>
                  </div>
                );
              })}

              {filteredShortcuts.length === 0 && (
                <div className="text-center text-nc-gray py-8 text-xs italic">
                  Nessuna scorciatoia trovata per "{shortcutFilter}".
                </div>
              )}
            </div>
          </div>
        ) : (
          /* SECTION 2: COLOR & THEME EDITOR */
          <div className="flex-1 grid grid-cols-12 gap-3 p-3 overflow-hidden">
            {/* Left Column: Presets + Live Mini Preview */}
            <div className="col-span-5 flex flex-col space-y-3 overflow-hidden">
              <div className="bg-nc-darkblue border border-nc-cyan p-2.5 flex-1 flex flex-col overflow-hidden">
                <div className="text-nc-yellow font-bold text-xs border-b border-nc-cyan/40 pb-1 mb-2">
                  PALETTE PREDEFINITE (1-CLICK)
                </div>
                <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
                  {THEME_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyPreset(preset.colors, preset.name)}
                      className="w-full text-left p-2 border border-nc-cyan/40 hover:border-nc-brightcyan bg-nc-blue/60 hover:bg-nc-blue transition-colors flex items-center justify-between group"
                    >
                      <div className="pr-2 overflow-hidden">
                        <div className="text-xs font-bold text-nc-white group-hover:text-nc-yellow truncate">
                          {preset.name}
                        </div>
                        <div className="text-[10px] text-nc-gray truncate">
                          {preset.description}
                        </div>
                      </div>
                      <div className="flex space-x-0.5 flex-shrink-0 border border-white/30 p-0.5 bg-black">
                        <span
                          className="w-3 h-4 block"
                          style={{ backgroundColor: preset.colors.blue }}
                          title="Sfondo"
                        />
                        <span
                          className="w-3 h-4 block"
                          style={{ backgroundColor: preset.colors.cursorBg }}
                          title="Cursore"
                        />
                        <span
                          className="w-3 h-4 block"
                          style={{ backgroundColor: preset.colors.markedText }}
                          title="Selezione"
                        />
                        <span
                          className="w-3 h-4 block"
                          style={{ backgroundColor: preset.colors.dirText }}
                          title="Cartelle"
                        />
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Live Interactive Preview Box */}
              <div className="border-2 border-nc-brightcyan bg-nc-blue text-[11px] shadow-inner">
                <div className="bg-nc-cyan text-nc-black px-2 py-0.5 font-bold flex justify-between border-b border-nc-cyan">
                  <span>
                    ANTEPRIMA LIVE: <span className="text-nc-yellow">~/Progetti</span>
                  </span>
                  <span className="bg-nc-darkblue text-nc-white px-1 text-[10px]">
                    MAC HD
                  </span>
                </div>
                <div className="bg-nc-darkblue text-nc-brightcyan font-bold grid grid-cols-12 px-2 py-0.5 border-b border-nc-cyan text-[10px]">
                  <div className="col-span-7">Name</div>
                  <div className="col-span-5 text-right">Size</div>
                </div>
                <div className="divide-y divide-transparent">
                  <div className="grid grid-cols-12 px-2 py-0.5 text-nc-updir font-bold">
                    <div className="col-span-8">▲ [ .. ]</div>
                    <div className="col-span-4 text-right">&lt;UP-DIR&gt;</div>
                  </div>
                  <div className="grid grid-cols-12 px-2 py-0.5 text-nc-dir font-bold">
                    <div className="col-span-8">📁 [Documenti]</div>
                    <div className="col-span-4 text-right">&lt;DIR&gt;</div>
                  </div>
                  <div className="grid grid-cols-12 px-2 py-0.5 text-nc-marked font-bold">
                    <div className="col-span-8">★ 📁 [ Sorgenti ]</div>
                    <div className="col-span-4 text-right">142.8M</div>
                  </div>
                  <div className="grid grid-cols-12 px-2 py-0.5 bg-nc-cursorbg text-nc-cursortext font-bold">
                    <div className="col-span-8">▶ app_config.toml</div>
                    <div className="col-span-4 text-right">12k</div>
                  </div>
                  <div className="grid grid-cols-12 px-2 py-0.5 bg-nc-cursormarkedbg text-nc-cursormarkedtext font-bold">
                    <div className="col-span-8">★ release_universal.zip</div>
                    <div className="col-span-4 text-right">20.7M</div>
                  </div>
                  <div className="grid grid-cols-12 px-2 py-0.5 text-nc-archive font-bold">
                    <div className="col-span-8">📦 backup_2026.tar.gz</div>
                    <div className="col-span-4 text-right">8.4M</div>
                  </div>
                  <div className="grid grid-cols-12 px-2 py-0.5 text-nc-file">
                    <div className="col-span-8">README.md</div>
                    <div className="col-span-4 text-right">4,120</div>
                  </div>
                </div>
                <div className="bg-nc-darkblue text-nc-yellow px-2 py-0.5 border-t border-nc-cyan flex justify-between text-[10px] font-bold">
                  <span>2 selected (163.5 MB)</span>
                  <span className="text-nc-white">Free: 248.1 GB</span>
                </div>
              </div>
            </div>

            {/* Right Column: Granular Color Pickers */}
            <div className="col-span-7 bg-nc-darkblue border border-nc-cyan p-3 flex flex-col overflow-hidden">
              <div className="grid grid-cols-3 gap-1.5 border-b border-nc-cyan pb-2.5 mb-3 text-xs">
                <button
                  type="button"
                  onClick={() => setColorTab('selection')}
                  className={`py-1.5 px-2 font-black border transition-colors ${
                    colorTab === 'selection'
                      ? 'bg-nc-yellow text-nc-black border-nc-white'
                      : 'bg-nc-blue text-nc-white border-nc-cyan hover:bg-nc-cyan hover:text-nc-black'
                  }`}
                >
                  🎯 CURSORE &amp; SELEZIONE
                </button>
                <button
                  type="button"
                  onClick={() => setColorTab('gui')}
                  className={`py-1.5 px-2 font-black border transition-colors ${
                    colorTab === 'gui'
                      ? 'bg-nc-yellow text-nc-black border-nc-white'
                      : 'bg-nc-blue text-nc-white border-nc-cyan hover:bg-nc-cyan hover:text-nc-black'
                  }`}
                >
                  🖥️ PANNELLI &amp; GUI
                </button>
                <button
                  type="button"
                  onClick={() => setColorTab('elements')}
                  className={`py-1.5 px-2 font-black border transition-colors ${
                    colorTab === 'elements'
                      ? 'bg-nc-yellow text-nc-black border-nc-white'
                      : 'bg-nc-blue text-nc-white border-nc-cyan hover:bg-nc-cyan hover:text-nc-black'
                  }`}
                >
                  📁 FILE, CARTELLE &amp; TESTI
                </button>
              </div>

              <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                {activeColorFields.map((field) => {
                  const currentVal = themeDraft[field.key];
                  const pickerVal = /^#[0-9a-fA-F]{6}$/.test(currentVal)
                    ? currentVal
                    : normalizeHex(currentVal, DEFAULT_THEME[field.key]);
                  const isModified =
                    pickerVal.toUpperCase() !== DEFAULT_THEME[field.key].toUpperCase();

                  return (
                    <div
                      key={field.key}
                      className="bg-nc-blue/80 border border-nc-cyan/40 p-2 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-bold text-nc-white flex items-center space-x-2">
                          <span>{field.label}</span>
                          {isModified && (
                            <span className="text-[9px] bg-nc-yellow text-nc-black px-1 font-black">
                              CUSTOM
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-nc-gray truncate">
                          {field.hint}
                        </div>
                      </div>

                      <div className="flex items-center space-x-2 flex-shrink-0">
                        <input
                          type="color"
                          value={pickerVal}
                          onChange={(e) => updateColor(field.key, e.target.value.toUpperCase())}
                          className="w-9 h-7 p-0 border-2 border-nc-white bg-transparent cursor-pointer"
                          title={`Scegli colore per ${field.label}`}
                        />
                        <input
                          type="text"
                          value={currentVal}
                          maxLength={7}
                          onChange={(e) => updateColor(field.key, e.target.value)}
                          onBlur={() =>
                            updateColor(
                              field.key,
                              normalizeHex(currentVal, DEFAULT_THEME[field.key])
                            )
                          }
                          className="w-20 bg-nc-black text-nc-yellow border border-nc-cyan px-1.5 py-1 text-xs font-mono uppercase outline-none text-center"
                        />
                        <button
                          type="button"
                          onClick={() => updateColor(field.key, DEFAULT_THEME[field.key])}
                          disabled={!isModified}
                          title="Ripristina valore originale DOS"
                          className="px-1.5 py-1 text-xs border border-nc-cyan/50 bg-nc-darkblue text-nc-brightcyan hover:bg-nc-cyan hover:text-nc-black disabled:opacity-30 font-bold"
                        >
                          ↺
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Status Message */}
        {statusMsg && (
          <div
            className={`px-3 py-1 text-center text-xs font-bold ${
              statusTone === 'warn'
                ? 'bg-nc-red text-nc-white'
                : 'bg-nc-yellow text-nc-black'
            }`}
          >
            {statusMsg}
          </div>
        )}

        {/* Footer Actions */}
        <div className="bg-nc-cyan text-nc-black px-3 py-1.5 text-xs font-bold flex flex-wrap justify-between items-center border-t border-nc-brightcyan gap-2">
          <div className="flex items-center space-x-2">
            {section === 'shortcuts' ? (
              <button
                type="button"
                onClick={resetAllShortcuts}
                className="bg-nc-darkblue text-nc-white hover:bg-nc-black px-3 py-1 border border-nc-white"
              >
                ↺ Ripristina Tutte le Shortcut Default
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => applyPreset(DEFAULT_THEME, 'Norton Classic (DOS 5.0)')}
                  className="bg-nc-darkblue text-nc-white hover:bg-nc-black px-3 py-1 border border-nc-white"
                >
                  ↺ Reset Default DOS
                </button>
                <button
                  type="button"
                  onClick={handleExportTheme}
                  className="bg-nc-blue text-nc-white hover:bg-nc-darkblue px-2.5 py-1 border border-nc-black"
                >
                  📤 Esporta Tema
                </button>
                <label className="bg-nc-blue text-nc-white hover:bg-nc-darkblue px-2.5 py-1 border border-nc-black cursor-pointer">
                  📥 Importa Tema
                  <input
                    type="file"
                    accept=".json"
                    onChange={handleImportTheme}
                    className="hidden"
                  />
                </label>
              </>
            )}
          </div>

          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={handleCancel}
              className="bg-nc-red text-nc-white hover:bg-nc-brightred px-4 py-1 font-bold"
            >
              Annulla (ESC)
            </button>
            <button
              type="button"
              onClick={handleConfirmSave}
              className="bg-nc-yellow text-nc-black hover:bg-nc-white px-5 py-1 font-black border-2 border-nc-black shadow"
            >
              ✓ SALVA IMPOSTAZIONI
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
