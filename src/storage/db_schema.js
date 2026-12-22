export const DB_NAME = 'notesheet_local_db';
export const SCHEMA_VERSION = 1;

export const STORES = Object.freeze({
  FOLDERS: 'folders',
  NOTEBOOKS: 'notebooks',
  PAGES: 'pages',
  STROKES: 'strokes',
  ASSETS: 'assets',
  JOURNAL: 'journal',
  SETTINGS: 'settings',
});

export const DEFAULT_LAYERS = Object.freeze([
  {
    layerId: 'layer_underlay',
    name: '下敷き',
    role: 'underlay',
    colorTag: '#64748b',
    order: 0,
    visible: true,
    locked: true,
    opacity: 1,
    blendMode: 'normal',
    scope: 'notebook',
  },
  {
    layerId: 'layer_main',
    name: 'メイン筆記',
    role: 'ink_mixed',
    colorTag: '#2563eb',
    order: 1,
    visible: true,
    locked: false,
    opacity: 1,
    blendMode: 'normal',
    scope: 'notebook',
  },
  {
    layerId: 'layer_redsheet',
    name: '赤シート',
    role: 'red_sheet',
    colorTag: '#dc2626',
    order: 2,
    visible: true,
    locked: false,
    opacity: 1,
    blendMode: 'normal',
    scope: 'notebook',
  },
]);

export const DEFAULT_SETTINGS = Object.freeze({
  themeMode: 'system',          // 'light' | 'dark' | 'system'
  paperDarkInvert: false,       // UIダークとは独立して紙面反転するかどうか
  toolbarAnchor: 'left',        // 'left' | 'right' | 'top' | 'bottom'
  modifierKey: 'ctrl',          // 'ctrl' | 'cmd'
  palmCooldownMs: 220,          // ペン離脱後のタッチ抑制クールダウン
  backupWarnChanges: 20,        // 未バックアップ変更数の警告しきい値
  backupWarnDays: 7,            // 未バックアップ経過日数の警告しきい値
  lastBackupAt: null,
  lastBackupMode: null,
  changesSinceBackup: 0,
});

export const PAPER_SIZES = Object.freeze({
  a4_portrait: { width: 794, height: 1123, label: 'A4 縦' },
  a4_landscape: { width: 1123, height: 794, label: 'A4 横' },
  b5_portrait: { width: 688, height: 972, label: 'B5 縦' },
  b5_landscape: { width: 972, height: 688, label: 'B5 横' },
  wide_16_10: { width: 1120, height: 700, label: 'ワイド 16:10' },
});

export const TEMPLATES = Object.freeze([
  { id: 'grid', label: '方眼' },
  { id: 'ruled', label: '横罫' },
  { id: 'dot', label: 'ドット' },
  { id: 'plain', label: '無地' },
  { id: 'cornell', label: 'コーネル式' },
]);

export function uid(prefix = 'id') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  const rnd = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rnd}`;
}

/**
 * IndexedDB の段階的マイグレーション実行
 */
export function runMigrations(db, oldVersion, newVersion) {
  if (oldVersion < 1 && newVersion >= 1) {
    if (!db.objectStoreNames.contains(STORES.FOLDERS)) {
      const s = db.createObjectStore(STORES.FOLDERS, { keyPath: 'folderId' });
      s.createIndex('parentId', 'parentId', { unique: false });
      s.createIndex('sortOrder', 'sortOrder', { unique: false });
    }
    if (!db.objectStoreNames.contains(STORES.NOTEBOOKS)) {
      const s = db.createObjectStore(STORES.NOTEBOOKS, { keyPath: 'notebookId' });
      s.createIndex('folderId', 'folderId', { unique: false });
      s.createIndex('tags', 'tags', { unique: false, multiEntry: true });
      s.createIndex('updatedAt', 'updatedAt', { unique: false });
      s.createIndex('deletedAt', 'deletedAt', { unique: false });
    }
    if (!db.objectStoreNames.contains(STORES.PAGES)) {
      const s = db.createObjectStore(STORES.PAGES, { keyPath: 'pageId' });
      s.createIndex('notebookId', 'notebookId', { unique: false });
      s.createIndex('updatedAt', 'updatedAt', { unique: false });
    }
    if (!db.objectStoreNames.contains(STORES.STROKES)) {
      const s = db.createObjectStore(STORES.STROKES, { keyPath: 'strokeId' });
      s.createIndex('pageId', 'pageId', { unique: false });
      s.createIndex('pageLayer', ['pageId', 'layerId'], { unique: false });
      s.createIndex('kind', 'kind', { unique: false });
    }
    if (!db.objectStoreNames.contains(STORES.ASSETS)) {
      const s = db.createObjectStore(STORES.ASSETS, { keyPath: 'assetId' });
      s.createIndex('contentHash', 'contentHash', { unique: false });
    }
    if (!db.objectStoreNames.contains(STORES.JOURNAL)) {
      const s = db.createObjectStore(STORES.JOURNAL, { keyPath: 'seqId', autoIncrement: true });
      s.createIndex('notebookId', 'notebookId', { unique: false });
      s.createIndex('pageId', 'pageId', { unique: false });
    }
    if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
      db.createObjectStore(STORES.SETTINGS, { keyPath: 'key' });
    }
  }
}

export async function computeHashHex(arrayBuffer) {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const digest = await crypto.subtle.digest('SHA-256', arrayBuffer);
    const bytes = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return `sha256:${hex}`;
  }
  // 非セキュアコンテキスト（LAN HTTPテスト時など）向け簡易64bit相当フォールバックハッシュ
  const bytes = new Uint8Array(arrayBuffer);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[i] ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `fnv:${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}_${bytes.length}`;
}

export function clonePlain(obj) {
  if (typeof structuredClone === 'function') {
    return structuredClone(obj);
  }
  return JSON.parse(JSON.stringify(obj));
}
