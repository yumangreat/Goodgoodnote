import { SCHEMA_VERSION, STORES } from './db_schema.js';
import { getStorage } from './storage_adapter.js';
import { buildZipBytes, parseZipBytes } from './mini_zip.js';

const FORMAT_TAG = 'notesheet-backup';

function formatStamp(ts = Date.now()) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1500);
}

/**
 * 3段階バックアップ生成:
 * - 'diff': 前回バックアップ以降に更新された軽量差分JSON
 * - 'lightweight': 全構造・手書き・設定（PDFバイナリ除外・再紐づけ用メタ保持）JSON
 * - 'full': PDF/画像バイナリ込みの完全ZIP
 */
export async function exportBackup(mode = 'lightweight') {
  const storage = getStorage();
  const settings = await storage.settings.loadSettings();
  const since = mode === 'diff' ? (settings.lastBackupAt || 0) : 0;
  const now = Date.now();

  let [folders, notebooks, pages, strokes, assetsMeta] = await Promise.all([
    storage.dumpStore(STORES.FOLDERS),
    storage.dumpStore(STORES.NOTEBOOKS),
    storage.dumpStore(STORES.PAGES),
    storage.dumpStore(STORES.STROKES),
    storage.assets.listAssets({ includeBlob: mode === 'full' }),
  ]);

  if (mode === 'diff') {
    folders = folders.filter((f) => (f.updatedAt || 0) >= since);
    notebooks = notebooks.filter((n) => (n.updatedAt || 0) >= since);
    pages = pages.filter((p) => (p.updatedAt || 0) >= since);
    strokes = strokes.filter((s) => (s.updatedAt || s.createdAt || 0) >= since);
    assetsMeta = assetsMeta.filter((a) => (a.createdAt || 0) >= since);
  }

  const cleanSettings = { ...settings };
  const strippedAssets = assetsMeta.map(({ blob, ...meta }) => meta);

  const manifest = {
    format: FORMAT_TAG,
    mode,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: now,
    sinceTimestamp: since || null,
    counts: {
      folders: folders.length,
      notebooks: notebooks.length,
      pages: pages.length,
      strokes: strokes.length,
      assets: strippedAssets.length,
    },
  };

  let filename = '';
  let blob = null;

  if (mode === 'full') {
    const enc = new TextEncoder();
    const entries = [
      { name: 'manifest.json', data: enc.encode(JSON.stringify(manifest, null, 2)) },
      { name: 'data/folders.json', data: enc.encode(JSON.stringify(folders)) },
      { name: 'data/notebooks.json', data: enc.encode(JSON.stringify(notebooks)) },
      { name: 'data/pages.json', data: enc.encode(JSON.stringify(pages)) },
      { name: 'data/strokes.json', data: enc.encode(JSON.stringify(strokes)) },
      { name: 'data/settings.json', data: enc.encode(JSON.stringify(cleanSettings)) },
      { name: 'data/assets_meta.json', data: enc.encode(JSON.stringify(strippedAssets)) },
    ];
    for (const a of assetsMeta) {
      if (a.blob) {
        const bytes = new Uint8Array(await a.blob.arrayBuffer());
        entries.push({ name: `assets/${a.assetId}.bin`, data: bytes });
      }
    }
    const zipBytes = buildZipBytes(entries, new Date(now));
    blob = new Blob([zipBytes], { type: 'application/zip' });
    filename = `notesheet-full-${formatStamp(now)}.zip`;
  } else {
    const payload = {
      manifest,
      data: {
        folders,
        notebooks,
        pages,
        strokes,
        settings: cleanSettings,
        assetsMeta: strippedAssets,
      },
    };
    blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    filename = `notesheet-${mode}-${formatStamp(now)}.json`;
  }

  await storage.settings.patchSettings({
    lastBackupAt: now,
    lastBackupMode: mode,
    changesSinceBackup: 0,
  });

  triggerDownload(blob, filename);
  return { filename, byteSize: blob.size, manifest };
}

