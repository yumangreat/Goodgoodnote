import { drawStrokeToContext } from './ink_pipeline.js';
import { getLogicalPageSize } from './coords.js';

/**
 * 2層Canvasレンダラー（確定済み層 + 執筆中ライブインク層）。
 * 120Hz Apple Pencil 入力中は liveInkCanvas のみ描き直し、数千本あっても遅延させない。
 * Phase 2 で belowActive / active / aboveActive の3層合成キャッシュへ拡張可能な設計。
 */
export class TwoLayerCanvasRenderer {
  constructor(stageEl) {
    this.stageEl = stageEl;
    this.committedCanvas = document.createElement('canvas');
    this.committedCanvas.className = 'canvas-layer';
    this.committedCanvas.style.zIndex = '1';

    this.liveCanvas = document.createElement('canvas');
    this.liveCanvas.className = 'canvas-layer';
    this.liveCanvas.style.zIndex = '2';
    this.liveCanvas.style.pointerEvents = 'none';

    stageEl.appendChild(this.committedCanvas);
    stageEl.appendChild(this.liveCanvas);

    this.committedCtx = this.committedCanvas.getContext('2d', { alpha: true });
    this.liveCtx = this.liveCanvas.getContext('2d', { alpha: true });

    this.viewportW = 1;
    this.viewportH = 1;
    this.dpr = 1;
  }

  resize(width, height) {
    const safeW = Math.max(1, Math.floor(width));
    const safeH = Math.max(1, Math.floor(height));
    // iPad WebKit メモリ安全のため DPR 上限を 2.5 に制御
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    if (this.viewportW === safeW && this.viewportH === safeH && this.dpr === dpr) {
      return false;
    }
    this.viewportW = safeW;
    this.viewportH = safeH;
    this.dpr = dpr;

    for (const c of [this.committedCanvas, this.liveCanvas]) {
      c.width = Math.max(1, Math.floor(safeW * dpr));
      c.height = Math.max(1, Math.floor(safeH * dpr));
      c.style.width = `${safeW}px`;
      c.style.height = `${safeH}px`;
    }
    return true;
  }

  renderCommitted({ page, view, layers, strokes, pdfUnderlay = null, paperDarkInvert = false }) {
    const ctx = this.committedCtx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.viewportW, this.viewportH);
    if (!page) return;

    const { width, height } = getLogicalPageSize(page);

    ctx.save();
    ctx.translate(view.offsetX, view.offsetY);
    ctx.scale(view.scale, view.scale);

    // ページ影 & 紙面背景
    ctx.save();
    ctx.shadowColor = paperDarkInvert ? 'rgba(0,0,0,0.55)' : 'rgba(15,23,42,0.18)';
    ctx.shadowBlur = 18 / Math.max(0.5, view.scale);
    ctx.shadowOffsetY = 4 / Math.max(0.5, view.scale);
    ctx.fillStyle = paperDarkInvert ? '#161b26' : (page.paperColor || '#ffffff');
    ctx.fillRect(0, 0, width, height);
    ctx.restore();

    // ページ領域クリップ
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();

    const layerMap = new Map((layers || []).map((l) => [l.layerId, l]));
    const sortedLayers = [...(layers || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    // 下敷き層（PDFまたは用紙テンプレート）
    const underlayVisible = !sortedLayers.some((l) => l.role === 'underlay' && !l.visible);
    if (underlayVisible) {
      if (pdfUnderlay && pdfUnderlay.status === 'ready' && pdfUnderlay.bitmap) {
        if (paperDarkInvert) ctx.filter = 'invert(0.92) hue-rotate(180deg)';
        ctx.drawImage(pdfUnderlay.bitmap, 0, 0, width, height);
        ctx.filter = 'none';
      } else if (page.pdfAssetId) {
        drawPdfPlaceholder(ctx, width, height, page, pdfUnderlay, paperDarkInvert);
      } else {
        drawPaperTemplate(ctx, page.template || 'grid', width, height, paperDarkInvert);
      }
    }

    // ストロークをレイヤー順・Z順に描画
    const byLayer = new Map();
    for (const s of strokes || []) {
      const lid = s.layerId || 'layer_main';
      if (!byLayer.has(lid)) byLayer.set(lid, []);
      byLayer.get(lid).push(s);
    }

    for (const layer of sortedLayers) {
      if (!layer.visible) continue;
      const list = byLayer.get(layer.layerId);
      if (!list || list.length === 0) continue;
      ctx.save();
      ctx.globalAlpha = layer.opacity ?? 1;
      for (const stroke of list) {
        drawStrokeToContext(ctx, stroke, { invertDarkInk: paperDarkInvert });
      }
      ctx.restore();
    }

    // もしレイヤー定義にない孤立layerIdのストロークがあれば救済描画
    for (const [lid, list] of byLayer.entries()) {
      if (layerMap.has(lid)) continue;
      for (const stroke of list) {
        drawStrokeToContext(ctx, stroke, { invertDarkInk: paperDarkInvert });
      }
    }

    ctx.restore();
  }

  renderLiveStroke({ page, view, activeStroke, livePoints, paperDarkInvert = false }) {
    const ctx = this.liveCtx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.viewportW, this.viewportH);
    if (!page || !activeStroke || !livePoints || livePoints.length === 0) return;

    const { width, height } = getLogicalPageSize(page);
    ctx.save();
    ctx.translate(view.offsetX, view.offsetY);
    ctx.scale(view.scale, view.scale);
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
    drawStrokeToContext(ctx, activeStroke, { invertDarkInk: paperDarkInvert, livePoints });
    ctx.restore();
  }

