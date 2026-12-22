import { STORES, uid } from './db_schema.js';
import { idbDelete, idbGet, idbGetAll, idbPut, idbPutMany } from './idb_adapter.js';

const FOLDER_COLORS = ['#2563eb', '#0891b2', '#059669', '#d97706', '#dc2626', '#7c3aed', '#475569'];

/**
 * 循環移動防止判定（純粋関数・テスト対象）
 */
export function wouldCreateFolderCycle(folders, folderId, targetParentId) {
  if (!targetParentId) return false;
  if (folderId === targetParentId) return true;
  const byId = new Map(folders.map((f) => [f.folderId, f]));
  let cursor = targetParentId;
  const visited = new Set();
  while (cursor) {
    if (cursor === folderId) return true;
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    const parent = byId.get(cursor);
    cursor = parent ? parent.parentId : null;
  }
  return false;
}

export function buildFolderPath(folders, folderId) {
  if (!folderId) return [];
  const byId = new Map(folders.map((f) => [f.folderId, f]));
  const path = [];
  let cursor = folderId;
  const guard = new Set();
  while (cursor && !guard.has(cursor)) {
    guard.add(cursor);
    const f = byId.get(cursor);
    if (!f) break;
    path.unshift(f);
    cursor = f.parentId;
  }
  return path;
}

export function getDescendantFolderIds(folders, folderId) {
  const result = new Set([folderId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of folders) {
      if (f.parentId && result.has(f.parentId) && !result.has(f.folderId)) {
        result.add(f.folderId);
        changed = true;
      }
    }
  }
  return result;
}

export async function listFolders() {
  const list = await idbGetAll(STORES.FOLDERS);
  return list.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || (a.name || '').localeCompare(b.name || '', 'ja'));
}

export async function createFolder({ name, parentId = null, color = null }) {
  const cleanName = (name || '').trim();
  if (!cleanName) throw new Error('フォルダ名を入力してください。');
  const existing = await listFolders();
  const now = Date.now();
  const folder = {
    folderId: uid('fld'),
    name: cleanName,
    parentId: parentId || null,
    color: color || FOLDER_COLORS[existing.length % FOLDER_COLORS.length],
    sortOrder: existing.length,
    createdAt: now,
    updatedAt: now,
  };
  await idbPut(STORES.FOLDERS, folder);
  return folder;
}

export async function updateFolder(folderId, patch) {
  const cur = await idbGet(STORES.FOLDERS, folderId);
  if (!cur) throw new Error('フォルダが見つかりません。');
  const all = await listFolders();
  if ('parentId' in patch && wouldCreateFolderCycle(all, folderId, patch.parentId)) {
    throw new Error('自分自身または配下フォルダの中へは移動できません。');
  }
  const next = {
    ...cur,
    ...patch,
    name: patch.name !== undefined ? String(patch.name).trim() || cur.name : cur.name,
    updatedAt: Date.now(),
  };
  await idbPut(STORES.FOLDERS, next);
  return next;
}

export async function deleteFolderSafe(folderId) {
  const cur = await idbGet(STORES.FOLDERS, folderId);
  if (!cur) return;
  const all = await listFolders();
  // 子フォルダは1階層上（削除対象フォルダの親）へ安全に移動
  const children = all.filter((f) => f.parentId === folderId);
  const now = Date.now();
  if (children.length > 0) {
    await idbPutMany(
      STORES.FOLDERS,
      children.map((c) => ({ ...c, parentId: cur.parentId || null, updatedAt: now }))
    );
  }
  await idbDelete(STORES.FOLDERS, folderId);
  return { reparentedTo: cur.parentId || null };
}
