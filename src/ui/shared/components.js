import { el, clearEl } from './dom.js';
import { icon } from './icons.js';

export function showToast(message, type = 'info', durationMs = 2600) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const cls = type === 'error' ? 'toast toast--error' : type === 'success' ? 'toast toast--success' : 'toast';
  const node = el('div', { className: cls, text: message });
  root.appendChild(node);
  setTimeout(() => {
    node.style.opacity = '0';
    node.style.transition = 'opacity 0.2s ease';
    setTimeout(() => node.remove(), 220);
  }, durationMs);
}

export function openModal({ title, body, actions = [], onClose = null }) {
  const root = document.getElementById('modal-root');
  if (!root) return () => {};
  clearEl(root);

  const close = () => {
    clearEl(root);
    if (onClose) onClose();
  };

  const backdrop = el(
    'div',
    {
      className: 'modal-backdrop',
      onClick: (e) => {
        if (e.target === backdrop) close();
      },
    },
    el(
      'div',
      { className: 'modal-card', role: 'dialog', 'aria-modal': 'true' },
      el(
        'div',
        { className: 'modal-head' },
        el('span', { text: title }),
        el('button', { className: 'icon-btn', title: '閉じる', onClick: close }, icon('x', 18))
      ),
      el('div', { className: 'modal-body' }, body),
      actions.length > 0
        ? el(
            'div',
            { className: 'modal-foot' },
            actions.map((act) =>
              el(
                'button',
                {
                  className: `btn ${act.variant ? `btn--${act.variant}` : ''}`,
                  type: 'button',
                  onClick: async () => {
                    const keepOpen = await act.onClick?.(close);
                    if (!keepOpen) close();
                  },
                },
                act.label
              )
            )
          )
        : null
    )
  );

  root.appendChild(backdrop);
  return close;
}

export function confirmDialog({ title, message, confirmLabel = '実行する', danger = false }) {
  return new Promise((resolve) => {
    let resolved = false;
    const done = (val) => {
      if (!resolved) {
        resolved = true;
        resolve(val);
      }
    };
    openModal({
      title,
      body: el('p', { style: { margin: '0' }, text: message }),
      onClose: () => done(false),
      actions: [
        { label: 'キャンセル', onClick: () => done(false) },
        { label: confirmLabel, variant: danger ? 'danger' : 'primary', onClick: () => done(true) },
      ],
    });
  });
}

export function renderStatusBanners({ state, onApplySwUpdate, onForceTakeover, onGoSettings, onDismissStandaloneHint }) {
  const stack = el('div', { className: 'status-banner-stack' });

  // Safari 通常タブ起動警告（ホーム画面PWAとの保存先分離事故防止）
  if (!state.env.isStandalone && !state.dismissedStandaloneBanner) {
    stack.appendChild(
      el(
        'div',
        { className: 'status-banner status-banner--warning' },
        el('div', {
          className: 'status-banner-msg',
          text: '通常ブラウザタブで開いています。iPadでは「共有 → ホーム画面に追加」から起動すると、保存領域が分離され約7日放置削除リスクを回避しやすくなります。',
        }),
        el(
          'div',
          { className: 'status-banner-actions' },
          el('button', { className: 'btn btn--sm', onClick: onDismissStandaloneHint }, '閉じる')
        )
      )
    );
  }

  // 別タブ同一ノート編集競合バナー
  if (state.tabReadOnlyConflict && state.route === 'editor') {
    stack.appendChild(
      el(
        'div',
        { className: 'status-banner status-banner--danger' },
        el('div', {
          className: 'status-banner-msg',
          text: 'このノートは別のタブ／ウィンドウで編集中です。上書き消失を防ぐため閲覧モードで保護しています。',
        }),
        el(
          'div',
          { className: 'status-banner-actions' },
          el('button', { className: 'btn btn--sm btn--danger', onClick: onForceTakeover }, 'こちらで編集する')
        )
      )
    );
  }

  // Service Worker 新版待機バナー
  if (state.swUpdateReady) {
    stack.appendChild(
      el(
        'div',
        { className: 'status-banner status-banner--info' },
        el('div', {
          className: 'status-banner-msg',
          text: 'アプリの新しいバージョンが準備できました。未保存データを安全に保存してから更新できます。',
        }),
        el(
          'div',
          { className: 'status-banner-actions' },
          el('button', { className: 'btn btn--sm btn--primary', onClick: onApplySwUpdate }, '保存して更新')
        )
      )
    );
  }

  // 再紐づけ待ちPDFがある場合
  if (state.missingAssetsCount > 0 && state.route !== 'settings') {
    stack.appendChild(
      el(
        'div',
        { className: 'status-banner status-banner--warning' },
        el('div', {
          className: 'status-banner-msg',
          text: `元PDFの再紐づけが未完了のファイルが ${state.missingAssetsCount} 件あります。`,
        }),
        el(
          'div',
          { className: 'status-banner-actions' },
          el('button', { className: 'btn btn--sm', onClick: onGoSettings }, '設定で紐づける')
        )
      )
    );
  }

  return stack;
}