  clearLive() {
    this.liveCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.liveCtx.clearRect(0, 0, this.viewportW, this.viewportH);
  }

  destroy() {
    this.committedCanvas.remove();
    this.liveCanvas.remove();
  }
}

function drawPaperTemplate(ctx, template, w, h, dark) {
  if (template === 'plain') return;
  const lineMajor = dark ? 'rgba(148,163,184,0.22)' : 'rgba(148,163,184,0.34)';
  const lineMinor = dark ? 'rgba(148,163,184,0.12)' : 'rgba(148,163,184,0.20)';
  const marginCol = dark ? 'rgba(248,113,113,0.35)' : 'rgba(239,68,68,0.28)';

  ctx.save();
  if (template === 'grid') {
    const step = 28;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    for (let x = step; x < w; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = step; y < h; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.strokeStyle = lineMinor;
    ctx.stroke();

    // 5マスごとに少し濃い線
    ctx.beginPath();
    for (let x = step * 5; x < w; x += step * 5) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = step * 5; y < h; y += step * 5) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.strokeStyle = lineMajor;
    ctx.stroke();
  } else if (template === 'ruled') {
    const top = 64;
    const step = 32;
    ctx.lineWidth = 1;
    ctx.strokeStyle = lineMajor;
    ctx.beginPath();
    for (let y = top; y < h - 32; y += step) {
      ctx.moveTo(28, y);
      ctx.lineTo(w - 28, y);
    }
    ctx.stroke();
    // ヘッダー二重線
    ctx.strokeStyle = marginCol;
    ctx.beginPath();
    ctx.moveTo(28, top - 16);
    ctx.lineTo(w - 28, top - 16);
    ctx.stroke();
  } else if (template === 'dot') {
    const step = 28;
    ctx.fillStyle = dark ? 'rgba(148,163,184,0.34)' : 'rgba(100,116,139,0.38)';
    for (let y = step; y < h; y += step) {
      for (let x = step; x < w; x += step) {
        ctx.beginPath();
        ctx.arc(x, y, 1.35, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (template === 'cornell') {
    const cueX = Math.round(w * 0.27);
    const headerY = 72;
    const summaryY = h - 148;
    ctx.strokeStyle = lineMinor;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    for (let y = headerY + 30; y < summaryY; y += 30) {
      ctx.moveTo(cueX + 12, y);
      ctx.lineTo(w - 24, y);
    }
    ctx.stroke();

    ctx.strokeStyle = marginCol;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(24, headerY);
    ctx.lineTo(w - 24, headerY);
    ctx.moveTo(cueX, headerY);
    ctx.lineTo(cueX, summaryY);
    ctx.moveTo(24, summaryY);
    ctx.lineTo(w - 24, summaryY);
    ctx.stroke();
  }
  ctx.restore();
}

function drawPdfPlaceholder(ctx, w, h, page, pdfUnderlay, dark) {
  ctx.save();
  ctx.fillStyle = dark ? '#1e293b' : '#f8fafc';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = dark ? '#475569' : '#cbd5e1';
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 6]);
  ctx.strokeRect(24, 24, w - 48, h - 48);
  ctx.setLineDash([]);

  ctx.fillStyle = dark ? '#cbd5e1' : '#334155';
  ctx.textAlign = 'center';
  ctx.font = 'bold 20px -apple-system, sans-serif';
  const pageNum = (page.pdfPageIndex ?? 0) + 1;
  const reason = pdfUnderlay?.status === 'missing_blob'
    ? '元PDFファイルの再紐づけが必要です'
    : pdfUnderlay?.status === 'no_engine'
      ? 'PDFエンジン未配置（vendor/pdfjs/）'
      : 'PDFページを読み込み中…';
  ctx.fillText(`PDF p.${pageNum} — ${reason}`, w * 0.5, h * 0.48);

  ctx.fillStyle = dark ? '#94a3b8' : '#64748b';
  ctx.font = '14px -apple-system, sans-serif';
  const hint = pdfUnderlay?.status === 'missing_blob'
    ? '「設定 → 保存診断・再紐づけ」から元のPDFを選択すると復元されます'
    : pdfUnderlay?.status === 'no_engine'
      ? 'PDFファイルは安全に保存されています。vendor/pdfjs/ に pdf.mjs 等を配置すると描画されます'
      : 'この上への手書き注釈は座標を保持して保存されます';
  ctx.fillText(hint, w * 0.5, h * 0.53);
  ctx.restore();
}