/**
 * バックアップファイル事前検証（実際のDB書き込み前に構造と整合性をチェック）
 */
export async function inspectBackupFile(file) {
  const lower = (file.name || '').toLowerCase();
  let manifest;
  let data;
  const assetBlobs = new Map();

  if (lower.endsWith('.zip')) {
    const buf = await file.arrayBuffer();
    const files = parseZipBytes(buf);
    const dec = new TextDecoder('utf-8');
    const readJson = (name, fallback) => {
      const raw = files.get(name);
      return raw ? JSON.parse(dec.decode(raw)) : fallback;
    };
    manifest = readJson('manifest.json', null);
    if (!manifest) throw new Error('ZIP内に manifest.json が見つかりません。');
    data = {
      folders: readJson('data/folders.json', []),
      notebooks: readJson('data/notebooks.json', []),
      pages: readJson('data/pages.json', []),
      strokes: readJson('data/strokes.json', []),
      settings: readJson('data/settings.json', {}),
      assetsMeta: readJson('data/assets_meta.json', []),
    };
    for (const meta of data.assetsMeta) {
      const bin = files.get(`assets/${meta.assetId}.bin`);
      if (bin) {
        assetBlobs.set(meta.assetId, new Blob([bin], { type: meta.mime || 'application/octet-stream' }));
      }
    }
  } else {
    const text = await file.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (_) {
      throw new Error('JSONの構文が壊れているため読み込めません。');
    }
    manifest = parsed.manifest;
    data = parsed.data;
  }

  if (!manifest || manifest.format !== FORMAT_TAG || !data) {
    throw new Error('NoteSheet の有効なバックアップ形式ではありません。');
  }
  if ((manifest.schemaVersion || 0) > SCHEMA_VERSION) {
    throw new Error(`新しいバージョン(v${manifest.schemaVersion})のバックアップのため、このアプリでは復元できません。`);
  }
  const arrays = ['folders', 'notebooks', 'pages', 'strokes', 'assetsMeta'];
  for (const k of arrays) {
    if (!Array.isArray(data[k])) {
      throw new Error(`バックアップデータ内の ${k} が不正です。`);
    }
  }

  return { manifest, data, assetBlobs };
}

/**
 * 検証済みバックアップの復元（strategy: 'merge' | 'replace'）
 */
export async function applyBackup(parsed, { strategy = 'merge', restoreSettings = false } = {}) {
  const storage = getStorage();
  const { data, assetBlobs } = parsed;

  if (strategy === 'replace') {
    await storage.wipeAllData();
  }

  if (data.folders.length > 0) await storage.putStoreRecords(STORES.FOLDERS, data.folders);
  if (data.notebooks.length > 0) await storage.putStoreRecords(STORES.NOTEBOOKS, data.notebooks);
  if (data.pages.length > 0) await storage.putStoreRecords(STORES.PAGES, data.pages);
  if (data.strokes.length > 0) await storage.putStoreRecords(STORES.STROKES, data.strokes);

  let missingAssets = 0;
  for (const meta of data.assetsMeta) {
    const blob = assetBlobs.get(meta.assetId);
    if (blob) {
      await storage.putStoreRecords(STORES.ASSETS, [{
        ...meta,
        status: 'ok',
        blob,
      }]);
    } else {
      const existing = await storage.assets.getAsset(meta.assetId);
      if (!existing || !existing.blob) {
        await storage.assets.registerMissingAssetRef(meta);
        missingAssets += 1;
      }
    }
  }

  if (restoreSettings && data.settings && typeof data.settings === 'object') {
    await storage.settings.patchSettings({
      ...data.settings,
      lastBackupAt: Date.now(),
      changesSinceBackup: 0,
    });
  }

  return {
    restoredCounts: {
      folders: data.folders.length,
      notebooks: data.notebooks.length,
      pages: data.pages.length,
      strokes: data.strokes.length,
    },
    missingAssets,
  };
}
