/**
 * ペン入力のサンプルパック/アンパック・外接矩形・描画ロジック（純JS計算部分）。
 * samples はメモリ・JSON容量・GC圧迫を抑えるフラット配列: [x, y, pressure, timeDelta, ...]
 * Phase 2 で 2段階角保持スムージングおよび図形自動清書(Hold-to-snap)をここへ拡張する。
 */

export const STRIDE = 4; // x, y, pressure, dt

export function packSamples(points) {
  const out = new Array(points.length * STRIDE);
  let prevT = points.length > 0 ? (points[0].t || 0) : 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const base = i * STRIDE;
    out[base] = round2(p.x);
    out[base + 1] = round2(p.y);
    out[base + 2] = round3(clamp01(p.pressure ?? 0.5));
    const curT = p.t ?? prevT;
    out[base + 3] = Math.max(0, Math.round(curT - prevT));
    prevT = curT;
  }
  return out;
}

export function unpackSamples(packed) {
  if (!Array.isArray(packed) || packed.length === 0) return [];
  const count = Math.floor(packed.length / STRIDE);
  const pts = new Array(count);
  let t = 0;
  for (let i = 0; i < count; i++) {
    const base = i * STRIDE;
    t += packed[base + 3] || 0;
    pts[i] = {
      x: packed[base],
      y: packed[base + 1],
      pressure: packed[base + 2],
      t,
    };
  }
  return pts;
}

export function computeBBox(points, pad = 2) {
  if (!points || points.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    minX: round2(minX - pad),
    minY: round2(minY - pad),
    maxX: round2(maxX + pad),
    maxY: round2(maxY + pad),
  };
}

export function computePackedBBox(packed, pad = 2) {
  if (!Array.isArray(packed) || packed.length < STRIDE) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < packed.length; i += STRIDE) {
    const x = packed[i];
    const y = packed[i + 1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return {
    minX: round2(minX - pad),
    minY: round2(minY - pad),
    maxX: round2(maxX + pad),
    maxY: round2(maxY + pad),
  };
}

/**
 * ツール別の筆圧・速度幅計算
 */
export function getStrokeSegmentWidth(kind, baseWidth, pressure, speed = 0) {
  const p = clamp01(pressure ?? 0.5);
  if (kind === 'highlighter') {
    return baseWidth * 4.2;
  }
  if (kind === 'ballpoint') {
    return baseWidth * (0.72 + p * 0.52);
  }
  if (kind === 'fountain') {
    const speedFactor = Math.max(0.75, 1.15 - Math.min(speed, 1.6) * 0.24);
    return baseWidth * (0.35 + Math.pow(p, 1.15) * 1.35) * speedFactor;
  }
  if (kind === 'pencil') {
    return baseWidth * (0.58 + p * 0.78);
  }
  return baseWidth;
}

/**
 * 消しゴム当たり判定（ストロークの線分と消去ポイントとの最短距離）
 */
export function hitTestPackedStroke(packed, baseWidth, kind, pt, radius = 10) {
  if (!Array.isArray(packed) || packed.length < STRIDE) return false;
  const effectiveHalf = getStrokeSegmentWidth(kind, baseWidth, 0.6) * 0.5;
  const threshold = radius + effectiveHalf;
  const threshSq = threshold * threshold;

  const count = Math.floor(packed.length / STRIDE);
  if (count === 1) {
    const dx = pt.x - packed[0];
    const dy = pt.y - packed[1];
    return dx * dx + dy * dy <= threshSq;
  }

  for (let i = 0; i < count - 1; i++) {
    const ax = packed[i * STRIDE];
    const ay = packed[i * STRIDE + 1];
    const bx = packed[(i + 1) * STRIDE];
    const by = packed[(i + 1) * STRIDE + 1];
    if (distToSegmentSq(pt.x, pt.y, ax, ay, bx, by) <= threshSq) {
      return true;
    }
  }
  return false;
}

/**
 * Canvas 2D コンテキストへ1ストロークを描画（ビュー変換適用済みの論理座標前提）
 */
export function drawStrokeToContext(ctx, stroke, { invertDarkInk = false, livePoints = null } = {}) {
  const pts = livePoints || unpackSamples(stroke.samples);
  if (!pts || pts.length === 0) return;

  const kind = stroke.kind || 'ballpoint';
  const baseWidth = Number(stroke.baseWidth) || 2.4;
  let color = stroke.color || '#0f172a';
  if (invertDarkInk && kind !== 'highlighter' && isVeryDarkHex(color)) {
    color = '#f1f5f9';
  }

  ctx.save();
  ctx.lineCap = kind === 'highlighter' ? 'butt' : 'round';
  ctx.lineJoin = 'round';
  if (kind === 'highlighter') {
    ctx.globalCompositeOperation = invertDarkInk ? 'screen' : 'multiply';
    ctx.globalAlpha = stroke.opacity ?? 0.34;
  } else if (kind === 'pencil') {
    ctx.globalAlpha = stroke.opacity ?? 0.72;
  } else {
    ctx.globalAlpha = stroke.opacity ?? 1;
  }

  ctx.strokeStyle = color;
  ctx.fillStyle = color;

  if (pts.length === 1) {
    const p = pts[0];
    const r = Math.max(0.6, getStrokeSegmentWidth(kind, baseWidth, p.pressure) * 0.5);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // 蛍光ペンは一括パスで重ねムラを防止
  if (kind === 'highlighter') {
    ctx.beginPath();
    ctx.lineWidth = getStrokeSegmentWidth(kind, baseWidth, 0.5);
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) * 0.5;
      const my = (pts[i].y + pts[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // 筆圧・速度を反映した滑らかな区間曲線描画
  let prevMidX = pts[0].x;
  let prevMidY = pts[0].y;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    const midX = i === pts.length - 1 ? cur.x : (prev.x + cur.x) * 0.5;
    const midY = i === pts.length - 1 ? cur.y : (prev.y + cur.y) * 0.5;
    const dx = cur.x - prev.x;
    const dy = cur.y - prev.y;
    const dt = Math.max(1, (cur.t || 0) - (prev.t || 0));
    const speed = Math.hypot(dx, dy) / dt;
    const pressure = (prev.pressure + cur.pressure) * 0.5;

    ctx.beginPath();
    ctx.lineWidth = Math.max(0.5, getStrokeSegmentWidth(kind, baseWidth, pressure, speed));
    ctx.moveTo(prevMidX, prevMidY);
    ctx.quadraticCurveTo(prev.x, prev.y, midX, midY);
    ctx.stroke();

    prevMidX = midX;
    prevMidY = midY;
  }
  ctx.restore();
}

function clamp01(v) {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0.5));
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function distToSegmentSq(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-6) {
    const dx = px - ax;
    const dy = py - ay;
    return dx * dx + dy * dy;
  }
  let t = ((px - ax) * abx + (py - ay) * aby) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + abx * t;
  const cy = ay + aby * t;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy;
}

function isVeryDarkHex(hex) {
  if (typeof hex !== 'string' || !hex.startsWith('#') || (hex.length !== 7 && hex.length !== 4)) return false;
  const full = hex.length === 4
    ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
    : hex;
  const r = parseInt(full.slice(1, 3), 16);
  const g = parseInt(full.slice(3, 5), 16);
  const b = parseInt(full.slice(5, 7), 16);
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  return lum < 55;
}
