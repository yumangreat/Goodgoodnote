import { getStorage } from '../storage/storage_adapter.js';
import { getState, setState } from './app_store.js';

let pendingFlushFns = new Set();
let pendingSaveCount = 0;

export function registerFlushHandler(fn) {
  pendingFlushFns.add(fn);
  return () => pendingFlushFns.delete(fn);
}

export async function flushAllPending() {
  const fns = [...pendingFlushFns];
  await Promise.allSettled(fns.map((fn) => fn()));
  try {
    await getStorage().journal.markJournalFlushed();
  } catch (_) {}
}

export async function recordDataMutation(count = 1) {
  pendingSaveCount += count;
  const st = getState();
  const nextChanges = (st.settings.changesSinceBackup || 0) + count;
  setState({
    settings: { ...st.settings, changesSinceBackup: nextChanges },
  });
  try {
    await getStorage().settings.setSetting('changesSinceBackup', nextChanges);
  } catch (_) {}
}

export function shouldRecommendBackup(settings) {
  const changes = settings?.changesSinceBackup || 0;
  const thresholdChanges = settings?.backupWarnChanges || 20;
  if (changes >= thresholdChanges) return { recommend: true, reason: `未バックアップ変更 ${changes} 件` };

  const last = settings?.lastBackupAt;
  const thresholdDays = settings?.backupWarnDays || 7;
  if (last) {
    const days = (Date.now() - last) / (1000 * 60 * 60 * 24);
    if (days >= thresholdDays && changes > 0) {
      return { recommend: true, reason: `前回から約 ${Math.floor(days)} 日経過` };
    }
  } else if (changes >= 5) {
    return { recommend: true, reason: 'まだバックアップ未作成' };
  }
  return { recommend: false, reason: '' };
}

export function getSessionSaveCount() {
  return pendingSaveCount;
}
