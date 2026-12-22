/**
 * タイル／サーフェスキャッシュを「枚数」ではなく「推定メモリ予算（bytes）」で管理するLRUキャッシュ。
 * iPad Safari の Canvas GPU メモリ超過による白画面・強制リロードを防止する。
 */
export class TileBudgetCache {
  /**
   * maxBytes: 既定 96MB 相当（高DPR iPad向け安全マージン）
   */
  constructor(maxBytes = 96 * 1024 * 1024, onEvict = null) {
    this.maxBytes = maxBytes;
    this.onEvict = onEvict;
    this.entries = new Map(); // key -> { value, bytes, protectedGroup, lastAccess }
    this.usedBytes = 0;
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    // LRU更新: 末尾へ移動
    this.entries.delete(key);
    entry.lastAccess = Date.now();
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key, value, bytes, protectedGroup = null) {
    const safeBytes = Math.max(0, Number(bytes) || 0);
    if (this.entries.has(key)) {
      this.usedBytes -= this.entries.get(key).bytes;
      this.entries.delete(key);
    }
    this.entries.set(key, {
      value,
      bytes: safeBytes,
      protectedGroup,
      lastAccess: Date.now(),
    });
    this.usedBytes += safeBytes;
    this.evictIfNeeded();
  }

  has(key) {
    return this.entries.has(key);
  }

  delete(key) {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.entries.delete(key);
    this.usedBytes -= entry.bytes;
    if (this.onEvict) this.onEvict(entry.value, key);
    return true;
  }

  deleteByPrefix(prefix) {
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) {
        this.delete(key);
      }
    }
  }

  evictIfNeeded(protectedActiveGroup = null) {
    if (this.usedBytes <= this.maxBytes) return 0;
    let evicted = 0;
    // 第1パス: 非アクティブグループから古い順に破棄
    for (const [key, entry] of [...this.entries.entries()]) {
      if (this.usedBytes <= this.maxBytes) break;
      if (protectedActiveGroup && entry.protectedGroup === protectedActiveGroup) continue;
      this.delete(key);
      evicted += 1;
    }
    // 第2パス: それでも予算超過なら最古の保護項目も破棄してメモリ死を防ぐ
    for (const [key] of [...this.entries.entries()]) {
      if (this.usedBytes <= this.maxBytes) break;
      this.delete(key);
      evicted += 1;
    }
    return evicted;
  }

  clear() {
    for (const key of [...this.entries.keys()]) {
      this.delete(key);
    }
    this.usedBytes = 0;
  }

  stats() {
    return {
      count: this.entries.size,
      usedBytes: this.usedBytes,
      maxBytes: this.maxBytes,
    };
  }
}

export function estimateCanvasBytes(widthPx, heightPx) {
  return Math.max(0, Math.ceil(widthPx) * Math.ceil(heightPx) * 4);
}
