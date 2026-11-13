import test from 'node:test';
import assert from 'node:assert/strict';
import { backgroundCanvasSnapshot, createCanvasCommandQueue } from '../lib/canvas-reconcile.ts';
import { serializeCanvas } from '../agent/canvas-document.mjs';
import { BrowserBridge } from '../agent/core.mjs';
import { LocalService } from '../agent/service.mjs';

const scene = (prompt = 'base', projectId = 'p1') => ({ projectId, nodes: [{ id: 'same-node', position: { x: 0, y: 0 }, data: { kind: 'prompt', title: 'text', prompt } }], edges: [] });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

test('background reads use newer MinIO when local is only an old acknowledged cache, without changing either document', () => {
  const base = scene(); const updated = scene('new remote result');
  const remote = { revision: 'r2', canvas: updated }; const raw = JSON.stringify(base);
  assert.equal(backgroundCanvasSnapshot(remote, raw, 'r1', serializeCanvas(base)), updated);
  assert.equal(raw, JSON.stringify(base)); assert.equal(remote.canvas.nodes[0].data.prompt, 'new remote result');
  assert.equal(backgroundCanvasSnapshot(remote, null, null, null), updated);
});

test('background reads preserve unsaved local-only work, but never discard divergent edits or malformed/cross-project caches', () => {
  const base = scene(); const local = scene('unsaved');
  assert.equal(backgroundCanvasSnapshot({ revision: 'r1', canvas: base }, JSON.stringify(local), 'r1', serializeCanvas(base)).nodes[0].data.prompt, 'unsaved');
  assert.equal(backgroundCanvasSnapshot({ revision: 'r2', canvas: base }, JSON.stringify(local), 'r1', serializeCanvas(base)).nodes[0].data.prompt, 'unsaved');
  assert.throws(() => backgroundCanvasSnapshot({ revision: 'r2', canvas: scene('other edit') }, JSON.stringify(local), 'r1', serializeCanvas(base)), /均有未合并修改/);
  assert.throws(() => backgroundCanvasSnapshot({ revision: 'r2', canvas: scene('other edit') }, JSON.stringify(local), null, null), /均有未合并修改/);
  assert.throws(() => backgroundCanvasSnapshot({ revision: 'r1', canvas: base }, '{', null, null), /无法读取/);
  assert.throws(() => backgroundCanvasSnapshot({ revision: 'r1', canvas: base }, JSON.stringify(scene('x', 'p2')), 'r1', null), /归属/);
});

test('commands queue per project and canvas; a slow or rejected command never blocks a different target', async () => {
  const enqueue = createCanvasCommandQueue(); const hold = deferred(); const seen = [];
  const a = enqueue('p1', 'c1', async () => { seen.push('a'); await hold.promise; throw new Error('old conflict'); });
  const rejection = assert.rejects(a, /old conflict/);
  const b = enqueue('p1', 'c1', async () => { seen.push('b'); });
  await Promise.all([enqueue('p1', 'c2', async () => seen.push('c')), enqueue('p2', 'c1', async () => seen.push('d'))]);
  assert(seen.includes('c') && seen.includes('d')); assert(!seen.includes('b'));
  hold.resolve(); await rejection; await b; assert(seen.indexOf('b') > seen.indexOf('a'));
});

test('bridge prefers the tab viewing the exact canvas, then handles unopened projects on a capable tab, never replaying claimed work', async () => {
  const bridge = new BrowserBridge();
  bridge.poll('background', 'p1', 'c1', true);
  bridge.poll('foreground', 'p2', 'c2', true);
  const request = (projectId, canvasId) => bridge.request(`/local-canvas/${projectId}`, { method: 'POST', body: JSON.stringify({ projectId, canvasId, operation: 'read' }) });
  const pending = request('p2', 'c2');
  assert.deepEqual(bridge.poll('background', 'p1', 'c1', true), []);
  const [cmd] = bridge.poll('foreground', 'p2', 'c2', true); assert(cmd);
  bridge.complete('foreground', { id: cmd.id, ok: true, data: 'p2/c2' }); assert.equal(await pending, 'p2/c2');
  const other = request('p3', 'c3'); assert(bridge.hasCanvas('p3'));
  const [background] = bridge.poll('background', 'p1', 'c1', true); assert(background);
  bridge.poll('newtab', 'p3', 'c3', true); // Exact target appeared after claim: no replay.
  assert.deepEqual(bridge.poll('newtab', 'p3', 'c3', true), []);
  bridge.complete('newtab', { id: background.id, ok: true, data: 'wrong' }); assert(bridge.commands.has(background.id));
  bridge.complete('background', { id: background.id, ok: true, data: 'p3/c3' }); assert.equal(await other, 'p3/c3');
});

