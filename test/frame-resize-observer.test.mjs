import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { FrameResizeObserver } from '../lib/frame-resize-observer.ts';
import { canvasResizePlugin } from '../lib/canvas-resize-plugin.ts';

function harness(t) {
  const previous = { ResizeObserver: globalThis.ResizeObserver, requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame };
  const frames = new Map();
  const natives = [];
  let id = 0;
  class NativeObserver {
    constructor(callback) { this.callback = callback; this.targets = new Map(); natives.push(this); }
    observe(target, options) { this.targets.set(target, options); }
    unobserve(target) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); }
  }
  Object.assign(globalThis, {
    ResizeObserver: NativeObserver,
    requestAnimationFrame: (callback) => { frames.set(++id, callback); return id; },
    cancelAnimationFrame: (handle) => frames.delete(handle),
  });
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; } });
  return { natives, frames, tick() { const batch = [...frames.values()]; frames.clear(); batch.forEach((callback) => callback()); } };
}

test('native notification never runs layout callbacks synchronously; latest entries coalesce per target', (t) => {
  const h = harness(t);
  const delivered = [];
  const observer = new FrameResizeObserver((entries, instance) => delivered.push({ entries, instance }));
  const a = {}, b = {};
  observer.observe(a, { box: 'border-box' }); observer.observe(b);
  assert.deepEqual(h.natives[0].targets.get(a), { box: 'border-box' });
  h.natives[0].callback([{ target: a, size: 10 }]);
  h.natives[0].callback([{ target: a, size: 20 }, { target: b, size: 30 }]);
  assert.equal(delivered.length, 0);
  assert.equal(h.frames.size, 1);
  h.tick();
  assert.deepEqual(delivered[0].entries, [{ target: a, size: 20 }, { target: b, size: 30 }]);
  assert.equal(delivered[0].instance, observer);
  assert.equal(h.frames.size, 0);
});

test('unobserve and disconnect discard stale notifications; reuse after disconnect still works', (t) => {
  const h = harness(t);
  const delivered = [];
  const observer = new FrameResizeObserver((entries) => delivered.push(entries));
  const a = {}, b = {};
  observer.observe(a); observer.observe(b);
  h.natives[0].callback([{ target: a }, { target: b }]);
  observer.unobserve(a);
  h.tick();
  assert.deepEqual(delivered, [[{ target: b }]]);
  h.natives[0].callback([{ target: b }]);
  observer.disconnect();
  assert.equal(h.frames.size, 0);
  h.natives[0].callback([{ target: b }]);
  h.tick();
  assert.equal(delivered.length, 1);
  observer.observe(a);
  h.natives[0].callback([{ target: a }]);
  h.tick();
  assert.equal(delivered.length, 2);
});

test('induced resize notifications run in the following frame, not recursively; callback errors remain visible', (t) => {
  const h = harness(t);
  const target = {};
  let calls = 0;
  const observer = new FrameResizeObserver(() => {
    calls++;
    if (calls === 1) h.natives[0].callback([{ target }]);
    else throw new Error('real application error');
  });
  observer.observe(target);
  h.natives[0].callback([{ target }]);
  h.tick();
  assert.equal(calls, 1);
  assert.equal(h.frames.size, 1);
  assert.throws(() => h.tick(), /real application error/);
});

test('build adapter covers both installed XYFlow entrypoints and skips every unrelated module', async () => {
  const plugin = canvasResizePlugin();
  for (const extension of ['js', 'mjs']) {
    const url = new URL(`../node_modules/@xyflow/react/dist/esm/index.${extension}`, import.meta.url);
    const source = await readFile(url, 'utf8');
    const result = plugin.transform(source, url.pathname);
    assert.equal((result.code.match(/new CanvasResizeObserver\(/g) ?? []).length, 2);
    assert.equal(result.code.includes('new ResizeObserver('), false);
    assert.match(result.code, /frame-resize-observer\.ts/);
  }
  assert.equal(plugin.transform('new ResizeObserver(callback)', '/some/other/module.js'), null);
  assert.throws(() => plugin.transform('new ResizeObserver(callback)', '/node_modules/@xyflow/react/dist/esm/index.js'), /已变化/);
  assert.deepEqual(plugin.config().optimizeDeps.exclude, ['@xyflow/react']);
  assert.ok(plugin.config().optimizeDeps.include.includes('use-sync-external-store/shim/with-selector.js'));
  assert.ok(plugin.config().optimizeDeps.needsInterop.includes('use-sync-external-store/shim/with-selector.js'));
});
