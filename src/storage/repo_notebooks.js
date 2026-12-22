import { DEFAULT_LAYERS, PAPER_SIZES, STORES, clonePlain, uid } from './db_schema.js';
import { idbDelete, idbDeleteMany, idbGet, idbGetAll, idbGetAllByIndex, idbPut } from './idb_adapter.js';

const COVER_COLORS = ['#1d3557', '#0f766e', '#1e40af', '#6d28d9', '#b45309', '#be123c', '#334155'];

export function normalizeTags(tags) {
  if (!tags) return [];
  const raw = Array.isArray(tags) ? tags : String(tags).split(/[,、\s]+/);
  const seen = new Set();
  const out = [];
  for (const t of raw) {
    const clean = String(t).trim().replace(/^#/, '');
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export async function listNotebooks({ includeDeleted = false } = {}) {
  const all = await idbGetAll(STORES.NOTEBOOKS);
  const filtered = includeDeleted ? all : all.filter((n) => !n.deletedAt);
  return filtered.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function getNotebook(notebookId) {
  return idbGet(STORES.NOTEBOOKS, notebookId);
}

export async function createNotebook({
  title,
  folderId = null,
  tags = [],
  template = 'grid',
  paperPreset = 'a4_portrait',
  coverColor = null,
  initialPages = null,
  sourcePdfAssetId = null,
  sourcePdfMeta = null,
}) {
  const now = Date.now();
  const notebookId = uid('nb');
  const paper = PAPER_SIZES[paperPreset] || PAPER_SIZES.a4_portrait;

  const pagesToCreate = initialPages && initialPages.length > 0
    ? initialPages.map((p, idx) => ({
        pageId: uid('pg'),
        notebookId,
        width: p.width || paper.width,
        height: p.height || paper.height,
        template: p.template || template,
        paperColor: p.paperColor || '#ffffff',
        pdfAssetId: p.pdfAssetId || null,
        pdfPageIndex: p.pdfPageIndex ?? null,
        cropOffset: p.cropOffset || { x: 0, y: 0 },
        rotation: p.rotation || 0,
        images: p.images || [],
        blocks: p.blocks || [],
        layerOverrides: {},
        dirtyThumbnail: true,
        dirtyRev: 1,
        createdAt: now + idx,
        updatedAt: now + idx,
      }))
    : [{
        pageId: uid('pg'),
        notebookId,
        width: paper.width,
        height: paper.height,
        template,
        paperColor: '#ffffff',
        pdfAssetId: null,
        pdfPageIndex: null,
        cropOffset: { x: 0, y: 0 },
        rotation: 0,
        images: [],
        blocks: [],
        layerOverrides: {},
        dirtyThumbnail: true,
        dirtyRev: 1,
        createdAt: now,
        updatedAt: now,
      }];

  const notebook = {
    notebookId,
    title: (title || '').trim() || '無題のノート',
    folderId: folderId || null,
    tags: normalizeTags(tags),
    coverColor: coverColor || COVER_COLORS[Math.floor(Math.random() * COVER_COLORS.length)],
    defaultTemplate: template,
    defaultPaperPreset: paperPreset,
    pageOrder: pagesToCreate.map((p) => p.pageId),
    layerGroups: clonePlain(DEFAULT_LAYERS),
    savedViews: [],
    sourcePdfAssetId: sourcePdfAssetId || null,
    sourcePdfMeta: sourcePdfMeta || null,
    coverThumbAssetId: null,
    currentRev: 1,
    lastExportedRev: 0,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  for (const p of pagesToCreate) {
    await idbPut(STORES.PAGES, p);
  }
  await idbPut(STORES.NOTEBOOKS, notebook);
  return { notebook, pages: pagesToCreate };
}

export async function updateNotebook(notebookId, patch) {
  const cur = await idbGet(STORES.NOTEBOOKS, notebookId);
  if (!cur) throw new Error('ノートが見つかりません。');
  const next = {
    ...cur,
    ...patch,
    title: patch.title !== undefined ? (String(patch.title).trim() || cur.title) : cur.title,
    tags: patch.tags !== undefined ? normalizeTags(patch.tags) : cur.tags,
    currentRev: (cur.currentRev || 1) + 1,
    updatedAt: Date.now(),
  };
  await idbPut(STORES.NOTEBOOKS, next);
  return next;
}

export async function softDeleteNotebook(notebookId) {
  return updateNotebook(notebookId, { deletedAt: Date.now() });
}

export async function restoreNotebook(notebookId) {
  return updateNotebook(notebookId, { deletedAt: null });
}

export async function hardDeleteNotebook(notebookId) {
  const pages = await idbGetAllByIndex(STORES.PAGES, 'notebookId', notebookId);
  const pageIds = pages.map((p) => p.pageId);
  for (const pid of pageIds) {
    const strokes = await idbGetAllByIndex(STORES.STROKES, 'pageId', pid);
    if (strokes.length > 0) {
      await idbDeleteMany(STORES.STROKES, strokes.map((s) => s.strokeId));
    }
  }
  if (pageIds.length > 0) {
    await idbDeleteMany(STORES.PAGES, pageIds);
  }
  await idbDelete(STORES.NOTEBOOKS, notebookId);
}

export async function unassignFolderFromNotebooks(folderId, targetFolderId = null) {
  const all = await idbGetAllByIndex(STORES.NOTEBOOKS, 'folderId', folderId);
  const now = Date.now();
  for (const nb of all) {
    await idbPut(STORES.NOTEBOOKS, { ...nb, folderId: targetFolderId, updatedAt: now });
  }
}

export async function duplicateNotebook(notebookId) {
  const src = await idbGet(STORES.NOTEBOOKS, notebookId);
  if (!src) throw new Error('複製元ノートが見つかりません。');
  const pages = await idbGetAllByIndex(STORES.PAGES, 'notebookId', notebookId);
  const pageById = new Map(pages.map((p) => [p.pageId, p]));
  const now = Date.now();
  const newNbId = uid('nb');
  const newPageOrder = [];

  for (const oldPageId of src.pageOrder) {
    const p = pageById.get(oldPageId);
    if (!p) continue;
    const newPageId = uid('pg');
    newPageOrder.push(newPageId);
    await idbPut(STORES.PAGES, {
      ...clonePlain(p),
      pageId: newPageId,
      notebookId: newNbId,
      createdAt: now,
      updatedAt: now,
    });
    const strokes = await idbGetAllByIndex(STORES.STROKES, 'pageId', oldPageId);
    for (const s of strokes) {
      await idbPut(STORES.STROKES, {
        ...clonePlain(s),
        strokeId: uid('st'),
        pageId: newPageId,
        createdAt: now,
      });
    }
  }

  const copy = {
    ...clonePlain(src),
    notebookId: newNbId,
    title: `${src.title} のコピー`,
    pageOrder: newPageOrder,
    deletedAt: null,
    currentRev: 1,
    lastExportedRev: 0,
    createdAt: now,
    updatedAt: now,
  };
  await idbPut(STORES.NOTEBOOKS, copy);
  return copy;
}
