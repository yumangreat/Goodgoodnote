/**
 * 差分コマンドパターンによる Undo / Redo スタック（バイト予算管理付き）。
 * ページ丸ごと複製を行わないため、25レイヤー・大量ストローク環境でも省メモリ。
 */
export class HistoryStack {
  constructor({ maxBytes = 24 * 1024 * 1024, maxEntries = 120 } = {}) {
    this.maxBytes = maxBytes;
    this.maxEntries = maxEntries;
    this.undoStack = [];
    this.redoStack = [];
    this.usedBytes = 0;
  }

  push(command) {
    const cost = Math.max(64, Number(command.byteCost) || 256);
    const entry = { ...command, byteCost: cost, timestamp: Date.now() };
    this.undoStack.push(entry);
    this.usedBytes += cost;
    // 新規操作が入ったらRedo履歴は解放
    for (const r of this.redoStack) {
      this.usedBytes -= r.byteCost;
    }
    this.redoStack = [];
    this.trim();
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  popUndo() {
    if (!this.canUndo()) return null;
    const entry = this.undoStack.pop();
    this.redoStack.push(entry);
    return entry;
  }

  popRedo() {
    if (!this.canRedo()) return null;
    const entry = this.redoStack.pop();
    this.undoStack.push(entry);
    return entry;
  }

  trim() {
    while (
      this.undoStack.length > 1 &&
      (this.undoStack.length > this.maxEntries || this.usedBytes > this.maxBytes)
    ) {
      const removed = this.undoStack.shift();
      this.usedBytes -= removed.byteCost;
    }
    this.usedBytes = Math.max(0, this.usedBytes);
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this.usedBytes = 0;
  }

  counts() {
    return { undo: this.undoStack.length, redo: this.redoStack.length, usedBytes: this.usedBytes };
  }
}

export function estimateStrokeBytes(stroke) {
  const sampleLen = Array.isArray(stroke?.samples) ? stroke.samples.length : 0;
  return 240 + sampleLen * 8;
}
