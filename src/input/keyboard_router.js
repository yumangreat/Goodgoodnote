/**
 * 外付けキーボード（65% Windows配列含む）向けルーター。
 * - Ctrl 基準（設定で Cmd 併用切替可）
 * - IME 変換中（isComposing / keyCode 229）は独自ショートカットを完全抑止
 */
export function attachKeyboardRouter(handlers) {
  function onKeyDown(e) {
    // 日本語IME変換確定 Enter や Backspace 誤発火を完全抑止
    if (e.isComposing || e.keyCode === 229) return;

    const target = e.target;
    const isEditingText =
      target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

    if (e.key === 'Escape') {
      if (handlers.onEscape?.()) {
        e.preventDefault();
      }
      return;
    }

    if (isEditingText) return;

    const pref = handlers.getModifierKey?.() || 'ctrl';
    const primaryMod = pref === 'cmd' ? (e.metaKey || e.ctrlKey) : (e.ctrlKey || e.metaKey);

    if (primaryMod) {
      const code = e.code;
      const lowerKey = (e.key || '').toLowerCase();

      if ((code === 'KeyZ' || lowerKey === 'z') && !e.shiftKey) {
        e.preventDefault();
        handlers.onUndo?.();
        return;
      }
      if ((code === 'KeyZ' || lowerKey === 'z') && e.shiftKey) {
        e.preventDefault();
        handlers.onRedo?.();
        return;
      }
      if (code === 'KeyY' || lowerKey === 'y') {
        e.preventDefault();
        handlers.onRedo?.();
        return;
      }
      if (code === 'Digit0' || e.key === '0') {
        e.preventDefault();
        handlers.onFitPage?.();
        return;
      }
      return;
    }

    // 修飾キーなしのページ移動・ツール切替（キャンバスフォーカス時）
    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      handlers.onNextPage?.();
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      handlers.onPrevPage?.();
    } else if (e.code === 'KeyE') {
      handlers.onSelectTool?.('eraser');
    } else if (e.code === 'KeyP') {
      handlers.onSelectTool?.('ballpoint');
    } else if (e.code === 'KeyH') {
      handlers.onSelectTool?.('highlighter');
    } else if (e.code === 'KeyV') {
      handlers.onSelectTool?.('pan');
    }
  }

  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
