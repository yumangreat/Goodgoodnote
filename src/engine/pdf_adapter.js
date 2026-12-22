import { TileBudgetCache, estimateCanvasBytes } from './tile_budget.js';
import { normalizeRotation } from './coords.js';

/**
 * 参考書クラス（200〜400p・50〜150MB超）対応の遅延PDFアダプタ。
 * ./vendor/pdfjs/pdf.mjs (+ pdf.worker.mjs) が配置されている場合に自動有効化する。
 * 未配置でもアプリは停止せず、基本PDF検証・保存・再紐づけ・プレースホルダー表示で安全動作。
 */
let pdfjsLibPromise = null;
let pdfjsStatus = 'unchecked'; // 'unchecked' | 'available' | 'missing'

const pageBitmapCache = new TileBudgetCache(48 * 1024 * 1024, (entry) => {
  if (entry && entry.bitmap && typeof entry.bitmap.close === 'function') {
    entry.bitmap.close();
  }
});

const openDocCache = new Map(); // assetId -> pdfDocument

export async function probePdfEngine() {
  if (pdfjsLibPromise) return pdfjsLibPromise;
  pdfjsLibPromise = (async () => {
    try {
      const mod = await import('../../vendor/pdfjs/pdf.mjs');
      if (mod && mod.getDocument) {
        if (mod.GlobalWorkerOptions && !mod.GlobalWorkerOptions.workerSrc) {
          mod.GlobalWorkerOptions.workerSrc = new URL('../../vendor/pdfjs/pdf.worker.mjs', import.meta.url).href;
        }
        pdfjsStatus = 'available';
        return mod;
      }
      pdfjsStatus = 'missing';
      return null;
    } catch (_) {
      pdfjsStatus = 'missing';
      return null;
    }
  })();
  return pdfjsLibPromise;
}

export function getPdfEngineStatus() {
  return pdfjsStatus;
}

/**
 * PDFヘッダ検証＋未配置時用の軽量メタ解析（ページ数推定）
 */
export async function inspectPdfBlob(blob) {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const head = new TextDecoder('ascii').decode(bytes.subarray(0, 8));
  if (!head.startsWith('%PDF-')) {
    throw new Error('有効なPDFファイルではありません（ヘッダ不一致）。');
  }

  const lib = await probePdfEngine();
  if (lib) {
    const loadingTask = lib.getDocument({ data: bytes.slice() });
    const doc = await loadingTask.promise;
    const pagesMeta = [];
    const count = doc.numPages;
    for (let i = 1; i <= count; i++) {
      const p = await doc.getPage(i);
      const vp = p.getViewport({ scale: 1 });
      const rot = normalizeRotation(p.rotate || 0);
      // PDF標準 72dpi -> 論理 96dpi 相当に統一
      const factor = 96 / 72;
      pagesMeta.push({
        pdfPageIndex: i - 1,
        width: Math.round(vp.width * factor),
        height: Math.round(vp.height * factor),
        rotation: rot,
        cropOffset: { x: 0, y: 0 },
      });
    }
    await doc.destroy();
    return { engineUsed: 'pdfjs', pageCount: count, pagesMeta };
  }

  // フォールバック: 非圧縮テキスト上の /Type /Page 出現数を軽く推定（最低1）
  const textSample = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 4 * 1024 * 1024)));
  const matches = textSample.match(/\/Type\s*\/Page(?![sA-Za-z])/g);
  const estCount = Math.max(1, matches ? matches.length : 1);
  const pagesMeta = Array.from({ length: estCount }, (_, idx) => ({
    pdfPageIndex: idx,
    width: 794,
    height: 1123,
    rotation: 0,
    cropOffset: { x: 0, y: 0 },
  }));
  return { engineUsed: 'fallback', pageCount: estCount, pagesMeta };
}

export async function renderPdfPageUnderlay(asset, pdfPageIndex, targetScale = 1.5) {
  if (!asset || !asset.blob) {
    return { status: 'missing_blob', bitmap: null };
  }
  const lib = await probePdfEngine();
  if (!lib) {
    return { status: 'no_engine', bitmap: null };
  }

  const bucketScale = Math.max(1, Math.min(3, Math.ceil(targetScale * 2) / 2));
  const cacheKey = `${asset.assetId}#p${pdfPageIndex}@${bucketScale}`;
  const cached = pageBitmapCache.get(cacheKey);
  if (cached) return { status: 'ready', bitmap: cached.bitmap };

  let doc = openDocCache.get(asset.assetId);
  if (!doc) {
    const data = new Uint8Array(await asset.blob.arrayBuffer());
    doc = await lib.getDocument({ data }).promise;
    openDocCache.set(asset.assetId, doc);
  }

  const page = await doc.getPage(pdfPageIndex + 1);
  const viewport = page.getViewport({ scale: bucketScale * (96 / 72) });
  const off = document.createElement('canvas');
  off.width = Math.max(1, Math.floor(viewport.width));
  off.height = Math.max(1, Math.floor(viewport.height));
  const ctx = off.getContext('2d');
  await page.render({ canvasContext: ctx, viewport }).promise;

  const bitmap = typeof createImageBitmap === 'function' ? await createImageBitmap(off) : off;
  pageBitmapCache.set(cacheKey, { bitmap }, estimateCanvasBytes(off.width, off.height), asset.assetId);
  return { status: 'ready', bitmap };
}

export function clearPdfCaches() {
  pageBitmapCache.clear();
  for (const doc of openDocCache.values()) {
    try { doc.destroy(); } catch (_) {}
  }
  openDocCache.clear();
}
