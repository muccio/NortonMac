export type ShortcutActionId =
  | 'sourceLeft'
  | 'sourceRight'
  | 'refreshActive'
  | 'refreshBoth'
  | 'newTab'
  | 'closeTab'
  | 'nextTab'
  | 'prevTab'
  | 'switchPane'
  | 'toggleHidden'
  | 'openSettings'
  | 'duplicate'
  | 'packArchive'
  | 'selectAll'
  | 'invertSelect'
  | 'clearSelect'
  | 'f1Help'
  | 'f2Menu'
  | 'f3View'
  | 'f4Edit'
  | 'f5Copy'
  | 'f6Move'
  | 'f7MkDir'
  | 'f8Delete'
  | 'f9Connect'
  | 'f10Quit';

export type ShortcutMap = Record<ShortcutActionId, string>;

export type ShortcutCategory = 'panels' | 'tabs' | 'operations' | 'functionKeys';

export interface ShortcutDefinition {
  id: ShortcutActionId;
  category: ShortcutCategory;
  label: string;
  description: string;
  defaultBinding: string;
}

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  // Pannelli & Sorgenti
  {
    id: 'sourceLeft',
    category: 'panels',
    label: 'Sorgente Tab Attivo Sinistra',
    description: 'Apre il selettore di dischi, cartelle rapide e server remoti per il tab attivo a sinistra',
    defaultBinding: 'Alt+F1',
  },
  {
    id: 'sourceRight',
    category: 'panels',
    label: 'Sorgente Tab Attivo Destra',
    description: 'Apre il selettore di dischi, cartelle rapide e server remoti per il tab attivo a destra',
    defaultBinding: 'Alt+F2',
  },
  {
    id: 'refreshActive',
    category: 'panels',
    label: 'Aggiorna (Refresh) Pannello Attivo',
    description: 'Ricarica immediatamente il contenuto della directory o server remoto nel pannello attivo',
    defaultBinding: 'Meta+r',
  },
  {
    id: 'refreshBoth',
    category: 'panels',
    label: 'Aggiorna Entrambi i Pannelli',
    description: 'Ricarica contemporaneamente sia il pannello sinistro che il pannello destro',
    defaultBinding: 'Meta+Shift+r',
  },
  {
    id: 'switchPane',
    category: 'panels',
    label: 'Cambia Pannello (Sinistra ↔ Destra)',
    description: 'Sposta il focus attivo tra il pannello di sinistra e quello di destra',
    defaultBinding: 'Tab',
  },
  {
    id: 'toggleHidden',
    category: 'panels',
    label: 'Mostra / Nascondi File Nascosti',
    description: 'Attiva o disattiva la visualizzazione di file e cartelle nascoste (dotfiles)',
    defaultBinding: 'Meta+.',
  },
  {
    id: 'openSettings',
    category: 'panels',
    label: 'Impostazioni (Colori & Shortcut)',
    description: 'Apre la finestra delle impostazioni di NortonMac',
    defaultBinding: 'Meta+,',
  },

  // Gestione Tab
  {
    id: 'newTab',
    category: 'tabs',
    label: 'Nuovo Tab (Pannello Attivo)',
    description: 'Apre una nuova scheda nel pannello attivo clonando il percorso corrente',
    defaultBinding: 'Meta+t',
  },
  {
    id: 'closeTab',
    category: 'tabs',
    label: 'Chiudi Tab Attivo',
    description: 'Chiude la scheda corrente nel pannello attivo (se ce ne sono più di una)',
    defaultBinding: 'Meta+Shift+w',
  },
  {
    id: 'nextTab',
    category: 'tabs',
    label: 'Tab Successivo',
    description: 'Passa alla scheda successiva nel pannello attivo',
    defaultBinding: 'Ctrl+Tab',
  },
  {
    id: 'prevTab',
    category: 'tabs',
    label: 'Tab Precedente',
    description: 'Torna alla scheda precedente nel pannello attivo',
    defaultBinding: 'Ctrl+Shift+Tab',
  },

  // Operazioni & Selezione
  {
    id: 'duplicate',
    category: 'operations',
    label: 'Duplica File o Cartella',
    description: 'Duplica sul posto gli elementi selezionati (Locale e FTP/FTPS/SFTP)',
    defaultBinding: 'Meta+d',
  },
  {
    id: 'packArchive',
    category: 'operations',
    label: 'Comprimi in Archivio (.zip / .tar.gz)',
    description: 'Crea un nuovo archivio compresso con gli elementi selezionati',
    defaultBinding: 'Alt+F5',
  },
  {
    id: 'selectAll',
    category: 'operations',
    label: 'Seleziona Tutti gli Elementi',
    description: 'Seleziona/deseleziona tutti gli elementi del pannello attivo (funziona sempre anche Numpad *)',
    defaultBinding: 'Meta+a',
  },
  {
    id: 'invertSelect',
    category: 'operations',
    label: 'Inverti Selezione',
    description: 'Inverte la selezione corrente nel pannello attivo',
    defaultBinding: '',
  },
  {
    id: 'clearSelect',
    category: 'operations',
    label: 'Deseleziona Tutto',
    description: 'Rimuove la selezione da tutti gli elementi del pannello attivo',
    defaultBinding: '',
  },

  // Tasti Funzione NC
  {
    id: 'f1Help',
    category: 'functionKeys',
    label: 'F1 — Aiuto (Help)',
    description: 'Apre il manuale e il riepilogo delle scorciatoie',
    defaultBinding: 'F1',
  },
  {
    id: 'f2Menu',
    category: 'functionKeys',
    label: 'F2 — Menu Principale',
    description: 'Apre il menu rapido dei comandi e volumi',
    defaultBinding: 'F2',
  },
  {
    id: 'f3View',
    category: 'functionKeys',
    label: 'F3 — Visualizza File (View)',
    description: 'Apre il visualizzatore rapido Testo / Hex / Media / PDF',
    defaultBinding: 'F3',
  },
  {
    id: 'f4Edit',
    category: 'functionKeys',
    label: 'F4 — Modifica File (Edit)',
    description: 'Apre editor di testo integrato sul file selezionato',
    defaultBinding: 'F4',
  },
  {
    id: 'f5Copy',
    category: 'functionKeys',
    label: 'F5 — Copia (Copy)',
    description: 'Copia o estrae elementi verso il pannello opposto',
    defaultBinding: 'F5',
  },
  {
    id: 'f6Move',
    category: 'functionKeys',
    label: 'F6 — Sposta / Rinomina (Move)',
    description: 'Sposta o rinomina file e cartelle',
    defaultBinding: 'F6',
  },
  {
    id: 'f7MkDir',
    category: 'functionKeys',
    label: 'F7 — Nuova Cartella (MkDir)',
    description: 'Crea una nuova directory nel percorso corrente',
    defaultBinding: 'F7',
  },
  {
    id: 'f8Delete',
    category: 'functionKeys',
    label: 'F8 — Elimina (Delete)',
    description: 'Sposta nel cestino o elimina definitivamente (anche ricorsivo FTP/SFTP)',
    defaultBinding: 'F8',
  },
  {
    id: 'f9Connect',
    category: 'functionKeys',
    label: 'F9 — Gestore Siti SFTP / FTP',
    description: 'Apre il Gestore Siti per connettersi a server remoti',
    defaultBinding: 'F9',
  },
  {
    id: 'f10Quit',
    category: 'functionKeys',
    label: 'F10 — Esci',
    description: 'Chiude Norton Commander',
    defaultBinding: 'F10',
  },
];

