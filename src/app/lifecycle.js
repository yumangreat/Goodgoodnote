import { flushAllPending } from '../state/dirty_tracker.js';

export function installLifecycleHooks() {
  const onFlush = () => {
    flushAllPending();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      onFlush();
    }
  });
  window.addEventListener('pagehide', onFlush);
  window.addEventListener('beforeunload', onFlush);
}
