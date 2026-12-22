import { STORES, computeHashHex, uid } from './db_schema.js';
import { idbDelete, idbGet, idbGetAll, idbGetAllByIndex, idbPut } from './idb_adapter.js';

export async function storeAssetBlob({ blob, kind = 'pdf', originalName = 'file', pageCount = null }) {
  const buffer = await blob.arrayBuffer();
  const contentHash = await computeHashHex(buffer);

  // 同一ハッシュの既存Blobがあれば重複保存を避けて再利用
  const existing = await idbGetAllByIndex(STORES.ASSETS, 'contentHash', contentHash);
  const found = existing.find((a) => a.blob && a.kind === kind);
  if (found) {
    return { asset: found, deduplicated: true };
  }

  const asset = {
    assetId: uid('ast'),
    kind,
    originalName,
    mime: blob.type || (kind === 'pdf' ? 'application/pdf' : 'application/octet-stream'),
    byteSize: blob.size,
    contentHash,
    pageCount,
    status: 'ok',
    blob,
    createdAt: Date.now(),
  };
  await idbPut(STORES.ASSETS, asset);
  return { asset, deduplicated: false };
}

export async function getAsset(assetId) {
  return idbGet(STORES.ASSETS, assetId);
}

export async function listAssets({ includeBlob = false } = {}) {
  const all = await idbGetAll(STORES.ASSETS);
  if (includeBlob) return all;
  return all.map(({ blob, ...meta }) => ({ ...meta, hasBlob: Boolean(blob) }));
}

export async function listMissingAssets() {
  const all = await idbGetAll(STORES.ASSETS);
  return all
    .filter((a) => a.status === 'missing' || !a.blob)
    .map(({ blob, ...meta }) => meta);
}

export async function registerMissingAssetRef(meta) {
  const existing = await idbGet(STORES.ASSETS, meta.assetId);
  if (existing && existing.blob) return existing;
  const rec = {
    assetId: meta.assetId,
    kind: meta.kind || 'pdf',
    originalName: meta.originalName || 'PDFファイル',
    mime: meta.mime || 'application/pdf',
    byteSize: meta.byteSize || 0,
    contentHash: meta.contentHash || '',
    pageCount: meta.pageCount || null,
    status: 'missing',
    blob: null,
    createdAt: meta.createdAt || Date.now(),
  };
  await idbPut(STORES.ASSETS, rec);
  return rec;
}

export async function relinkAssetBlob(assetId, blob, { force = false } = {}) {
  const cur = await idbGet(STORES.ASSETS, assetId);
  if (!cur) throw new Error('再紐づけ対象のアセットが見つかりません。');
  const buffer = await blob.arrayBuffer();
  const hash = await computeHashHex(buffer);
  const hashMatched = Boolean(cur.contentHash) && hash === cur.contentHash;
  if (!hashMatched && !force) {
    return { ok: false, reason: 'hash_mismatch', expectedHash: cur.contentHash, actualHash: hash };
  }
  const updated = {
    ...cur,
    mime: blob.type || cur.mime,
    byteSize: blob.size,
    contentHash: hash,
    status: 'ok',
    blob,
    relinkedAt: Date.now(),
  };
  await idbPut(STORES.ASSETS, updated);
  return { ok: true, hashMatched, asset: updated };
}

export async function deleteAsset(assetId) {
  return idbDelete(STORES.ASSETS, assetId);
}
