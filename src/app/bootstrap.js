import { getStorage } from '../storage/storage_adapter.js';
import { applyThemeToDom, getState, setState } from '../state/app_store.js';
import { getPdfEngineStatus, probePdfEngine } from '../engine/pdf_adapter.js';
import { openModal } from '../ui/shared/components.js';
import { el } from '../ui/shared/dom.js';
import { installLifecycleHooks } from './lifecycle.js';
import { registerSafeServiceWorker } from './sw_updater.js';
import { startAppRouter } from './router.js';

function detectStandaloneMode() {
  const mq = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
  return Boolean(mq || window.navigator.standalone === true);
}

async function probeStorageEnvironment() {
  const isStandalone = detectStandaloneMode();
  let persisted = false;
  let storageUsage = 0;
  let storageQuota = 0;

  try {
    if (navigator.storage && typeof navigator.storage.persisted === 'function') {
      persisted = await navigator.storage.persisted();
      if (!persisted && typeof navigator.storage.persist === 'function') {
        persisted = await navigator.storage.persist();
      }
    }
  } catch (_) {}

  try {
    if (navigator.storage && typeof navigator.storage.estimate === 'function') {
      const est = await navigator.storage.estimate();
      storageUsage = est.usage || 0;
      storageQuota = est.quota || 0;
    }
  } catch (_) {}

  setState({
    env: {
      isStandalone,
      persisted,
      storageUsage,
      storageQuota,
      pdfEngine: getPdfEngineStatus(),
    },
  });
}

async function boot() {
  const appRoot = document.getElementById('app');
  const statusEl = document.getElementById('boot-status');
  if (!appRoot) return;

  try {
    if (statusEl) statusEl.textContent = 'ローカルデータベースを初期化中…';
    const storage = getStorage();
    await storage.init();

    const [settings, missingAssets, uncommitted] = await Promise.all([
      storage.settings.loadSettings(),
      storage.assets.listMissingAssets(),
      storage.journal.listUncommittedJournal(),
    ]);

    applyThemeToDom(settings.themeMode);
    setState({
      settings,
      missingAssetsCount: missingAssets.length,
    });

    // OSテーマ変化追従
    window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
      if (getState().settings.themeMode === 'system') applyThemeToDom('system');
    });

    await probePdfEngine();
    await probeStorageEnvironment();
    installLifecycleHooks();
    registerSafeServiceWorker();

    startAppRouter(appRoot, { onRefreshEnv: probeStorageEnvironment });

    // 前回強制終了・保存途中だった変更ジャーナルの検知通知
    if (uncommitted.length > 0) {
      openModal({
        title: '前回の終了ログを確認しました',
        body: el('p', {
          style: { margin: '0' },
          text: `前回のセッションで完了確認前の書き込みログが ${uncommitted.length} 件残っていました。IndexedDB内の確定済みデータは安全に保持されています。確認してログを整理します。`,
        }),
        actions: [
          {
            label: 'ログを整理して続行',
            variant: 'primary',
            onClick: async () => {
              await storage.journal.markJournalFlushed();
            },
          },
        ],
      });
    }
  } catch (err) {
    console.error('Boot failed:', err);
    if (statusEl) {
      statusEl.textContent = `起動エラー: ${err.message || err}`;
    }
  }
}

boot();
