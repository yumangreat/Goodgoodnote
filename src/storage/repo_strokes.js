import { STORES } from './db_schema.js';
import { idbDelete, idbDeleteMany, idbGetAllByIndex, idbPut, idbPutMany } from './idb_adapter.js';

export async function listStrokesForPage(pageId) {
  const list = await idbGetAllByIndex(STORES.STROKES, 'pageId', pageId);
  return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

export async function listStrokesForPageLayer(pageId, layerId) {
  const list = await idbGetAllByIndex(STORES.STROKES, 'pageLayer', [pageId, layerId]);
  return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

export async function saveStroke(stroke) {
  return idbPut(STORES.STROKES, stroke);
}

export async function saveStrokesBatch(strokes) {
  return idbPutMany(STORES.STROKES, strokes);
}

export async function deleteStroke(strokeId) {
  return idbDelete(STORES.STROKES, strokeId);
}

export async function deleteStrokesBatch(strokeIds) {
  return idbDeleteMany(STORES.STROKES, strokeIds);
}