test('bridge isolates multiple canvases within one project and legacy clients cannot claim a different project', async () => {
  const bridge = new BrowserBridge(); bridge.poll('one', 'p1', 'c1'); bridge.poll('two', 'p1', 'c2');
  assert.throws(() => bridge.request('/local-canvas/p2', { body: JSON.stringify({ canvasId: 'c2' }) }), /指定项目/);
  const requests = ['c1', 'c2'].map(canvasId => bridge.request('/local-canvas/p1', { body: JSON.stringify({ canvasId }) }));
  const [two] = bridge.poll('two', 'p1', 'c2'); const [one] = bridge.poll('one', 'p1', 'c1');
  assert.equal(JSON.parse(two.init.body).canvasId, 'c2'); assert.equal(JSON.parse(one.init.body).canvasId, 'c1');
  bridge.complete('one', { id: one.id, ok: true, data: 'c1' }); bridge.complete('two', { id: two.id, ok: true, data: 'c2' });
  assert.deepEqual(await Promise.all(requests), ['c1', 'c2']);
});

test('gateway serializes the same target across agents but dispatches different projects and canvases concurrently', async () => {
  const hold = deferred(); const seen = [];
  const service = new LocalService({}, { request: async (_path, init) => {
    const cmd = JSON.parse(init.body); seen.push(cmd.requestId);
    if (cmd.requestId === 'a') await hold.promise;
    return cmd.canvasId;
  } });
  const a = service.canvasCommand('p1', 'update', { canvasId: 'c1', requestId: 'a' });
  const b = service.canvasCommand('p1', 'update', { canvasId: 'c1', requestId: 'b' });
  await Promise.all([service.canvasCommand('p1', 'read', { canvasId: 'c2' }), service.canvasCommand('p2', 'read', { canvasId: 'c1' })]);
  assert(!seen.includes('b')); hold.resolve(); await Promise.all([a, b]); assert(seen.indexOf('b') > seen.indexOf('a')); assert.equal(service.locks.size, 0);
});

test('node tools reject implicit shared targets before any read, mutation or paid submission', async () => {
  let calls = 0; const service = new LocalService({ get: async () => { calls++; return null; } }, { request: async () => { calls++; } });
  for (const name of ['canvas_get', 'canvas_read', 'canvas_create_node', 'canvas_update_node', 'canvas_connect', 'canvas_generate']) {
    await assert.rejects(service.tool(name, { projectId: 'p1', nodeId: 'n1', requestId: 'r1', expectedRevision: 'r1', confirmPaid: true }), /明确提供 canvasId/);
  }
  assert.equal(calls, 0);
});

test('one slow result target does not stop updates for a different project', async () => {
  const hold = deferred(); const seen = [];
  const service = new LocalService({}, { hasCanvas: () => true, request: async (_path, init) => { const cmd = JSON.parse(init.body); if (cmd.projectId === 'p1') await hold.promise; seen.push(cmd.projectId); } });
  service.nodeUpdates.set('a', { projectId: 'p1', canvasId: 'c1' }); service.nodeUpdates.set('b', { projectId: 'p2', canvasId: 'c2' });
  const pending = service.syncNodes();
  await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(seen, ['p2']);
  hold.resolve(); await pending; assert.equal(service.nodeUpdates.size, 0);
});
