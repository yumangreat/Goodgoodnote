/**
 * ページ論理座標系（回転正規化済み・左上原点・DPR/ズーム非依存）の単一変換モジュール。
 * 画面描画・当たり判定・PDF/PNG書き出しはすべてこのモジュールを通す。
 */

export function normalizeRotation(deg) {
  const r = ((Number(deg) || 0) % 360 + 360) % 360;
  if (r === 90 || r === 180 || r === 270) return r;
  return 0;
}

/**
 * 回転正規化後の論理ページサイズを返す
 */
export function getLogicalPageSize(page) {
  const w = Number(page?.width) || 794;
  const h = Number(page?.height) || 1123;
  return { width: w, height: h };
}

/**
 * PDF生座標（CropBox適用前・Rotate未補正・左上原点正規化） -> ページ論理座標
 */
export function pdfRawToLogical(pt, rawW, rawH, rotation = 0, cropOffset = { x: 0, y: 0 }) {
  const rot = normalizeRotation(rotation);
  const rx = pt.x - (cropOffset.x || 0);
  const ry = pt.y - (cropOffset.y || 0);
  if (rot === 90) return { x: rawH - ry, y: rx };
  if (rot === 180) return { x: rawW - rx, y: rawH - ry };
  if (rot === 270) return { x: ry, y: rawW - rx };
  return { x: rx, y: ry };
}

/**
 * ページ論理座標 -> PDF生座標（pdfRawToLogical の厳密逆変換）
 */
export function logicalToPdfRaw(pt, rawW, rawH, rotation = 0, cropOffset = { x: 0, y: 0 }) {
  const rot = normalizeRotation(rotation);
  let rx = pt.x;
  let ry = pt.y;
  if (rot === 90) {
    rx = pt.y;
    ry = rawH - pt.x;
  } else if (rot === 180) {
    rx = rawW - pt.x;
    ry = rawH - pt.y;
  } else if (rot === 270) {
    rx = rawW - pt.y;
    ry = pt.x;
  }
  return { x: rx + (cropOffset.x || 0), y: ry + (cropOffset.y || 0) };
}

/**
 * ページ論理座標 -> 画面CSS座標
 * view: { scale, offsetX, offsetY } (offsetX/Yはビューポート左上からページ左上までのCSS px)
 */
export function logicalToScreen(pt, view) {
  return {
    x: pt.x * view.scale + view.offsetX,
    y: pt.y * view.scale + view.offsetY,
  };
}

/**
 * 画面CSS座標 -> ページ論理座標
 */
export function screenToLogical(pt, view) {
  const safeScale = view.scale || 1;
  return {
    x: (pt.x - view.offsetX) / safeScale,
    y: (pt.y - view.offsetY) / safeScale,
  };
}

export function clampToPage(pt, page) {
  const { width, height } = getLogicalPageSize(page);
  return {
    x: Math.max(0, Math.min(width, pt.x)),
    y: Math.max(0, Math.min(height, pt.y)),
  };
}

export function clampScale(scale, minScale = 0.25, maxScale = 6.0) {
  return Math.max(minScale, Math.min(maxScale, scale));
}

/**
 * ページ全体をビューポートに収める（または幅合わせ）初期viewを計算
 */
export function fitPageToViewport(page, viewportW, viewportH, { padding = 28, mode = 'contain' } = {}) {
  const { width, height } = getLogicalPageSize(page);
  const availW = Math.max(40, viewportW - padding * 2);
  const availH = Math.max(40, viewportH - padding * 2);
  const scaleX = availW / width;
  const scaleY = availH / height;
  const scale = clampScale(mode === 'width' ? scaleX : Math.min(scaleX, scaleY));
  const offsetX = (viewportW - width * scale) * 0.5;
  const offsetY = mode === 'width' && height * scale > viewportH - padding * 2
    ? padding
    : (viewportH - height * scale) * 0.5;
  return { scale, offsetX, offsetY };
}

/**
 * 画面中心の論理点を維持しつつ、任意点(anchorScreen)基準でズーム
 */
export function zoomAroundPoint(view, anchorScreen, nextScale, minScale = 0.25, maxScale = 6.0) {
  const clamped = clampScale(nextScale, minScale, maxScale);
  const logical = screenToLogical(anchorScreen, view);
  return {
    scale: clamped,
    offsetX: anchorScreen.x - logical.x * clamped,
    offsetY: anchorScreen.y - logical.y * clamped,
  };
}

/**
 * 縦横回転・Split View幅変更時に「画面中央に見えていた論理座標」を維持する
 */
export function preserveCenterOnResize(view, prevW, prevH, nextW, nextH) {
  if (!prevW || !prevH || !nextW || !nextH) return { ...view };
  const centerLogical = screenToLogical({ x: prevW * 0.5, y: prevH * 0.5 }, view);
  return {
    scale: view.scale,
    offsetX: nextW * 0.5 - centerLogical.x * view.scale,
    offsetY: nextH * 0.5 - centerLogical.y * view.scale,
  };
}

export function rectsIntersect(a, b) {
  return !(
    a.maxX < b.minX ||
    a.minX > b.maxX ||
    a.maxY < b.minY ||
    a.minY > b.maxY
  );
}
