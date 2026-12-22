import { DEFAULT_SETTINGS } from '../storage/db_schema.js';

const initialState = {
  route: 'library', // 'library' | 'editor' | 'settings'
  activeNotebookId: null,
  selectedFolderId: null, // null = すべて, '__trash__' = ゴミ箱
  selectedTag: null,
  searchQuery: '',
  settings: { ...DEFAULT_SETTINGS },
  env: {
    isStandalone: false,
    persisted: false,
    storageUsage: 0,
    storageQuota: 0,
    pdfEngine: 'unchecked',
  },
  swUpdateReady: false,
  tabReadOnlyConflict: false,
  missingAssetsCount: 0,
  recoveryNotice: null,
  toolState: {
    tool: 'ballpoint', // 'pan' | 'ballpoint' | 'fountain' | 'pencil' | 'highlighter' | 'eraser'
    color: '#0f172a',
    width: 2.6,
    eraserRadius: 14,
  },
};

let state = initialState;
const listeners = new Set();

export function getState() {
  return state;
}

export function setState(updater) {
  const patch = typeof updater === 'function' ? updater(state) : updater;
  if (!patch) return;
  state = { ...state, ...patch };
  for (const fn of listeners) {
    try {
      fn(state);
    } catch (err) {
      console.error('store listener error:', err);
    }
  }
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function applyThemeToDom(themeMode) {
  let resolved = themeMode;
  if (themeMode === 'system' || !themeMode) {
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    resolved = prefersDark ? 'dark' : 'light';
  }
  document.documentElement.setAttribute('data-theme', resolved);
  try {
    localStorage.setItem('notesheet_theme_hint', themeMode === 'system' ? '' : resolved);
  } catch (_) {}
}
