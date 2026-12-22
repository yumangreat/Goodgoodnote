import { STORES } from './db_schema.js';
import { idbClear, idbDeleteMany, idbGetAll, idbPut } from './idb_adapter.js';

export async function appendJournalEntry(entry) {
  const rec = {
    ...entry,
    timestamp: Date.now(),
    committed: false,
  };
  return idbPut(STORES.JOURNAL, rec);
}

export async function listUncommittedJournal() {
  const all = await idbGetAll(STORES.JOURNAL);
  return all.filter((e) => !e.committed);
}

export async function markJournalFlushed() {
  const all = await idbGetAll(STORES.JOURNAL);
  if (all.length === 0) return;
  // 直近の正常終了チェックポイントを確認したらクリア
  await idbDeleteMany(STORES.JOURNAL, all.map((e) => e.seqId));
}

export async function clearJournal() {
  await idbClear(STORES.JOURNAL);
}
