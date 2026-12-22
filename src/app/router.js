import { getState, setState, subscribe } from '../state/app_store.js';
import { clearEl } from '../ui/shared/dom.js';
import { renderStatusBanners } from '../ui/shared/components.js';
import { mountLibraryView } from '../ui/library/library_view.js';
import { mountEditorView } from '../ui/editor/editor_view.js';
import { mountSettingsView } from '../ui/settings/settings_view.js';
import { applyPendingSwUpdate } from './sw_updater.js';

export function startAppRouter(appRoot, { onRefreshEnv }) {
  let currentView = null;
  let forceTakeoverFn = null;
  let prevRoute = null;
  let lastBannerKey = '';

  const bannerHost = document.createElement('div');
  const viewHost = document.createElement('div');
  viewHost.style.flex = '1';
  viewHost.style.display = 'flex';
  viewHost.style.flexDirection = 'column';
  viewHost.style.minHeight = '0';
  viewHost.style.overflow = 'hidden';

  clearEl(appRoot);
  appRoot.appendChild(bannerHost);
  appRoot.appendChild(viewHost);

  function renderBanners(state) {
    const key = [
      state.env.isStandalone,
      state.dismissedStandaloneBanner,
      state.tabReadOnlyConflict,
      state.swUpdateReady,
      state.missingAssetsCount,
      state.route,
    ].join('|');
    if (key === lastBannerKey) return;
    lastBannerKey = key;

    clearEl(bannerHost);
    const node = renderStatusBanners({
      state,
      onApplySwUpdate: applyPendingSwUpdate,
      onForceTakeover: () => forceTakeoverFn?.(),
      onGoSettings: () => setState({ route: 'settings' }),
      onDismissStandaloneHint: () => setState({ dismissedStandaloneBanner: true }),
    });
    if (node.childNodes.length > 0) {
      bannerHost.appendChild(node);
    }
  }

  function mountRoute(state) {
    const routeKey = `${state.route}:${state.activeNotebookId || ''}`;
    if (routeKey === prevRoute) return;
    prevRoute = routeKey;

    currentView?.destroy?.();
    currentView = null;
    forceTakeoverFn = null;
    clearEl(viewHost);

    if (state.route === 'editor' && state.activeNotebookId) {
      currentView = mountEditorView(viewHost, {
        notebookId: state.activeNotebookId,
        onBack: () => setState({ route: 'library', activeNotebookId: null }),
        onOpenSettings: () => setState({ route: 'settings' }),
        onRegisterForceTakeover: (fn) => {
          forceTakeoverFn = fn;
        },
      });
    } else if (state.route === 'settings') {
      currentView = mountSettingsView(viewHost, {
        onBack: () => {
          if (state.activeNotebookId) setState({ route: 'editor' });
          else setState({ route: 'library' });
        },
        onRefreshEnv,
      });
    } else {
      currentView = mountLibraryView(viewHost, {
        onOpenNotebook: (notebookId) => setState({ route: 'editor', activeNotebookId: notebookId }),
        onOpenSettings: () => setState({ route: 'settings' }),
      });
    }
  }

  subscribe((state) => {
    renderBanners(state);
    mountRoute(state);
  });

  const initial = getState();
  renderBanners(initial);
  mountRoute(initial);
}
