import { TEMPLATES, uid } from '../../storage/db_schema.js';
import { getStorage } from '../../storage/storage_adapter.js';
import { createTabLock } from '../../storage/tab_lock.js';
import { getState, setState } from '../../state/app_store.js';
import { recordDataMutation, registerFlushHandler } from '../../state/dirty_tracker.js';
import {
  clampToPage,
  fitPageToViewport,
  preserveCenterOnResize,
  screenToLogical,
  zoomAroundPoint,
} from '../../engine/coords.js';
import { TwoLayerCanvasRenderer } from '../../engine/canvas_pool.js';
import { computePackedBBox, hitTestPackedStroke, packSamples } from '../../engine/ink_pipeline.js';
import { HistoryStack, estimateStrokeBytes } from '../../engine/history_stack.js';
import { renderPdfPageUnderlay } from '../../engine/pdf_adapter.js';
import { attachPointerRouter } from '../../input/pointer_router.js';
import { attachKeyboardRouter } from '../../input/keyboard_router.js';
import { el, clearEl } from '../shared/dom.js';
import { icon } from '../shared/icons.js';
import { confirmDialog, showToast } from '../shared/components.js';

const COLOR_SWATCHES = ['#0f172a', '#2563eb', '#dc2626', '#059669', '#d97706', '#fde047'];
const WIDTH_PRESETS = [1.8, 2.8, 4.5, 7.0];

