/* NoteSheet Service Worker (アプリ殻キャッシュ専用 / IndexedDBとは完全分離) */
const CACHE_NAME = 'notesheet-shell-v1.0.0-p1';
const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './styles/main.css',
  './assets/icons/icon.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/apple-touch-icon.png',
  './src/app/bootstrap.js',
  './src/app/lifecycle.js',
  './src/app/router.js',
  './src/app/sw_updater.js',
  './src/state/app_store.js',
  './src/state/dirty_tracker.js',
  './src/storage/db_schema.js',
  './src/storage/idb_adapter.js',
  './src/storage/storage_adapter.js',
  './src/storage/repo_folders.js',
  './src/storage/repo_notebooks.js',
  './src/storage/repo_pages.js',
  './src/storage/repo_strokes.js',
  './src/storage/repo_assets.js',
  './src/storage/repo_journal.js',
  './src/storage/repo_settings.js',
  './src/storage/tab_lock.js',
  './src/storage/mini_zip.js',
  './src/storage/backup_io.js',
  './src/engine/coords.js',
  './src/engine/tile_budget.js',
  './src/engine/canvas_pool.js',
  './src/engine/ink_pipeline.js',
  './src/engine/history_stack.js',
  './src/engine/pdf_adapter.js',
  './src/input/pointer_router.js',
  './src/input/keyboard_router.js',
  './src/ui/shared/dom.js',
  './src/ui/shared/icons.js',
  './src/ui/shared/components.js',
  './src/ui/library/library_view.js',
  './src/ui/editor/editor_view.js',
  './src/ui/settings/settings_view.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      // 個別失敗でもインストールが止まらないように安全に取り込む
      await Promise.allSettled(
        APP_SHELL_ASSETS.map((url) => cache.add(new Request(url, { cache: 'reload' })))
      );
    })
  );
  // 自動skipWaitingはしない（編集中データ保存フラッシュ後にユーザー確認で切り替える）
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith('notesheet-shell-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.ok && (url.pathname.endsWith('.js') || url.pathname.endsWith('.css') || url.pathname.endsWith('.png') || url.pathname.endsWith('.svg') || url.pathname.endsWith('.json') || url.pathname.endsWith('.wasm') || url.pathname.endsWith('.mjs'))) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      }).catch(() => {
        if (req.mode === 'navigate') {
          return caches.match('./index.html');
        }
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      });
    })
  );
});
