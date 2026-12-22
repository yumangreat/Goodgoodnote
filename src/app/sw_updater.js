import { setState } from '../state/app_store.js';
import { flushAllPending } from '../state/dirty_tracker.js';

let waitingWorker = null;

export async function registerSafeServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    return;
  }

  try {
    const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });

    const markReady = (worker) => {
      if (!worker) return;
      waitingWorker = worker;
      setState({ swUpdateReady: true });
    };

    if (reg.waiting) markReady(reg.waiting);

    reg.addEventListener('updatefound', () => {
      const installing = reg.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          markReady(installing);
        }
      });
    });

    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });
  } catch (_) {
    // 開発中の自己署名環境等で失敗してもアプリ起動自体は止めない
  }
}

export async function applyPendingSwUpdate() {
  await flushAllPending();
  if (waitingWorker) {
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  } else {
    window.location.reload();
  }
}