export const DEFAULT_SHORTCUTS: ShortcutMap = SHORTCUT_DEFINITIONS.reduce((acc, def) => {
  acc[def.id] = def.defaultBinding;
  return acc;
}, {} as ShortcutMap);

const STORAGE_KEY = 'nortonmac_shortcuts_v1';

export function loadSavedShortcuts(): ShortcutMap {
  const result: ShortcutMap = { ...DEFAULT_SHORTCUTS };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return result;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      (Object.keys(DEFAULT_SHORTCUTS) as ShortcutActionId[]).forEach((k) => {
        if (typeof parsed[k] === 'string') {
          result[k] = parsed[k];
        }
      });
    }
  } catch (e) {
    console.warn('Failed to load saved shortcuts:', e);
  }
  return result;
}

export function saveShortcutsToStorage(shortcuts: ShortcutMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(shortcuts));
  } catch (e) {
    console.warn('Failed to save shortcuts:', e);
  }
}

const CODE_KEY_FALLBACK: Record<string, string> = {
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
};

const NAMED_SPECIAL_KEYS = new Set([
  'Tab',
  'Enter',
  'Backspace',
  'Escape',
  'Insert',
  'Delete',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

export function eventToShortcut(e: KeyboardEvent): string | null {
  const ignored = [
    'Meta',
    'Control',
    'Alt',
    'Shift',
    'CapsLock',
    'Fn',
    'FnLock',
    'NumLock',
    'ScrollLock',
    'Dead',
    'Unidentified',
  ];
  if (ignored.includes(e.key)) {
    return null;
  }

  let keyToken = '';

  if (/^F([1-9]|1[0-2])$/.test(e.key)) {
    keyToken = e.key;
  } else if (/^F([1-9]|1[0-2])$/.test(e.code)) {
    keyToken = e.code;
  } else if (e.code === 'NumpadMultiply') {
    keyToken = 'Numpad*';
  } else if (e.code === 'NumpadAdd') {
    keyToken = 'Numpad+';
  } else if (e.code === 'NumpadSubtract') {
    keyToken = 'Numpad-';
  } else if (e.code === 'NumpadDivide') {
    keyToken = 'Numpad/';
  } else if (NAMED_SPECIAL_KEYS.has(e.key)) {
    keyToken = e.key;
  } else if (e.code === 'Space' || e.key === ' ') {
    keyToken = 'Space';
  } else if (e.altKey) {
    // On macOS, Option (Alt) replaces e.key with special characters (e.g. Option+R -> ®).
    // Resolve back to physical key via e.code so Option shortcuts work consistently!
    if (/^Key[A-Z]$/.test(e.code)) {
      keyToken = e.code.slice(3).toLowerCase();
    } else if (/^Digit[0-9]$/.test(e.code)) {
      keyToken = e.code.slice(5);
    } else if (CODE_KEY_FALLBACK[e.code]) {
      keyToken = CODE_KEY_FALLBACK[e.code];
    } else if (e.key.length === 1) {
      keyToken = e.key.toLowerCase();
    }
  } else if (e.key.length === 1) {
    keyToken = e.key.toLowerCase();
  }

  if (!keyToken) {
    return null;
  }

  const mods: string[] = [];
  if (e.metaKey) mods.push('Meta');
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');

  return [...mods, keyToken].join('+');
}

export function isValidAssignableShortcut(shortcut: string): boolean {
  if (!shortcut) return false;
  const parts = shortcut.split('+');
  const key = parts[parts.length - 1];
  const hasModifier = parts.length > 1;
  const isFunctionKey = /^F([1-9]|1[0-2])$/.test(key);
  const isNumpadOp = key.startsWith('Numpad');
  const isSpecial = key === 'Tab' || key === 'Insert';

  // Require a modifier, Function key, Numpad operator, Tab, or Insert so regular typing (Quick Jump) stays unbroken
  return hasModifier || isFunctionKey || isNumpadOp || isSpecial;
}

export function formatShortcutForDisplay(shortcut: string): string {
  if (!shortcut) return 'Nessuna';
  const parts = shortcut.split('+');
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1);

  const modSymbols = mods
    .map((m) => {
      if (m === 'Meta') return '⌘';
      if (m === 'Alt') return '⌥';
      if (m === 'Ctrl') return '⌃';
      if (m === 'Shift') return '⇧';
      return m;
    })
    .join('');

  let prettyKey = key;
  if (key.length === 1) {
    prettyKey = key.toUpperCase();
  } else if (key === 'Numpad*') {
    prettyKey = 'Numpad *';
  } else if (key === 'ArrowUp') {
    prettyKey = '↑';
  } else if (key === 'ArrowDown') {
    prettyKey = '↓';
  } else if (key === 'ArrowLeft') {
    prettyKey = '←';
  } else if (key === 'ArrowRight') {
    prettyKey = '→';
  }

  return `${modSymbols}${prettyKey}`;
}

export function findActionByShortcut(
  shortcuts: ShortcutMap,
  pressedShortcut: string
): ShortcutActionId | null {
  if (!pressedShortcut) return null;
  for (const def of SHORTCUT_DEFINITIONS) {
    if (shortcuts[def.id] && shortcuts[def.id] === pressedShortcut) {
      return def.id;
    }
  }
  return null;
}
