import { PAPER_SIZES, TEMPLATES } from '../../storage/db_schema.js';
import { buildFolderPath, getDescendantFolderIds } from '../../storage/repo_folders.js';
import { getStorage } from '../../storage/storage_adapter.js';
import { getState, setState } from '../../state/app_store.js';
import { recordDataMutation, shouldRecommendBackup } from '../../state/dirty_tracker.js';
import { inspectPdfBlob } from '../../engine/pdf_adapter.js';
import { el, clearEl, formatDateTime } from '../shared/dom.js';
import { icon } from '../shared/icons.js';
import { confirmDialog, openModal, showToast } from '../shared/components.js';

const TEMPLATE_LABELS = Object.fromEntries(TEMPLATES.map((t) => [t.id, t.label]));

export function mountLibraryView(container, { onOpenNotebook, onOpenSettings }) {
  let folders = [];
  let notebooks = [];
  let sidebarOpen = false;
  let searchDraft = getState().searchQuery || '';

  const shell = el('div', { className: 'library-shell' });
  const fileInput = el('input', {
    type: 'file',
    className: 'hidden-input',
    accept: 'application/pdf,image/png,image/jpeg,image/webp',
    onChange: async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      await handleImportFile(file);
    },
  });
  shell.appendChild(fileInput);
  container.appendChild(shell);

  async function reloadData() {
    const storage = getStorage();
    const [fList, nList] = await Promise.all([
      storage.folders.listFolders(),
      storage.notebooks.listNotebooks({ includeDeleted: true }),
    ]);
    folders = fList;
    notebooks = nList;
    render();
  }

  async function handleImportFile(file) {
    const storage = getStorage();
    const st = getState();
    const targetFolderId = st.selectedFolderId && st.selectedFolderId !== '__trash__' ? st.selectedFolderId : null;

    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      showToast('PDFを解析・保存中…');
      try {
        const info = await inspectPdfBlob(file);
        const { asset } = await storage.assets.storeAssetBlob({
          blob: file,
          kind: 'pdf',
          originalName: file.name,
          pageCount: info.pageCount,
        });
        const cleanTitle = file.name.replace(/\.pdf$/i, '');
        const { notebook } = await storage.notebooks.createNotebook({
          title: cleanTitle,
          folderId: targetFolderId,
          tags: ['PDF'],
          template: 'plain',
          sourcePdfAssetId: asset.assetId,
          sourcePdfMeta: {
            originalName: file.name,
            pageCount: info.pageCount,
            engineUsed: info.engineUsed,
          },
          initialPages: info.pagesMeta.map((pm) => ({
            width: pm.width,
            height: pm.height,
            template: 'plain',
            pdfAssetId: asset.assetId,
            pdfPageIndex: pm.pdfPageIndex,
            rotation: pm.rotation,
            cropOffset: pm.cropOffset,
          })),
        });
        await recordDataMutation(3);
        const noteMsg = info.engineUsed === 'pdfjs'
          ? `PDFを取り込みました（${info.pageCount}ページ）`
          : `PDFを保存しました（推定${info.pageCount}ページ / PDFエンジン配置後に本文表示されます）`;
        showToast(noteMsg, 'success', 3800);
        await reloadData();
        onOpenNotebook(notebook.notebookId);
      } catch (err) {
        showToast(err.message || 'PDFの取り込みに失敗しました。', 'error', 4000);
      }
      return;
    }

    // 画像ファイルの場合は1ページのキャンバス背景（下敷き）相当ノートとして取り込む簡易対応
    showToast('画像ファイルは Phase 2 以降の画像オブジェクト配置に対応予定です。現在はPDFと新規ノートを利用できます。', 'info', 3500);
  }

  function showCreateNotebookModal() {
    const st = getState();
    const titleInput = el('input', { className: 'input', placeholder: '例：電磁気学 講義ノート', value: '' });
    const tagsInput = el('input', { className: 'input', placeholder: '例：後期, 試験対策（カンマ・スペース区切り）', value: '' });
    const folderSelect = el(
      'select',
      { className: 'select' },
      el('option', { value: '', text: 'ルート（フォルダなし）' }),
      folders.map((f) =>
        el('option', {
          value: f.folderId,
          selected: st.selectedFolderId === f.folderId,
          text: buildFolderPath(folders, f.folderId).map((x) => x.name).join(' / '),
        })
      )
    );
    const paperSelect = el(
      'select',
      { className: 'select' },
      Object.entries(PAPER_SIZES).map(([k, v]) =>
        el('option', { value: k, selected: k === 'a4_portrait', text: v.label })
      )
    );
    const templateSelect = el(
      'select',
      { className: 'select' },
      TEMPLATES.map((t) =>
        el('option', { value: t.id, selected: t.id === 'grid', text: t.label })
      )
    );

    const body = el(
      'div',
      null,
      el('div', { className: 'form-row' }, el('label', { className: 'form-label', text: 'ノートタイトル' }), titleInput),
      el('div', { className: 'form-row' }, el('label', { className: 'form-label', text: '保存先フォルダ' }), folderSelect),
      el('div', { className: 'form-row' }, el('label', { className: 'form-label', text: '用紙サイズ' }), paperSelect),
      el('div', { className: 'form-row' }, el('label', { className: 'form-label', text: '用紙テンプレート' }), templateSelect),
      el('div', { className: 'form-row' }, el('label', { className: 'form-label', text: 'タグ' }), tagsInput)
    );

    openModal({
      title: '新規ノートを作成',
      body,
      actions: [
        { label: 'キャンセル' },
        {
          label: '作成して開く',
          variant: 'primary',
          onClick: async () => {
            const storage = getStorage();
            const { notebook } = await storage.notebooks.createNotebook({
              title: titleInput.value || '無題のノート',
              folderId: folderSelect.value || null,
              tags: tagsInput.value,
              paperPreset: paperSelect.value,
              template: templateSelect.value,
            });
            await recordDataMutation(1);
            await reloadData();
            onOpenNotebook(notebook.notebookId);
          },
        },
      ],
    });
    setTimeout(() => titleInput.focus(), 40);
  }

  function showCreateFolderModal(parentId = null) {
    const nameInput = el('input', { className: 'input', placeholder: '例：電気回路 / 第2章' });
    const parentSelect = el(
      'select',
      { className: 'select' },
      el('option', { value: '', text: '最上位（ルート）' }),
      folders.map((f) =>
        el('option', {
          value: f.folderId,
          selected: f.folderId === parentId,
          text: buildFolderPath(folders, f.folderId).map((x) => x.name).join(' / '),
        })
      )
    );

    openModal({
      title: 'フォルダを作成',
      body: el(
        'div',
        null,
        el('div', { className: 'form-row' }, el('label', { className: 'form-label', text: 'フォルダ名' }), nameInput),
        el('div', { className: 'form-row' }, el('label', { className: 'form-label', text: '親フォルダ' }), parentSelect)
      ),
      actions: [
        { label: 'キャンセル' },
        {
          label: '作成',
          variant: 'primary',
          onClick: async () => {
            try {
              await getStorage().folders.createFolder({
                name: nameInput.value,
                parentId: parentSelect.value || null,
              });
              await recordDataMutation(1);
              await reloadData();
              showToast('フォルダを作成しました', 'success');
            } catch (err) {
              showToast(err.message, 'error');
              return true;
            }
          },
        },
      ],
    });
    setTimeout(() => nameInput.focus(), 40);
  }

  function showEditNotebookMetaModal(nb) {
    const titleInput = el('input', { className: 'input', value: nb.title });
    const tagsInput = el('input', { className: 'input', value: (nb.tags || []).join(', ') });
    const folderSelect = el(
      'select',
      { className: 'select' },
      el('option', { value: '', selected: !nb.folderId, text: 'ルート（フォルダなし）' }),
      folders.map((f) =>
        el('option', {
          value: f.folderId,
          selected: nb.folderId === f.folderId,
          text: buildFolderPath(folders, f.folderId).map((x) => x.name).join(' / '),
        })
      )
    );
    openModal({
      title: 'ノート情報の編集',
      body: el(
        'div',
        null,
        el('div', { className: 'form-row' }, el('label', { className: 'form-label', text: 'タイトル' }), titleInput),
        el('div', { className: 'form-row' }, el('label', { className: 'form-label', text: 'フォルダ' }), folderSelect),
        el('div', { className: 'form-row' }, el('label', { className: 'form-label', text: 'タグ' }), tagsInput)
      ),
      actions: [
        { label: 'キャンセル' },
        {
          label: '保存',
          variant: 'primary',
          onClick: async () => {
            await getStorage().notebooks.updateNotebook(nb.notebookId, {
              title: titleInput.value,
              folderId: folderSelect.value || null,
              tags: tagsInput.value,
            });
            await recordDataMutation(1);
            await reloadData();
            showToast('更新しました', 'success');
          },
        },
      ],
    });
  }

  function renderFolderTree(parentId = null, depth = 0, selectedFolderId = null) {
    const nodes = [];
    const children = folders.filter((f) => (f.parentId || null) === parentId);
    for (const f of children) {
      nodes.push(
        el(
          'div',
          {
            className: `folder-item ${selectedFolderId === f.folderId ? 'is-selected' : ''}`,
            style: { paddingLeft: `${10 + depth * 16}px` },
            onClick: () => {
              setState({ selectedFolderId: f.folderId, selectedTag: null });
              sidebarOpen = false;
              render();
            },
          },
          el('span', { className: 'folder-dot', style: { background: f.color } }),
          el('span', { className: 'folder-item-label', text: f.name }),
          el(
            'div',
            { className: 'folder-item-actions' },
            el(
              'button',
              {
                className: 'icon-btn',
                style: { width: '24px', height: '24px' },
                title: 'サブフォルダ追加',
                onClick: (e) => {
                  e.stopPropagation();
                  showCreateFolderModal(f.folderId);
                },
              },
              icon('plus', 13)
            ),
            el(
              'button',
              {
                className: 'icon-btn',
                style: { width: '24px', height: '24px' },
                title: 'フォルダ削除',
                onClick: async (e) => {
                  e.stopPropagation();
                  const ok = await confirmDialog({
                    title: 'フォルダを削除',
                    message: `「${f.name}」を削除しますか？中のノートと子フォルダは1つ上の階層へ安全に移動されます。`,
                    confirmLabel: '削除',
                    danger: true,
                  });
                  if (!ok) return;
                  const res = await getStorage().folders.deleteFolderSafe(f.folderId);
                  await getStorage().notebooks.unassignFolderFromNotebooks(f.folderId, res?.reparentedTo || null);
                  if (getState().selectedFolderId === f.folderId) {
                    setState({ selectedFolderId: null });
                  }
                  await recordDataMutation(1);
                  await reloadData();
                },
              },
              icon('trash', 13)
            )
          )
        )
      );
      nodes.push(...renderFolderTree(f.folderId, depth + 1, selectedFolderId));
    }
    return nodes;
  }

  function render() {
    clearEl(shell);
    shell.appendChild(fileInput);

    const st = getState();
    const isTrash = st.selectedFolderId === '__trash__';
    const backupRec = shouldRecommendBackup(st.settings);

    const activeNotebooks = notebooks.filter((n) => !n.deletedAt);
    const trashedNotebooks = notebooks.filter((n) => Boolean(n.deletedAt));

    // タグ集計
    const tagCounts = new Map();
    for (const n of activeNotebooks) {
      for (const t of n.tags || []) {
        tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
      }
    }
    const allTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]);

    // フィルタリング
    let visible = isTrash ? trashedNotebooks : activeNotebooks;
    if (!isTrash && st.selectedFolderId) {
      const descendants = getDescendantFolderIds(folders, st.selectedFolderId);
      visible = visible.filter((n) => n.folderId && descendants.has(n.folderId));
    }
    if (!isTrash && st.selectedTag) {
      visible = visible.filter((n) => (n.tags || []).includes(st.selectedTag));
    }
    const q = (searchDraft || '').trim().toLowerCase();
    if (q) {
      visible = visible.filter(
        (n) =>
          (n.title || '').toLowerCase().includes(q) ||
          (n.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    }

    // トップバー
    shell.appendChild(
      el(
        'header',
        { className: 'topbar' },
        el(
          'div',
          { className: 'topbar-group' },
          el(
            'button',
            {
              className: 'icon-btn sidebar-toggle',
              title: 'フォルダ一覧',
              onClick: () => {
                sidebarOpen = !sidebarOpen;
                render();
              },
            },
            icon('menu', 20)
          ),
          el('span', { className: 'topbar-title', text: 'NoteSheet' }),
          el('span', { className: 'badge badge--accent', text: 'V1 Phase 1' })
        ),
        el(
          'div',
          { className: 'topbar-group' },
          backupRec.recommend
            ? el(
                'button',
                {
                  className: 'btn btn--sm',
                  style: { borderColor: 'var(--warning)', color: 'var(--warning)' },
                  onClick: onOpenSettings,
                  title: backupRec.reason,
                },
                'バックアップ推奨'
              )
            : null,
          el(
            'button',
            { className: 'btn btn--sm', onClick: () => fileInput.click() },
            icon('upload', 15),
            'PDF取込'
          ),
          el(
            'button',
            { className: 'btn btn--sm btn--primary', onClick: showCreateNotebookModal },
            icon('plus', 15),
            '新規ノート'
          ),
          el(
            'button',
            { className: 'icon-btn', title: '設定・保存診断・バックアップ', onClick: onOpenSettings },
            icon('settings', 19)
          )
        )
      )
    );

    const bodyWrap = el('div', { className: `library-body ${sidebarOpen ? 'is-sidebar-open' : ''}` });
    bodyWrap.appendChild(
      el('div', {
        className: 'sidebar-scrim',
        onClick: () => {
          sidebarOpen = false;
          render();
        },
      })
    );

    // 左サイドバー（多階層フォルダ＋タグ＋ゴミ箱）
    const sidebar = el(
      'aside',
      { className: 'folder-sidebar' },
      el(
        'div',
        { className: 'folder-sidebar-head' },
        el('span', { text: 'ライブラリ' }),
        el(
          'button',
          {
            className: 'icon-btn',
            style: { width: '28px', height: '28px' },
            title: '新規フォルダ',
            onClick: () => showCreateFolderModal(st.selectedFolderId && st.selectedFolderId !== '__trash__' ? st.selectedFolderId : null),
          },
          icon('folderPlus', 16)
        )
      ),
      el(
        'div',
        { className: 'folder-scroll' },
        el(
          'button',
          {
            className: `folder-item ${st.selectedFolderId === null && !st.selectedTag ? 'is-selected' : ''}`,
            onClick: () => {
              setState({ selectedFolderId: null, selectedTag: null });
              sidebarOpen = false;
              render();
            },
          },
          icon('pages', 15),
          el('span', { className: 'folder-item-label', text: 'すべてのノート' }),
          el('span', { className: 'badge', text: String(activeNotebooks.length) })
        ),
        ...renderFolderTree(null, 0, st.selectedFolderId),
        el('div', { className: 'folder-divider' }),
        allTags.length > 0
          ? el(
              'div',
              null,
              el('div', { className: 'folder-sidebar-head', style: { paddingTop: '4px' } }, el('span', { text: 'タグ' })),
              el(
                'div',
                { className: 'tag-list' },
                allTags.map(([tag, count]) =>
                  el('button', {
                    className: `tag-chip ${st.selectedTag === tag ? 'is-selected' : ''}`,
                    text: `#${tag} (${count})`,
                    onClick: () => {
                      setState({
                        selectedFolderId: null,
                        selectedTag: st.selectedTag === tag ? null : tag,
                      });
                      sidebarOpen = false;
                      render();
                    },
                  })
                )
              ),
              el('div', { className: 'folder-divider' })
            )
          : null,
        el(
          'button',
          {
            className: `folder-item ${isTrash ? 'is-selected' : ''}`,
            onClick: () => {
              setState({ selectedFolderId: '__trash__', selectedTag: null });
              sidebarOpen = false;
              render();
            },
          },
          icon('trash', 15),
          el('span', { className: 'folder-item-label', text: 'ゴミ箱' }),
          trashedNotebooks.length > 0 ? el('span', { className: 'badge', text: String(trashedNotebooks.length) }) : null
        )
      )
    );
    bodyWrap.appendChild(sidebar);

    // メイン領域
    const main = el('main', { className: 'library-main' });
    const searchInput = el('input', {
      className: 'input',
      type: 'search',
      placeholder: 'ノート名・タグを検索…',
      value: searchDraft,
      onInput: (e) => {
        searchDraft = e.target.value;
        setState({ searchQuery: searchDraft });
        renderGridOnly();
      },
    });

    main.appendChild(
      el(
        'div',
        { className: 'library-toolbar' },
        el('div', { className: 'search-box' }, searchInput),
        isTrash && trashedNotebooks.length > 0
          ? el(
              'button',
              {
                className: 'btn btn--sm btn--danger',
                onClick: async () => {
                  const ok = await confirmDialog({
                    title: 'ゴミ箱を空にする',
                    message: `${trashedNotebooks.length} 冊のノートを完全削除します。元に戻せません。`,
                    confirmLabel: '完全削除',
                    danger: true,
                  });
                  if (!ok) return;
                  for (const n of trashedNotebooks) {
                    await getStorage().notebooks.hardDeleteNotebook(n.notebookId);
                  }
                  await reloadData();
                  showToast('ゴミ箱を空にしました', 'success');
                },
              },
              'ゴミ箱を空にする'
            )
          : null
      )
    );

    // パンくず
    const crumbs = el('div', { className: 'breadcrumbs' });
    if (isTrash) {
      crumbs.appendChild(el('span', { text: 'ゴミ箱' }));
    } else if (st.selectedTag) {
      crumbs.appendChild(el('span', { text: `タグ: #${st.selectedTag}` }));
    } else {
      crumbs.appendChild(
        el('button', {
          className: 'crumb-btn',
          text: 'すべて',
          onClick: () => {
            setState({ selectedFolderId: null });
            render();
          },
        })
      );
      if (st.selectedFolderId) {
        const path = buildFolderPath(folders, st.selectedFolderId);
        for (const f of path) {
          crumbs.appendChild(el('span', { text: '/' }));
          crumbs.appendChild(
            el('button', {
              className: 'crumb-btn',
              text: f.name,
              onClick: () => {
                setState({ selectedFolderId: f.folderId });
                render();
              },
            })
          );
        }
      }
    }
    main.appendChild(crumbs);

    const gridWrap = el('div', { className: 'notebook-grid-wrap' });
    main.appendChild(gridWrap);

    function renderGridOnly() {
      clearEl(gridWrap);
      let list = isTrash ? trashedNotebooks : activeNotebooks;
      if (!isTrash && st.selectedFolderId) {
        const descendants = getDescendantFolderIds(folders, st.selectedFolderId);
        list = list.filter((n) => n.folderId && descendants.has(n.folderId));
      }
      if (!isTrash && st.selectedTag) {
        list = list.filter((n) => (n.tags || []).includes(st.selectedTag));
      }
      const query = (searchDraft || '').trim().toLowerCase();
      if (query) {
        list = list.filter(
          (n) =>
            (n.title || '').toLowerCase().includes(query) ||
            (n.tags || []).some((t) => t.toLowerCase().includes(query))
        );
      }

      if (list.length === 0) {
        gridWrap.appendChild(
          el(
            'div',
            { className: 'empty-state' },
            el('div', { className: 'empty-state-title', text: isTrash ? 'ゴミ箱は空です' : 'まだノートがありません' }),
            el('div', {
              style: { fontSize: '13px', maxWidth: '380px' },
              text: isTrash
                ? '削除したノートはここに一時保管されます。'
                : '右上の「新規ノート」または「PDF取込」から作成して、iPad上の描き心地や保存状態を試せます。',
            }),
            !isTrash && !query
              ? el(
                  'div',
                  { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' } },
                  el('button', { className: 'btn btn--primary', onClick: showCreateNotebookModal }, icon('plus', 15), '新規ノートを作成'),
                  el(
                    'button',
                    {
                      className: 'btn',
                      onClick: async () => {
                        const { notebook } = await getStorage().notebooks.createNotebook({
                          title: 'サンプル講義ノート',
                          tags: ['サンプル', 'テスト'],
                          template: 'grid',
                          paperPreset: 'a4_landscape',
                        });
                        await recordDataMutation(1);
                        await reloadData();
                        onOpenNotebook(notebook.notebookId);
                      },
                    },
                    'サンプルで試す'
                  )
                )
              : null
          )
        );
        return;
      }

      const grid = el('div', { className: 'notebook-grid' });
      for (const nb of list) {
        const pageCount = nb.pageOrder?.length || 1;
        const tplLabel = nb.sourcePdfAssetId ? 'PDF' : (TEMPLATE_LABELS[nb.defaultTemplate] || 'ノート');
        const card = el(
          'article',
          { className: 'nb-card' },
          el(
            'div',
            {
              className: 'nb-cover',
              style: {
                background: `linear-gradient(145deg, ${nb.coverColor || '#1d3557'}, #0f172a)`,
                color: '#f8fafc',
              },
              onClick: () => {
                if (!isTrash) onOpenNotebook(nb.notebookId);
              },
            },
            el('div', { className: 'nb-cover-template', text: tplLabel }),
            el('div', { className: 'nb-cover-pages', text: `${pageCount} p` })
          ),
          el(
            'div',
            { className: 'nb-body' },
            el('div', {
              className: 'nb-title',
              text: nb.title,
              onClick: () => {
                if (!isTrash) onOpenNotebook(nb.notebookId);
              },
            }),
            el(
              'div',
              { className: 'nb-meta' },
              el('span', { text: formatDateTime(nb.updatedAt) })
            ),
            (nb.tags || []).length > 0
              ? el(
                  'div',
                  { className: 'nb-tags' },
                  nb.tags.slice(0, 4).map((t) => el('span', { className: 'badge', text: `#${t}` }))
                )
              : null,
            el(
              'div',
              { className: 'nb-actions' },
              isTrash
                ? [
                    el(
                      'button',
                      {
                        className: 'btn btn--sm',
                        onClick: async () => {
                          await getStorage().notebooks.restoreNotebook(nb.notebookId);
                          await recordDataMutation(1);
                          await reloadData();
                          showToast('復元しました', 'success');
                        },
                      },
                      icon('restore', 14),
                      '復元'
                    ),
                    el(
                      'button',
                      {
                        className: 'btn btn--sm btn--danger',
                        onClick: async () => {
                          const ok = await confirmDialog({
                            title: '完全削除',
                            message: `「${nb.title}」を完全に削除します。元に戻せません。`,
                            confirmLabel: '削除',
                            danger: true,
                          });
                          if (!ok) return;
                          await getStorage().notebooks.hardDeleteNotebook(nb.notebookId);
                          await reloadData();
                        },
                      },
                      '完全削除'
                    ),
                  ]
                : [
                    el(
                      'button',
                      {
                        className: 'icon-btn',
                        style: { width: '30px', height: '30px' },
                        title: '情報・フォルダ・タグ編集',
                        onClick: () => showEditNotebookMetaModal(nb),
                      },
                      icon('edit', 15)
                    ),
                    el(
                      'button',
                      {
                        className: 'icon-btn',
                        style: { width: '30px', height: '30px' },
                        title: '複製',
                        onClick: async () => {
                          await getStorage().notebooks.duplicateNotebook(nb.notebookId);
                          await recordDataMutation(1);
                          await reloadData();
                          showToast('複製しました', 'success');
                        },
                      },
                      icon('copy', 15)
                    ),
                    el(
                      'button',
                      {
                        className: 'icon-btn',
                        style: { width: '30px', height: '30px', color: 'var(--danger)' },
                        title: 'ゴミ箱へ移動',
                        onClick: async () => {
                          await getStorage().notebooks.softDeleteNotebook(nb.notebookId);
                          await recordDataMutation(1);
                          await reloadData();
                          showToast('ゴミ箱へ移動しました');
                        },
                      },
                      icon('trash', 15)
                    ),
                  ]
            )
          )
        );
        grid.appendChild(card);
      }
      gridWrap.appendChild(grid);
    }

    renderGridOnly();
    bodyWrap.appendChild(main);
    shell.appendChild(bodyWrap);
  }

  reloadData();

  return {
    destroy() {
      shell.remove();
    },
    refresh: reloadData,
  };
}
