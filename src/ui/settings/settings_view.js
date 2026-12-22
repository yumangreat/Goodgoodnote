import { getStorage } from '../../storage/storage_adapter.js';
import { applyBackup, exportBackup, inspectBackupFile } from '../../storage/backup_io.js';
import { applyThemeToDom, getState, setState } from '../../state/app_store.js';
import { probePdfEngine } from '../../engine/pdf_adapter.js';
import { el, clearEl, formatBytes, formatDateTime } from '../shared/dom.js';
import { icon } from '../shared/icons.js';
import { confirmDialog, openModal, showToast } from '../shared/components.js';

export function mountSettingsView(container, { onBack, onRefreshEnv }) {
  const storage = getStorage();
  const shell = el('div', { className: 'settings-shell' });
  const scroll = el('div', { className: 'settings-scroll' });
  const inner = el('div', { className: 'settings-container' });
  scroll.appendChild(inner);

  let missingAssets = [];
  let relinkTargetAssetId = null;

  const restoreInput = el('input', {
    type: 'file',
    className: 'hidden-input',
    accept: '.json,.zip,application/json,application/zip',
    onChange: async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      await handleRestoreFile(file);
    },
  });

  const relinkInput = el('input', {
    type: 'file',
    className: 'hidden-input',
    accept: 'application/pdf,.pdf',
    onChange: async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file || !relinkTargetAssetId) return;
      await handleRelinkFile(relinkTargetAssetId, file);
    },
  });

  shell.appendChild(
    el(
      'header',
      { className: 'topbar' },
      el(
        'div',
        { className: 'topbar-group' },
        el('button', { className: 'icon-btn', title: '戻る', onClick: onBack }, icon('back', 20)),
        el('span', { className: 'topbar-title', text: '設定・保存診断・バックアップ' })
      )
    )
  );
  shell.appendChild(restoreInput);
  shell.appendChild(relinkInput);
  shell.appendChild(scroll);
  container.appendChild(shell);

  async function refreshAll() {
    await probePdfEngine();
    await onRefreshEnv?.();
    missingAssets = await storage.assets.listMissingAssets();
    setState({ missingAssetsCount: missingAssets.length });
    render();
  }

  async function handleExport(mode) {
    try {
      const res = await exportBackup(mode);
      const updated = await storage.settings.loadSettings();
      setState({ settings: updated });
      render();
      showToast(`出力完了: ${res.filename} (${formatBytes(res.byteSize)})`, 'success', 3600);
    } catch (err) {
      showToast(err.message || 'バックアップ出力に失敗しました。', 'error', 4000);
    }
  }

  async function handleRestoreFile(file) {
    try {
      const parsed = await inspectBackupFile(file);
      const m = parsed.manifest;
      const body = el(
        'div',
        null,
        el('p', {
          style: { marginTop: 0 },
          text: `種別: ${m.mode} / 作成日時: ${formatDateTime(m.exportedAt)}`,
        }),
        el('p', {
          text: `フォルダ ${m.counts.folders}・ノート ${m.counts.notebooks}・ページ ${m.counts.pages}・ストローク ${m.counts.strokes}・アセット参照 ${m.counts.assets}`,
        }),
        el('p', {
          style: { fontSize: '12.5px', color: 'var(--text-soft)' },
          text: '「統合」は既存データを残したまま読み込みます。「全置換」は既存データを削除して入れ替えます（事前にバックアップを取ることを強く推奨）。',
        })
      );

      openModal({
        title: 'バックアップの検証OK — 復元方法を選択',
        body,
        actions: [
          { label: 'キャンセル' },
          {
            label: '既存と統合（推奨）',
            variant: 'primary',
            onClick: async () => {
              const res = await applyBackup(parsed, { strategy: 'merge', restoreSettings: m.mode !== 'diff' });
              await refreshAll();
              showToast(`復元完了（ノート ${res.restoredCounts.notebooks} / 要再紐づけPDF ${res.missingAssets} 件）`, 'success', 4000);
            },
          },
          {
            label: '全置換',
            variant: 'danger',
            onClick: async () => {
              const res = await applyBackup(parsed, { strategy: 'replace', restoreSettings: true });
              await refreshAll();
              showToast(`全置換完了（ノート ${res.restoredCounts.notebooks} / 要再紐づけPDF ${res.missingAssets} 件）`, 'success', 4000);
            },
          },
        ],
      });
    } catch (err) {
      showToast(err.message || 'バックアップの検証に失敗しました。', 'error', 4200);
    }
  }

  async function handleRelinkFile(assetId, file) {
    try {
      const res = await storage.assets.relinkAssetBlob(assetId, file, { force: false });
      if (!res.ok && res.reason === 'hash_mismatch') {
        const force = await confirmDialog({
          title: 'ファイル内容が一致しません',
          message: '元のPDFとハッシュ値が異なります（別版・改変PDFなど）。それでもこのファイルで再紐づけしますか？',
          confirmLabel: '強制的に紐づける',
          danger: true,
        });
        if (!force) return;
        await storage.assets.relinkAssetBlob(assetId, file, { force: true });
      }
      await refreshAll();
      showToast('元PDFを再紐づけしました', 'success');
    } catch (err) {
      showToast(err.message || '再紐づけに失敗しました。', 'error');
    }
  }

  async function updateSetting(key, val) {
    const updated = await storage.settings.patchSettings({ [key]: val });
    setState({ settings: updated });
    if (key === 'themeMode') applyThemeToDom(val);
    render();
  }

  function render() {
    clearEl(inner);
    const st = getState();
    const env = st.env;
    const settings = st.settings;

    // 1. 保存診断カード（Safari対策の可視化）
    const diagCard = el(
      'section',
      { className: 'settings-card' },
      el(
        'h2',
        { className: 'settings-card-title' },
        el('span', { text: '保存診断（iPad / Safari保護ステータス）' }),
        el('button', { className: 'btn btn--sm', onClick: refreshAll }, '再診断')
      ),
      el(
        'div',
        { className: 'diag-grid' },
        el(
          'div',
          { className: 'diag-item' },
          el('span', { className: 'diag-label', text: '起動モード' }),
          el('span', {
            className: 'diag-value',
            style: { color: env.isStandalone ? 'var(--success)' : 'var(--warning)' },
            text: env.isStandalone ? 'ホーム画面アプリ (PWA)' : '通常ブラウザタブ（注意）',
          })
        ),
        el(
          'div',
          { className: 'diag-item' },
          el('span', { className: 'diag-label', text: 'ストレージ永続化 (persist)' }),
          el('span', {
            className: 'diag-value',
            style: { color: env.persisted ? 'var(--success)' : 'var(--warning)' },
            text: env.persisted ? '許可済み（保護対象）' : '未許可／未対応',
          })
        ),
        el(
          'div',
          { className: 'diag-item' },
          el('span', { className: 'diag-label', text: '使用容量 / 割当目安' }),
          el('span', {
            className: 'diag-value',
            text: env.storageQuota > 0
              ? `${formatBytes(env.storageUsage)} / ${formatBytes(env.storageQuota)}`
              : `${formatBytes(env.storageUsage)}（上限未取得）`,
          })
        ),
        el(
          'div',
          { className: 'diag-item' },
          el('span', { className: 'diag-label', text: '最終バックアップ' }),
          el('span', {
            className: 'diag-value',
            text: settings.lastBackupAt
              ? `${formatDateTime(settings.lastBackupAt)} (${settings.lastBackupMode || ''})`
              : '未実施',
          })
        ),
        el(
          'div',
          { className: 'diag-item' },
          el('span', { className: 'diag-label', text: '未バックアップの変更' }),
          el('span', { className: 'diag-value', text: `${settings.changesSinceBackup || 0} 件` })
        ),
        el(
          'div',
          { className: 'diag-item' },
          el('span', { className: 'diag-label', text: 'PDF描画エンジン' }),
          el('span', {
            className: 'diag-value',
            style: { color: env.pdfEngine === 'available' ? 'var(--success)' : 'var(--text-muted)' },
            text: env.pdfEngine === 'available' ? 'PDF.js 有効' : '未配置（vendor/pdfjs/）',
          })
        )
      )
    );
    inner.appendChild(diagCard);

    // 2. 3段階バックアップ & 復元 & PDF再紐づけ
    const backupCard = el(
      'section',
      { className: 'settings-card' },
      el('h2', { className: 'settings-card-title', text: '3段階バックアップ・復元（iCloud Drive / ファイル保存）' }),
      el('p', {
        className: 'settings-desc',
        text: '普段は軽い「差分JSON」や「軽量JSON（PDF除外）」をファイルアプリ（iCloud Drive等）へ保存し、試験前や長期保管時だけ「完全ZIP」を使うと、容量・時間を節約しつつデータを守れます。',
      }),
      el(
        'div',
        { className: 'backup-tier-grid' },
        el(
          'div',
          { className: 'backup-tier' },
          el('div', { className: 'backup-tier-title', text: '① 差分バックアップ (JSON)' }),
          el('div', { className: 'backup-tier-desc', text: '前回以降に変更されたページ・手書き・フォルダだけ出力します。普段のこまめな退避向け。' }),
          el('button', { className: 'btn btn--sm btn--primary', onClick: () => handleExport('diff') }, '差分を書き出す')
        ),
        el(
          'div',
          { className: 'backup-tier' },
          el('div', { className: 'backup-tier-title', text: '② 軽量バックアップ (PDF除外)' }),
          el('div', { className: 'backup-tier-desc', text: '全ノート構造・手書き・設定のみ出力。重い参考書PDFを除外し、復元時に元PDFを再紐づけできます。' }),
          el('button', { className: 'btn btn--sm', onClick: () => handleExport('lightweight') }, '軽量JSONを書き出す')
        ),
        el(
          'div',
          { className: 'backup-tier' },
          el('div', { className: 'backup-tier-title', text: '③ 完全バックアップ (ZIP)' }),
          el('div', { className: 'backup-tier-desc', text: 'PDFバイナリもすべて含む単一ZIP（無圧縮STORE方式・高速）。Windows/iPad標準で展開可能。' }),
          el('button', { className: 'btn btn--sm', onClick: () => handleExport('full') }, '完全ZIPを書き出す')
        )
      ),
      el(
        'div',
        { style: { marginTop: '14px', display: 'flex', gap: '8px', flexWrap: 'wrap' } },
        el('button', { className: 'btn', onClick: () => restoreInput.click() }, icon('upload', 15), 'バックアップから復元 (.json / .zip)')
      ),
      missingAssets.length > 0
        ? el(
            'div',
            { className: 'relink-list' },
            el('div', { style: { fontSize: '12.5px', fontWeight: 700, color: 'var(--warning)' }, text: '元PDFの再紐づけ待ちファイル' }),
            missingAssets.map((a) =>
              el(
                'div',
                { className: 'relink-item' },
                el('span', { text: `${a.originalName} (${formatBytes(a.byteSize)})` }),
                el(
                  'button',
                  {
                    className: 'btn btn--sm btn--primary',
                    onClick: () => {
                      relinkTargetAssetId = a.assetId;
                      relinkInput.click();
                    },
                  },
                  'PDFを選択して紐づける'
                )
              )
            )
          )
        : null
    );
    inner.appendChild(backupCard);

    // 3. 外観・ツールバー・入力設定
    const prefCard = el(
      'section',
      { className: 'settings-card' },
      el('h2', { className: 'settings-card-title', text: '外観・ツールバー・入力設定' }),
      el(
        'div',
        { className: 'setting-row' },
        el(
          'div',
          { className: 'setting-row-info' },
          el('div', { className: 'setting-row-title', text: 'UIテーマ' }),
          el('div', { className: 'setting-row-sub', text: 'ライト／ダーク／OS連動（紙面の反転とは独立）' })
        ),
        el(
          'select',
          {
            className: 'select',
            style: { width: '160px' },
            onChange: (e) => updateSetting('themeMode', e.target.value),
          },
          el('option', { value: 'system', selected: settings.themeMode === 'system', text: 'OSに合わせる' }),
          el('option', { value: 'light', selected: settings.themeMode === 'light', text: 'ライト' }),
          el('option', { value: 'dark', selected: settings.themeMode === 'dark', text: 'ダーク' })
        )
      ),
      el(
        'div',
        { className: 'setting-row' },
        el(
          'div',
          { className: 'setting-row-info' },
          el('div', { className: 'setting-row-title', text: '紙面・黒インクのダーク反転' }),
          el('div', { className: 'setting-row-sub', text: 'ONにするとエディタ内の紙面と濃色ペンを暗所向けに反転表示します' })
        ),
        el('input', {
          type: 'checkbox',
          checked: Boolean(settings.paperDarkInvert),
          style: { width: '20px', height: '20px' },
          onChange: (e) => updateSetting('paperDarkInvert', e.target.checked),
        })
      ),
      el(
        'div',
        { className: 'setting-row' },
        el(
          'div',
          { className: 'setting-row-info' },
          el('div', { className: 'setting-row-title', text: 'ツールバー配置（右手ペン前提＝左が初期値）' }),
          el('div', { className: 'setting-row-sub', text: '回転・Split View時はセーフエリア内へ自動収容されます' })
        ),
        el(
          'select',
          {
            className: 'select',
            style: { width: '160px' },
            onChange: (e) => updateSetting('toolbarAnchor', e.target.value),
          },
          el('option', { value: 'left', selected: settings.toolbarAnchor === 'left', text: '左端（縦）' }),
          el('option', { value: 'right', selected: settings.toolbarAnchor === 'right', text: '右端（縦）' }),
          el('option', { value: 'top', selected: settings.toolbarAnchor === 'top', text: '上端（横）' }),
          el('option', { value: 'bottom', selected: settings.toolbarAnchor === 'bottom', text: '下端（横）' })
        )
      ),
      el(
        'div',
        { className: 'setting-row' },
        el(
          'div',
          { className: 'setting-row-info' },
          el('div', { className: 'setting-row-title', text: '基準修飾キー' }),
          el('div', { className: 'setting-row-sub', text: '65% Windows配列は Ctrl 基準を推奨' })
        ),
        el(
          'select',
          {
            className: 'select',
            style: { width: '160px' },
            onChange: (e) => updateSetting('modifierKey', e.target.value),
          },
          el('option', { value: 'ctrl', selected: settings.modifierKey === 'ctrl', text: 'Ctrl 基準' }),
          el('option', { value: 'cmd', selected: settings.modifierKey === 'cmd', text: 'Cmd 基準' })
        )
      ),
      el(
        'div',
        { className: 'setting-row' },
        el(
          'div',
          { className: 'setting-row-info' },
          el('div', { className: 'setting-row-title', text: 'パーム抑制クールダウン (ms)' }),
          el('div', { className: 'setting-row-sub', text: 'Apple Pencilを離した直後に手のひらタッチを無視する時間' })
        ),
        el('input', {
          type: 'number',
          className: 'input',
          style: { width: '100px' },
          min: 50,
          max: 800,
          step: 20,
          value: settings.palmCooldownMs ?? 220,
          onChange: (e) => updateSetting('palmCooldownMs', Math.max(50, Math.min(800, Number(e.target.value) || 220))),
        })
      )
    );
    inner.appendChild(prefCard);

    // 4. 危険操作（データ全消去）
    inner.appendChild(
      el(
        'section',
        { className: 'settings-card' },
        el('h2', { className: 'settings-card-title', text: 'データ初期化' }),
        el('p', { className: 'settings-desc', text: '端末内IndexedDBのすべてのノート・PDF・設定を消去します。必要な場合は先にバックアップを書き出してください。' }),
        el(
          'button',
          {
            className: 'btn btn--danger btn--sm',
            onClick: async () => {
              const ok = await confirmDialog({
                title: 'すべてのデータを削除しますか？',
                message: 'IndexedDB内のノート・PDF・手書きデータ・設定がすべて消去されます。元に戻せません。',
                confirmLabel: '完全初期化する',
                danger: true,
              });
              if (!ok) return;
              await storage.wipeAllData();
              const fresh = await storage.settings.loadSettings();
              setState({ settings: fresh, missingAssetsCount: 0, selectedFolderId: null, selectedTag: null });
              applyThemeToDom(fresh.themeMode);
              await refreshAll();
              showToast('すべてのデータを初期化しました', 'success');
            },
          },
          '全データを初期化'
        )
      )
    );
  }

  refreshAll();

  return {
    destroy() {
      shell.remove();
    },
  };
}
