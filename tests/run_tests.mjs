import assert from 'node:assert/strict';
import {
  pdfRawToLogical,
  logicalToPdfRaw,
  logicalToScreen,
  screenToLogical,
  fitPageToViewport,
  preserveCenterOnResize,
  zoomAroundPoint,
} from '../src/engine/coords.js';
import { TileBudgetCache } from '../src/engine/tile_budget.js';
import { packSamples, unpackSamples, computePackedBBox, hitTestPackedStroke } from '../src/engine/ink_pipeline.js';
import { HistoryStack } from '../src/engine/history_stack.js';
import { buildZipBytes, parseZipBytes } from '../src/storage/mini_zip.js';
import { wouldCreateFolderCycle, buildFolderPath } from '../src/storage/repo_folders.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test('coords: pdfRawToLogical <-> logicalToPdfRaw round-trip across 0/90/180/270 + cropOffset', () => {
  const pt = { x: 142.5, y: 318.25 };
  const crop = { x: 12, y: 24 };
  for (const rot of [0, 90, 180, 270]) {
    const logical = pdfRawToLogical(pt, 600, 800, rot, crop);
    const back = logicalToPdfRaw(logical, 600, 800, rot, crop);
    assert.ok(Math.abs(back.x - pt.x) < 1e-6, `rot ${rot} x mismatch`);
    assert.ok(Math.abs(back.y - pt.y) < 1e-6, `rot ${rot} y mismatch`);
  }
});

test('coords: logicalToScreen <-> screenToLogical & zoomAroundPoint anchor stability', () => {
  const view = { scale: 1.4, offsetX: 80, offsetY: 40 };
  const logical = { x: 250, y: 400 };
  const screen = logicalToScreen(logical, view);
  const back = screenToLogical(screen, view);
  assert.ok(Math.abs(back.x - logical.x) < 1e-6);
  assert.ok(Math.abs(back.y - logical.y) < 1e-6);

  const anchor = { x: 300, y: 220 };
  const beforeLogical = screenToLogical(anchor, view);
  const zoomed = zoomAroundPoint(view, anchor, 2.2);
  const afterLogical = screenToLogical(anchor, zoomed);
  assert.ok(Math.abs(beforeLogical.x - afterLogical.x) < 1e-6);
  assert.ok(Math.abs(beforeLogical.y - afterLogical.y) < 1e-6);
});

test('coords: preserveCenterOnResize keeps logical center during Split View resize', () => {
  const page = { width: 794, height: 1123 };
  const initView = fitPageToViewport(page, 1024, 720, { padding: 20 });
  const before = screenToLogical({ x: 512, y: 360 }, initView);
  const resized = preserveCenterOnResize(initView, 1024, 720, 512, 720);
  const after = screenToLogical({ x: 256, y: 360 }, resized);
  assert.ok(Math.abs(before.x - after.x) < 1e-6);
  assert.ok(Math.abs(before.y - after.y) < 1e-6);
});

test('TileBudgetCache: evicts least recently used bytes first', () => {
  const evicted = [];
  const cache = new TileBudgetCache(100, (_, key) => evicted.push(key));
  cache.set('a', {}, 40);
  cache.set('b', {}, 40);
  cache.get('a'); // touch 'a' so 'b' becomes LRU
  cache.set('c', {}, 40); // triggers eviction -> 'b' should be evicted
  assert.equal(cache.has('b'), false);
  assert.equal(cache.has('a'), true);
  assert.equal(cache.has('c'), true);
  assert.deepEqual(evicted, ['b']);
});

test('ink_pipeline: pack/unpack round-trip, bbox and eraser hitTest', () => {
  const raw = [
    { x: 10, y: 20, pressure: 0.4, t: 100 },
    { x: 60, y: 20, pressure: 0.7, t: 120 },
  ];
  const packed = packSamples(raw);
  const unpacked = unpackSamples(packed);
  assert.equal(unpacked.length, 2);
  assert.equal(unpacked[1].x, 60);
  assert.equal(unpacked[1].t - unpacked[0].t, 20);
  const bbox = computePackedBBox(packed, 2);
  assert.equal(bbox.minX, 8);
  assert.equal(bbox.maxX, 62);
  assert.equal(hitTestPackedStroke(packed, 3, 'ballpoint', { x: 35, y: 24 }, 8), true);
  assert.equal(hitTestPackedStroke(packed, 3, 'ballpoint', { x: 35, y: 120 }, 8), false);
});

test('HistoryStack: undo/redo flow and byte cap', () => {
  const h = new HistoryStack({ maxBytes: 500, maxEntries: 10 });
  h.push({ id: 1, byteCost: 200 });
  h.push({ id: 2, byteCost: 200 });
  h.push({ id: 3, byteCost: 200 }); // evicts id:1
  assert.equal(h.counts().undo, 2);
  assert.equal(h.popUndo().id, 3);
  assert.equal(h.popRedo().id, 3);
});

test('mini_zip: UTF-8 filenames and binary payload round-trip with CRC verification', () => {
  const enc = new TextEncoder();
  const dec = new TextDecoder('utf-8');
  const entries = [
    { name: 'manifest.json', data: enc.encode('{"ok":true}') },
    { name: 'data/日本語テスト.txt', data: enc.encode('電磁気学ノート') },
  ];
  const zipBytes = buildZipBytes(entries);
  const parsed = parseZipBytes(zipBytes);
  assert.equal(dec.decode(parsed.get('manifest.json')), '{"ok":true}');
  assert.equal(dec.decode(parsed.get('data/日本語テスト.txt')), '電磁気学ノート');
});

test('repo_folders: cycle detection & breadcrumb path', () => {
  const folders = [
    { folderId: 'a', name: 'A', parentId: null },
    { folderId: 'b', name: 'B', parentId: 'a' },
    { folderId: 'c', name: 'C', parentId: 'b' },
  ];
  assert.equal(wouldCreateFolderCycle(folders, 'a', 'c'), true);
  assert.equal(wouldCreateFolderCycle(folders, 'a', 'a'), true);
  assert.equal(wouldCreateFolderCycle(folders, 'c', 'a'), false);
  assert.deepEqual(buildFolderPath(folders, 'c').map((f) => f.name), ['A', 'B', 'C']);
});

console.log(`\nAll ${passed} tests passed.`);
