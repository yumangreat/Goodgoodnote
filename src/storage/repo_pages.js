import { PAPER_SIZES, STORES, clonePlain, uid } from './db_schema.js';
import { idbDelete, idbDeleteMany, idbGet, idbGetAllByIndex, idbPut } from './idb_adapter.js';
import { getNotebook, updateNotebook } from './repo_notebooks.js';

export async function getPage(pageId) {
  return idbGet(STORES.PAGES, pageId);
}

export async function listPagesForNotebook(notebook) {
  if (!notebook) return [];
  const all = await idbGetAllByIndex(STORES.PAGES, 'notebookId', notebook.notebookId);
  const byId = new Map(all.map((p) => [p.pageId, p]));
  const ordered = [];
  for (const id of notebook.pageOrder || []) {
    if (byId.has(id)) {
      ordered.push(byId.get(id));
      byId.delete(id);
    }
  }
  // 万一 pageOrder から漏れた孤立ページがあれば救済表示
  for (const orphan of byId.values()) {
    ordered.push(orphan);
  }
  return ordered;
}

export async function addPage(notebookId, { template = null, paperPreset = null, afterPageId = null, paperColor = '#ffffff' } = {}) {
  const nb = await getNotebook(notebookId);
  if (!nb) throw new Error('ノートが見つかりません。');
  const paper = PAPER_SIZES[paperPreset || nb.defaultPaperPreset] || PAPER_SIZES.a4_portrait;
  const now = Date.now();
  const page = {
    pageId: uid('pg'),
    notebookId,
    width: paper.width,
    height: paper.height,
    template: template || nb.defaultTemplate || 'grid',
    paperColor,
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
  };
  await idbPut(STORES.PAGES, page);
  const order = [...(nb.pageOrder || [])];
  if (afterPageId) {
    const idx = order.indexOf(afterPageId);
    if (idx >= 0) order.splice(idx + 1, 0, page.pageId);
    else order.push(page.pageId);
  } else {
    order.push(page.pageId);
  }
  const updatedNb = await updateNotebook(notebookId, { pageOrder: order });
  return { page, notebook: updatedNb };
}

export async function updatePage(pageId, patch) {
  const cur = await idbGet(STORES.PAGES, pageId);
  if (!cur) throw new Error('ページが見つかりません。');
  const next = {
    ...cur,
    ...patch,
    dirtyRev: (cur.dirtyRev || 1) + 1,
    updatedAt: Date.now(),
  };
  await idbPut(STORES.PAGES, next);
  return next;
}

export async function duplicatePage(notebookId, pageId) {
  const nb = await getNotebook(notebookId);
  const src = await getPage(pageId);
  if (!nb || !src) throw new Error('複製対象が見つかりません。');
  const now = Date.now();
  const copy = {
    ...clonePlain(src),
    pageId: uid('pg'),
    dirtyThumbnail: true,
    dirtyRev: 1,
    createdAt: now,
    updatedAt: now,
  };
  await idbPut(STORES.PAGES, copy);

  const strokes = await idbGetAllByIndex(STORES.STROKES, 'pageId', pageId);
  for (const s of strokes) {
    await idbPut(STORES.STROKES, {
      ...clonePlain(s),
      strokeId: uid('st'),
      pageId: copy.pageId,
      createdAt: now,
    });
  }

  const order = [...nb.pageOrder];
  const idx = order.indexOf(pageId);
  if (idx >= 0) order.splice(idx + 1, 0, copy.pageId);
  else order.push(copy.pageId);
  const updatedNb = await updateNotebook(notebookId, { pageOrder: order });
  return { page: copy, notebook: updatedNb };
}

export async function deletePage(notebookId, pageId) {
  const nb = await getNotebook(notebookId);
  if (!nb) throw new Error('ノートが見つかりません。');
  if ((nb.pageOrder || []).length <= 1) {
    throw new Error('最後の1ページは削除できません。');
  }
  const strokes = await idbGetAllByIndex(STORES.STROKES, 'pageId', pageId);
  if (strokes.length > 0) {
    await idbDeleteMany(STORES.STROKES, strokes.map((s) => s.strokeId));
  }
  await idbDelete(STORES.PAGES, pageId);
  const order = nb.pageOrder.filter((id) => id !== pageId);
  return updateNotebook(notebookId, { pageOrder: order });
}

export async function movePage(notebookId, pageId, direction) {
  const nb = await getNotebook(notebookId);
  if (!nb) throw new Error('ノートが見つかりません。');
  const order = [...nb.pageOrder];
  const idx = order.indexOf(pageId);
  const nextIdx = idx + direction;
  if (idx < 0 || nextIdx < 0 || nextIdx >= order.length) return nb;
  const [item] = order.splice(idx, 1);
  order.splice(nextIdx, 0, item);
  return updateNotebook(notebookId, { pageOrder: order });
}