export function mountEditorView(container, { notebookId, onBack, onOpenSettings, onRegisterForceTakeover }) {
  const storage = getStorage();
  const tabLock = createTabLock();
  const history = new HistoryStack();

  let notebook = null;
  let pages = [];
  let activePageIndex = 0;
  let activeLayerId = 'layer_main';
  let strokes = [];
  let view = { scale: 1, offsetX: 0, offsetY: 0 };
  let lastStageW = 0;
  let lastStageH = 0;
  let activePdfUnderlay = null;
  let openDrawer = null; // null | 'pages' | 'layers'

  // ライブストローク / 消しゴム状態
  let currentStroke = null;
  let currentPoints = [];
  let erasedInDrag = new Map(); // strokeId -> stroke
  let rafId = null;
  let pendingRenderCommitted = false;
  let pendingRenderLive = false;
  let pendingTitleTimer = null;

  const shell = el('div', { className: 'editor-shell' });
  const topbar = el('header', { className: 'topbar' });
  const workspace = el('div', { className: 'editor-workspace', 'data-dock': getState().settings.toolbarAnchor || 'left' });
  const dock = el('aside', { className: 'tool-dock' });
  const stage = el('div', { className: 'canvas-stage' });
  const hud = el('div', { className: 'canvas-hud', text: '100%' });
  const drawerSlot = el('div');

  workspace.appendChild(dock);
  workspace.appendChild(stage);
  workspace.appendChild(drawerSlot);
  stage.appendChild(hud);
  shell.appendChild(topbar);
  shell.appendChild(workspace);
  container.appendChild(shell);

  const renderer = new TwoLayerCanvasRenderer(stage);

  function getActivePage() {
    return pages[activePageIndex] || null;
  }

  function getActiveLayer() {
    const layers = notebook?.layerGroups || [];
    return layers.find((l) => l.layerId === activeLayerId) || layers[1] || layers[0] || null;
  }

  function isReadOnly() {
    return tabLock.isReadOnly() || getState().tabReadOnlyConflict;
  }

  function updateHud() {
    const pct = Math.round(view.scale * 100);
    const layer = getActiveLayer();
    const layerName = layer ? layer.name : '';
    const ro = isReadOnly() ? ' [閲覧保護]' : '';
    hud.textContent = `${pct}% · ${layerName}${ro}`;
  }

  function scheduleRender({ committed = false, live = false } = {}) {
    if (committed) pendingRenderCommitted = true;
    if (live) pendingRenderLive = true;
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      const page = getActivePage();
      const darkInvert = Boolean(getState().settings.paperDarkInvert);
      if (pendingRenderCommitted) {
        pendingRenderCommitted = false;
        renderer.renderCommitted({
          page,
          view,
          layers: notebook?.layerGroups || [],
          strokes,
          pdfUnderlay: activePdfUnderlay,
          paperDarkInvert: darkInvert,
        });
      }
      if (pendingRenderLive) {
        pendingRenderLive = false;
        if (currentStroke && currentPoints.length > 0) {
          renderer.renderLiveStroke({
            page,
            view,
            activeStroke: currentStroke,
            livePoints: currentPoints,
            paperDarkInvert: darkInvert,
          });
        } else {
          renderer.clearLive();
        }
      }
      updateHud();
    });
  }

  function fitCurrentPage(mode = 'contain') {
    const page = getActivePage();
    if (!page) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    renderer.resize(rect.width, rect.height);
    lastStageW = rect.width;
    lastStageH = rect.height;
    view = fitPageToViewport(page, rect.width, rect.height, { padding: 26, mode });
    scheduleRender({ committed: true, live: true });
  }

  async function loadPage(index, { fit = false } = {}) {
    if (!pages.length) return;
    activePageIndex = Math.max(0, Math.min(pages.length - 1, index));
    const page = getActivePage();
    activePdfUnderlay = null;
    strokes = await storage.strokes.listStrokesForPage(page.pageId);
    renderTopbar();
    renderDock();
    if (openDrawer === 'pages') renderDrawer();
    if (fit || lastStageW === 0) fitCurrentPage('contain');
    else scheduleRender({ committed: true, live: true });

    // PDF下敷きがあれば非同期で遅延描画
    if (page.pdfAssetId) {
      const targetPageId = page.pageId;
      const asset = await storage.assets.getAsset(page.pdfAssetId);
      const underlay = await renderPdfPageUnderlay(asset, page.pdfPageIndex ?? 0, Math.max(1.2, view.scale));
      if (getActivePage()?.pageId === targetPageId) {
        activePdfUnderlay = underlay;
        scheduleRender({ committed: true });
      }
    }
  }

  async function handleUndo() {
    if (isReadOnly()) return showToast('閲覧モード中のため操作できません', 'error');
    const cmd = history.popUndo();
    if (!cmd) return;
    const curPage = getActivePage();
    if (cmd.pageId !== curPage?.pageId) {
      const idx = pages.findIndex((p) => p.pageId === cmd.pageId);
      if (idx >= 0) await loadPage(idx);
    }

    if (cmd.type === 'add_stroke') {
      await storage.strokes.deleteStroke(cmd.stroke.strokeId);
      strokes = strokes.filter((s) => s.strokeId !== cmd.stroke.strokeId);
    } else if (cmd.type === 'delete_strokes') {
      await storage.strokes.saveStrokesBatch(cmd.strokes);
      strokes = [...strokes, ...cmd.strokes].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    }
    renderTopbar();
    scheduleRender({ committed: true });
  }

  async function handleRedo() {
    if (isReadOnly()) return showToast('閲覧モード中のため操作できません', 'error');
    const cmd = history.popRedo();
    if (!cmd) return;
    const curPage = getActivePage();
    if (cmd.pageId !== curPage?.pageId) {
      const idx = pages.findIndex((p) => p.pageId === cmd.pageId);
      if (idx >= 0) await loadPage(idx);
    }

    if (cmd.type === 'add_stroke') {
      await storage.strokes.saveStroke(cmd.stroke);
      strokes = [...strokes, cmd.stroke].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    } else if (cmd.type === 'delete_strokes') {
      await storage.strokes.deleteStrokesBatch(cmd.strokes.map((s) => s.strokeId));
      const delSet = new Set(cmd.strokes.map((s) => s.strokeId));
      strokes = strokes.filter((s) => !delSet.has(s.strokeId));
    }
    renderTopbar();
    scheduleRender({ committed: true });
  }

  async function eraseAtLogicalPoint(logicalPt) {
    const toolState = getState().toolState;
    const radius = (toolState.eraserRadius || 14) / Math.max(0.4, Math.min(2, view.scale));
    const hits = [];
    for (const s of strokes) {
      if (erasedInDrag.has(s.strokeId)) continue;
      // ロック・非表示レイヤーは誤消去防止
      const layer = (notebook?.layerGroups || []).find((l) => l.layerId === s.layerId);
      if (layer && (!layer.visible || layer.locked)) continue;
      if (hitTestPackedStroke(s.samples, s.baseWidth, s.kind, logicalPt, radius)) {
        hits.push(s);
      }
    }
    if (hits.length > 0) {
      for (const h of hits) erasedInDrag.set(h.strokeId, h);
      const delSet = new Set(hits.map((h) => h.strokeId));
      strokes = strokes.filter((s) => !delSet.has(s.strokeId));
      scheduleRender({ committed: true });
    }
  }

  function renderTopbar() {
    clearEl(topbar);
    if (!notebook) return;

    const titleInput = el('input', {
      className: 'editor-title-input',
      value: notebook.title,
      disabled: isReadOnly(),
      'aria-label': 'ノートタイトル',
      onInput: (e) => {
        const val = e.target.value;
        clearTimeout(pendingTitleTimer);
        pendingTitleTimer = setTimeout(async () => {
          notebook = await storage.notebooks.updateNotebook(notebook.notebookId, { title: val });
          await recordDataMutation(1);
        }, 450);
      },
    });

    topbar.appendChild(
      el(
        'div',
        { className: 'topbar-group' },
        el('button', { className: 'icon-btn', title: 'ライブラリへ戻る', onClick: onBack }, icon('back', 20)),
        titleInput
      )
    );

    topbar.appendChild(
      el(
        'div',
        { className: 'topbar-group' },
        el(
          'div',
          { className: 'page-nav-pill' },
          el('button', {
            className: 'icon-btn',
            style: { width: '30px', height: '30px' },
            title: '前のページ',
            disabled: activePageIndex <= 0,
            onClick: () => loadPage(activePageIndex - 1, { fit: false }),
          }, icon('chevronLeft', 16)),
          el('span', { className: 'page-nav-label', text: `${activePageIndex + 1} / ${pages.length}` }),
          el('button', {
            className: 'icon-btn',
            style: { width: '30px', height: '30px' },
            title: '次のページ',
            disabled: activePageIndex >= pages.length - 1,
            onClick: () => loadPage(activePageIndex + 1, { fit: false }),
          }, icon('chevronRight', 16))
        )
      )
    );

    topbar.appendChild(
      el(
        'div',
        { className: 'topbar-group' },
        el('button', {
          className: 'icon-btn',
          title: '元に戻す (Ctrl+Z)',
          disabled: !history.canUndo() || isReadOnly(),
          onClick: handleUndo,
        }, icon('undo', 19)),
        el('button', {
          className: 'icon-btn',
          title: 'やり直す (Ctrl+Y)',
          disabled: !history.canRedo() || isReadOnly(),
          onClick: handleRedo,
        }, icon('redo', 19)),
        el('button', {
          className: 'icon-btn',
          title: 'ページ全体を画面に合わせる (Ctrl+0)',
          onClick: () => fitCurrentPage('contain'),
        }, icon('fit', 18)),
        el('button', {
          className: `icon-btn ${openDrawer === 'pages' ? 'is-active' : ''}`,
          title: 'ページ管理',
          onClick: () => {
            openDrawer = openDrawer === 'pages' ? null : 'pages';
            renderTopbar();
            renderDrawer();
          },
        }, icon('pages', 18)),
        el('button', {
          className: 'icon-btn',
          title: '設定',
          onClick: onOpenSettings,
        }, icon('settings', 18))
      )
    );
  }

  function renderDock() {
    clearEl(dock);
    workspace.setAttribute('data-dock', getState().settings.toolbarAnchor || 'left');
    const ts = getState().toolState;

    const toolBtn = (id, label, iconName) =>
      el('button', {
        className: `icon-btn ${ts.tool === id ? 'is-active' : ''}`,
        title: label,
        onClick: () => {
          setState((s) => ({ toolState: { ...s.toolState, tool: id } }));
          renderDock();
        },
      }, icon(iconName, 20));

    dock.appendChild(toolBtn('pan', '手のひら／移動 (V)', 'hand'));
    dock.appendChild(toolBtn('ballpoint', 'ボールペン (P)', 'pen'));
    dock.appendChild(toolBtn('fountain', '万年筆', 'fountain'));
    dock.appendChild(toolBtn('pencil', '鉛筆', 'pencil'));
    dock.appendChild(toolBtn('highlighter', '蛍光ペン (H)', 'highlighter'));
    dock.appendChild(toolBtn('eraser', 'ストローク消しゴム (E)', 'eraser'));

    dock.appendChild(el('div', { className: 'dock-sep' }));

    for (const color of COLOR_SWATCHES) {
      dock.appendChild(
        el('button', {
          className: `color-swatch ${ts.color === color ? 'is-selected' : ''}`,
          style: { background: color },
          title: color,
          onClick: () => {
            setState((s) => ({ toolState: { ...s.toolState, color } }));
            renderDock();
          },
        })
      );
    }

    dock.appendChild(el('div', { className: 'dock-sep' }));

    for (const w of WIDTH_PRESETS) {
      const dotSize = Math.round(4 + w * 1.9);
      dock.appendChild(
        el(
          'button',
          {
            className: `width-dot-btn ${ts.width === w ? 'is-active' : ''}`,
            title: `太さ ${w}`,
            onClick: () => {
              setState((s) => ({ toolState: { ...s.toolState, width: w } }));
              renderDock();
            },
          },
          el('span', { className: 'width-dot', style: { width: `${dotSize}px`, height: `${dotSize}px` } })
        )
      );
    }

    dock.appendChild(el('div', { className: 'dock-sep' }));

    // アクティブレイヤー識別バッジ（25層拡張時に誤描画を防ぐ常時表示）
    const activeLayer = getActiveLayer();
    dock.appendChild(
      el(
        'button',
        {
          className: `layer-mini-badge ${openDrawer === 'layers' ? 'is-active' : ''}`,
          title: `レイヤー: ${activeLayer?.name || ''}（クリックで一覧）`,
          onClick: () => {
            openDrawer = openDrawer === 'layers' ? null : 'layers';
            renderTopbar();
            renderDock();
            renderDrawer();
          },
        },
        el('span', { text: (activeLayer?.name || '層').slice(0, 2) }),
        el('span', { className: 'layer-mini-dot', style: { background: activeLayer?.colorTag || '#2563eb' } })
      )
    );
  }

  function renderDrawer() {
    clearEl(drawerSlot);
    if (!openDrawer) return;

    if (openDrawer === 'layers') {
      const layers = [...(notebook?.layerGroups || [])].sort((a, b) => (b.order ?? 0) - (a.order ?? 0));
      const drawer = el(
        'aside',
        { className: 'editor-drawer' },
        el(
          'div',
          { className: 'editor-drawer-head' },
          el('span', { text: `レイヤー (${layers.length} / 25)` }),
          el('button', {
            className: 'icon-btn',
            onClick: () => {
              openDrawer = null;
              renderDock();
              renderDrawer();
            },
          }, icon('x', 18))
        ),
        el(
          'div',
          { className: 'editor-drawer-body' },
          el('div', {
            style: { fontSize: '11.5px', color: 'var(--text-soft)', padding: '0 2px 4px' },
            text: 'Phase 1では基本3層（表示・ロック切替）に対応。Phase 2で最大25層の自由追加・並替・3層キャッシュ合成を解放します。',
          }),
          layers.map((l) =>
            el(
              'div',
              {
                className: `drawer-item ${l.layerId === activeLayerId ? 'is-active' : ''}`,
                onClick: () => {
                  activeLayerId = l.layerId;
                  renderDock();
                  renderDrawer();
                  updateHud();
                },
              },
              el('span', { className: 'layer-color-bar', style: { background: l.colorTag } }),
              el('span', { className: 'drawer-item-title', text: l.name }),
              el(
                'button',
                {
                  className: 'icon-btn',
                  style: { width: '30px', height: '30px' },
                  title: l.visible ? '非表示にする' : '表示する',
                  onClick: async (e) => {
                    e.stopPropagation();
                    if (isReadOnly()) return;
                    const nextGroups = notebook.layerGroups.map((g) =>
                      g.layerId === l.layerId ? { ...g, visible: !g.visible } : g
                    );
                    notebook = await storage.notebooks.updateNotebook(notebook.notebookId, { layerGroups: nextGroups });
                    renderDrawer();
                    scheduleRender({ committed: true });
                  },
                },
                icon(l.visible ? 'eye' : 'eyeOff', 16)
              ),
              el(
                'button',
                {
                  className: 'icon-btn',
                  style: { width: '30px', height: '30px' },
                  title: l.locked ? 'ロック解除' : 'ロック',
                  onClick: async (e) => {
                    e.stopPropagation();
                    if (isReadOnly()) return;
                    const nextGroups = notebook.layerGroups.map((g) =>
                      g.layerId === l.layerId ? { ...g, locked: !g.locked } : g
                    );
                    notebook = await storage.notebooks.updateNotebook(notebook.notebookId, { layerGroups: nextGroups });
                    renderDrawer();
                  },
                },
                icon(l.locked ? 'lock' : 'unlock', 15)
              )
            )
          )
        )
      );
      drawerSlot.appendChild(drawer);
      return;
    }

    if (openDrawer === 'pages') {
      const templateSel = el(
        'select',
        { className: 'select' },
        TEMPLATES.map((t) => el('option', { value: t.id, selected: t.id === notebook.defaultTemplate, text: t.label }))
      );

      const drawer = el(
        'aside',
        { className: 'editor-drawer' },
        el(
          'div',
          { className: 'editor-drawer-head' },
          el('span', { text: `ページ (${pages.length})` }),
          el('button', {
            className: 'icon-btn',
            onClick: () => {
              openDrawer = null;
              renderTopbar();
              renderDrawer();
            },
          }, icon('x', 18))
        ),
        el(
          'div',
          { className: 'editor-drawer-body' },
          el(
            'div',
            { style: { display: 'flex', gap: '6px' } },
            templateSel,
            el(
              'button',
              {
                className: 'btn btn--sm btn--primary',
                disabled: isReadOnly(),
                onClick: async () => {
                  const res = await storage.pages.addPage(notebook.notebookId, {
                    template: templateSel.value,
                    afterPageId: getActivePage()?.pageId,
                  });
                  notebook = res.notebook;
                  pages = await storage.pages.listPagesForNotebook(notebook);
                  await recordDataMutation(1);
                  const newIdx = pages.findIndex((p) => p.pageId === res.page.pageId);
                  await loadPage(newIdx >= 0 ? newIdx : pages.length - 1, { fit: true });
                  renderDrawer();
                },
              },
              icon('plus', 14),
              '追加'
            )
          ),
          pages.map((p, idx) =>
            el(
              'div',
              {
                className: `drawer-item ${idx === activePageIndex ? 'is-active' : ''}`,
                onClick: () => loadPage(idx, { fit: false }),
              },
              el('span', { className: 'drawer-item-title', text: `p.${idx + 1} ${p.pdfAssetId ? '(PDF)' : `(${p.template})`}` }),
              el(
                'button',
                {
                  className: 'icon-btn',
                  style: { width: '26px', height: '26px' },
                  disabled: idx === 0 || isReadOnly(),
                  title: '上へ',
                  onClick: async (e) => {
                    e.stopPropagation();
                    notebook = await storage.pages.movePage(notebook.notebookId, p.pageId, -1);
                    pages = await storage.pages.listPagesForNotebook(notebook);
                    if (idx === activePageIndex) activePageIndex -= 1;
                    else if (idx - 1 === activePageIndex) activePageIndex += 1;
                    renderTopbar();
                    renderDrawer();
                  },
                },
                icon('arrowUp', 14)
              ),
              el(
                'button',
                {
                  className: 'icon-btn',
                  style: { width: '26px', height: '26px' },
                  disabled: idx === pages.length - 1 || isReadOnly(),
                  title: '下へ',
                  onClick: async (e) => {
                    e.stopPropagation();
                    notebook = await storage.pages.movePage(notebook.notebookId, p.pageId, 1);
                    pages = await storage.pages.listPagesForNotebook(notebook);
                    if (idx === activePageIndex) activePageIndex += 1;
                    else if (idx + 1 === activePageIndex) activePageIndex -= 1;
                    renderTopbar();
                    renderDrawer();
                  },
                },
                icon('arrowDown', 14)
              ),
              el(
                'button',
                {
                  className: 'icon-btn',
                  style: { width: '26px', height: '26px' },
                  disabled: isReadOnly(),
                  title: '複製',
                  onClick: async (e) => {
                    e.stopPropagation();
                    const res = await storage.pages.duplicatePage(notebook.notebookId, p.pageId);
                    notebook = res.notebook;
                    pages = await storage.pages.listPagesForNotebook(notebook);
                    await recordDataMutation(1);
                    renderTopbar();
                    renderDrawer();
                    showToast('ページを複製しました', 'success');
                  },
                },
                icon('copy', 13)
              ),
              el(
                'button',
                {
                  className: 'icon-btn',
                  style: { width: '26px', height: '26px', color: 'var(--danger)' },
                  disabled: pages.length <= 1 || isReadOnly(),
                  title: '削除',
                  onClick: async (e) => {
                    e.stopPropagation();
                    const ok = await confirmDialog({
                      title: 'ページ削除',
                      message: `p.${idx + 1} を削除しますか？（この操作は元に戻せません）`,
                      confirmLabel: '削除',
                      danger: true,
                    });
                    if (!ok) return;
                    notebook = await storage.pages.deletePage(notebook.notebookId, p.pageId);
                    pages = await storage.pages.listPagesForNotebook(notebook);
                    activePageIndex = Math.min(activePageIndex, pages.length - 1);
                    await recordDataMutation(1);
                    await loadPage(activePageIndex, { fit: false });
                    renderDrawer();
                  },
                },
                icon('trash', 13)
              )
            )
          )
        )
      );
      drawerSlot.appendChild(drawer);
    }
  }

  // 入力ルーター（ペン・タッチ・マウス分離）
  const detachPointer = attachPointerRouter(stage, {
    getTool: () => getState().toolState.tool,
    getPalmCooldownMs: () => getState().settings.palmCooldownMs ?? 220,

    onStrokeStart: (pt) => {
      const page = getActivePage();
      if (!page) return;
      const tool = getState().toolState.tool;
      if (tool === 'pan') return;
      if (isReadOnly()) {
        showToast('別タブ編集中のため閲覧モードです', 'error');
        return;
      }

      if (tool === 'eraser') {
        erasedInDrag.clear();
        const lpt = clampToPage(screenToLogical(pt, view), page);
        eraseAtLogicalPoint(lpt);
        return;
      }

      const layer = getActiveLayer();
      if (!layer || !layer.visible || layer.locked) {
        showToast(`「${layer?.name || '現在層'}」はロック中または非表示のため書けません`, 'error');
        return;
      }

      const ts = getState().toolState;
      const lpt = clampToPage(screenToLogical(pt, view), page);
      currentStroke = {
        strokeId: uid('st'),
        pageId: page.pageId,
        layerId: layer.layerId,
        kind: tool,
        color: ts.color,
        baseWidth: ts.width,
        opacity: tool === 'highlighter' ? 0.34 : tool === 'pencil' ? 0.72 : 1,
        createdAt: Date.now(),
      };
      currentPoints = [{ x: lpt.x, y: lpt.y, pressure: pt.pressure, t: pt.t }];
      scheduleRender({ live: true });
    },

    onStrokeMove: (samples) => {
      const page = getActivePage();
      if (!page) return;
      const tool = getState().toolState.tool;
      if (tool === 'eraser') {
        if (isReadOnly()) return;
        for (const s of samples) {
          eraseAtLogicalPoint(clampToPage(screenToLogical(s, view), page));
        }
        return;
      }
      if (!currentStroke) return;
      for (const s of samples) {
        const lpt = clampToPage(screenToLogical(s, view), page);
        currentPoints.push({ x: lpt.x, y: lpt.y, pressure: s.pressure, t: s.t });
      }
      scheduleRender({ live: true });
    },

    onStrokeCancel: () => {
      currentStroke = null;
      currentPoints = [];
      erasedInDrag.clear();
      scheduleRender({ live: true });
    },

    onStrokeEnd: async () => {
      const tool = getState().toolState.tool;
      if (tool === 'eraser') {
        if (erasedInDrag.size > 0) {
          const list = [...erasedInDrag.values()];
          const page = getActivePage();
          erasedInDrag.clear();
          const ids = list.map((s) => s.strokeId);
          await storage.journal.appendJournalEntry({
            notebookId: notebook.notebookId,
            pageId: page.pageId,
            op: 'delete_strokes',
            ids,
          });
          await storage.strokes.deleteStrokesBatch(ids);
          history.push({
            type: 'delete_strokes',
            pageId: page.pageId,
            strokes: list,
            byteCost: list.reduce((sum, s) => sum + estimateStrokeBytes(s), 0),
          });
          await recordDataMutation(1);
          renderTopbar();
        }
        return;
      }

      if (!currentStroke || currentPoints.length === 0) return;
      const packed = packSamples(currentPoints);
      const saved = {
        ...currentStroke,
        samples: packed,
        bbox: computePackedBBox(packed, currentStroke.baseWidth * 2 + 2),
      };
      currentStroke = null;
      currentPoints = [];

      strokes.push(saved);
      scheduleRender({ committed: true, live: true });

      await storage.journal.appendJournalEntry({
        notebookId: notebook.notebookId,
        pageId: saved.pageId,
        op: 'add_stroke',
        strokeId: saved.strokeId,
      });
      await storage.strokes.saveStroke(saved);
      history.push({
        type: 'add_stroke',
        pageId: saved.pageId,
        stroke: saved,
        byteCost: estimateStrokeBytes(saved),
      });
      await recordDataMutation(1);
      renderTopbar();
    },

    onPinch: ({ factor, mid, dx, dy }) => {
      const next = zoomAroundPoint(view, mid, view.scale * factor);
      view = { scale: next.scale, offsetX: next.offsetX + dx, offsetY: next.offsetY + dy };
      scheduleRender({ committed: true, live: true });
    },

    onPan: ({ dx, dy }) => {
      view = { ...view, offsetX: view.offsetX + dx, offsetY: view.offsetY + dy };
      scheduleRender({ committed: true, live: true });
    },
  });

  // キーボードルーター（Ctrl基準・IME保護）
  const detachKeyboard = attachKeyboardRouter({
    getModifierKey: () => getState().settings.modifierKey || 'ctrl',
    onUndo: handleUndo,
    onRedo: handleRedo,
    onFitPage: () => fitCurrentPage('contain'),
    onPrevPage: () => {
      if (activePageIndex > 0) loadPage(activePageIndex - 1, { fit: false });
    },
    onNextPage: () => {
      if (activePageIndex < pages.length - 1) loadPage(activePageIndex + 1, { fit: false });
    },
    onSelectTool: (tool) => {
      setState((s) => ({ toolState: { ...s.toolState, tool } }));
      renderDock();
    },
    onEscape: () => {
      if (openDrawer) {
        openDrawer = null;
        renderTopbar();
        renderDock();
        renderDrawer();
        return true;
      }
      return false;
    },
  });

  // Split View・回転時の画面中央維持
  const resizeObserver = new ResizeObserver((entries) => {
    const entry = entries[0];
    if (!entry) return;
    const { width, height } = entry.contentRect;
    if (width < 10 || height < 10) return;
    const resized = renderer.resize(width, height);
    if (!resized) return;
    if (lastStageW > 0 && lastStageH > 0) {
      view = preserveCenterOnResize(view, lastStageW, lastStageH, width, height);
    } else if (getActivePage()) {
      view = fitPageToViewport(getActivePage(), width, height, { padding: 26 });
    }
    lastStageW = width;
    lastStageH = height;
    scheduleRender({ committed: true, live: true });
  });
  resizeObserver.observe(stage);

  const onVisualViewportResize = () => {
    const rect = stage.getBoundingClientRect();
    if (rect.width > 10 && rect.height > 10 && lastStageW > 0) {
      renderer.resize(rect.width, rect.height);
      view = preserveCenterOnResize(view, lastStageW, lastStageH, rect.width, rect.height);
      lastStageW = rect.width;
      lastStageH = rect.height;
      scheduleRender({ committed: true, live: true });
    }
  };
  window.visualViewport?.addEventListener('resize', onVisualViewportResize);

  const unregisterFlush = registerFlushHandler(async () => {
    if (pendingTitleTimer && notebook) {
      clearTimeout(pendingTitleTimer);
      pendingTitleTimer = null;
    }
  });

  // 排他ロック取得（同一ノートの2窓同時編集衝突防止）
  tabLock.acquire(notebookId, (conflict) => {
    setState({ tabReadOnlyConflict: conflict });
    renderTopbar();
    renderDrawer();
    updateHud();
  });
  onRegisterForceTakeover?.(() => {
    tabLock.forceTakeover();
    setState({ tabReadOnlyConflict: false });
    renderTopbar();
    renderDrawer();
    updateHud();
    showToast('このタブで編集権を取得しました', 'success');
  });

  // 初期データ読込
  (async () => {
    notebook = await storage.notebooks.getNotebook(notebookId);
    if (!notebook) {
      showToast('指定されたノートが見つかりませんでした', 'error');
      onBack();
      return;
    }
    const editableLayer = (notebook.layerGroups || []).find((l) => !l.locked && l.role !== 'underlay');
    if (editableLayer) activeLayerId = editableLayer.layerId;
    pages = await storage.pages.listPagesForNotebook(notebook);
    await loadPage(0, { fit: true });
  })();

  return {
    destroy() {
      if (rafId !== null) cancelAnimationFrame(rafId);
      clearTimeout(pendingTitleTimer);
      unregisterFlush();
      detachPointer();
      detachKeyboard();
      resizeObserver.disconnect();
      window.visualViewport?.removeEventListener('resize', onVisualViewportResize);
      tabLock.release();
      setState({ tabReadOnlyConflict: false });
      renderer.destroy();
      shell.remove();
    },
  };
}
