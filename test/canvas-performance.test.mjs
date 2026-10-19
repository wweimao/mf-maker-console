import test from 'node:test';
import assert from 'node:assert/strict';
import { createDisplayNodeProjector, createCanvasHistory, historyDocument, compactHistorySnapshot, restoreHistoryNodes, stepCanvasHistory } from '../lib/canvas-performance.ts';
import { readCanvasForReconcile } from '../lib/canvas-reconcile.ts';
import { canvasSyncDecision } from '../agent/canvas-document.mjs';
import { createNodeInputReader, getNodeInputs } from '../lib/canvas-graph.ts';
import { createMediaVisibilityRegistry } from '../lib/media-visibility.ts';
import { serializeCanvas } from '../agent/canvas-document.mjs';

const scene = (count = 1000) => ({ projectId: 'p', nodes: Array.from({ length: count }, (_, i) => ({ id: `n${i}`, position: { x: i * 400, y: 0 }, data: { kind: 'imageGen', title: `图${i}`, projectId: 'p', outputAssetId: `a${i}`, prompt: 'test' } })), edges: Array.from({ length: count - 1 }, (_, i) => ({ id: `e${i}`, source: `n${i}`, target: `n${i + 1}` })) });
test('single-node progress update reuses all other 999 display nodes and upstream reference data', () => {
  const canvas = scene(); const project = createDisplayNodeProjector(); const decorate = () => ({ hideNodeEditor: false });
  const before = project(canvas.nodes, canvas.edges, 'p', decorate);
  const changed = canvas.nodes.map((n, i) => i === 500 ? { ...n, data: { ...n.data, progress: 20 } } : n);
  const after = project(changed, canvas.edges, 'p', decorate);
  assert.equal(after.filter((n, i) => n !== before[i]).length, 1);
  assert.equal(after[500].data.assets, before[500].data.assets);
  const moved = [...changed]; moved[500] = { ...moved[500], position: { x: 0, y: 0 } };
  assert.equal(project(moved, canvas.edges, 'p', decorate)[500].data, after[500].data);
});
test('projection propagates changed outputs and text only to actual downstream nodes; handles kind/project changes', () => {
  const canvas = scene(4); canvas.nodes[1].data.kind = 'prompt';
  const project = createDisplayNodeProjector(); const before = project(canvas.nodes, canvas.edges, 'p', () => ({}));
  const changed = [...canvas.nodes]; changed[1] = { ...changed[1], data: { ...changed[1].data, prompt: 'new text' } };
  const after = project(changed, canvas.edges, 'p', () => ({}));
  assert.notEqual(after[2], before[2]); assert.equal(after[3], before[3]);
  assert.equal(after[2].data.inputTexts[0].text, 'new text');
  const assetNode = { ...changed[0], data: { kind: 'assets', title: 'ref', projectId: 'p', assets: [] } };
  project([assetNode], [], 'p', () => ({}));
  assert.doesNotThrow(() => project([canvas.nodes[0]], [], 'p', () => ({})));
  const other = project([{ ...canvas.nodes[0], data: { ...canvas.nodes[0].data, projectId: 'other' } }], [], 'other', () => ({}));
  assert.equal(other[0].data.projectId, 'other');
});
test('indexed reference lookup keeps exact edge order and excludes other-project assets', () => {
  const canvas = scene(5); canvas.nodes[2].data.projectId = 'other';
  canvas.edges = [{ id: 'a', source: 'n3', target: 'n4' }, { id: 'b', source: 'n2', target: 'n4' }, { id: 'c', source: 'n1', target: 'n4' }];
  const read = createNodeInputReader(canvas.nodes, canvas.edges, 'p');
  assert.deepEqual(read('n4').assets.map(a => a.id), ['a3', 'a1']);
  assert.deepEqual(read('n4'), getNodeInputs('n4', canvas.nodes, canvas.edges, 'p'));
});
test('undo retains at most its byte budget and 50 entries, with working undo/redo and full job metadata', () => {
  const canvas = scene(2); canvas.nodes[0].data.jobId = 'job1'; canvas.nodes[0].data.status = 'succeeded';
  const initial = serializeCanvas(canvas); const history = createCanvasHistory(initial, 20000, 3);
  for (let i = 1; i < 10; i++) { canvas.nodes[0].data.prompt = 'edit' + i; history.record(serializeCanvas(canvas), historyDocument(canvas)); }
  assert.equal(history.stats().past, 3); assert(history.stats().retainedBytes <= 20000);
  const previous = history.undo(serializeCanvas(canvas));
  assert.equal(previous.nodes[0].data.prompt, 'edit8'); assert.equal(previous.nodes[0].data.jobId, 'job1');
  assert.equal(history.redo(JSON.stringify(previous)).nodes[0].data.prompt, 'edit9');
  const large = createCanvasHistory(initial, 3000);
  for (let i = 0; i < 20; i++) large.record(JSON.stringify({ nodes: [{ data: { prompt: 'x'.repeat(1000) + i } }], edges: [] }));
  assert(large.stats().retainedBytes <= 3000);
});
test('progress and selection/measurement changes do not consume undo steps; meaningful edits do', () => {
  const canvas = scene(2); const history = createCanvasHistory(serializeCanvas(canvas));
  history.replace(serializeCanvas(canvas), historyDocument(canvas));
  for (let i = 0; i < 30; i++) {
    canvas.nodes[0].selected = Boolean(i % 2); canvas.nodes[0].measured = { width: 300 + i };
    canvas.nodes[0].data.progress = i; canvas.nodes[0].data.status = 'running';
    history.record(serializeCanvas(canvas), historyDocument(canvas));
  }
  assert.equal(history.stats().past, 0);
  canvas.nodes[0].position.x = 600;
  history.record(serializeCanvas(canvas), historyDocument(canvas)); assert.equal(history.stats().past, 1);
});
test('media registry shares one observer, ignores removed targets and releases all listeners', () => {
  let created = 0; let disconnected = 0; let notify; const watched = new Set(); const values = [];
  const watch = createMediaVisibilityRegistry(callback => { created++; notify = callback; return { observe: e => watched.add(e), unobserve: e => watched.delete(e), disconnect: () => disconnected++ }; });
  const a = {}; const b = {}; const stopA = watch(a, v => values.push(['a', v])); const stopB = watch(b, v => values.push(['b', v]));
  assert.equal(created, 1); notify([{ target: a, isIntersecting: true }]); stopA();
  notify([{ target: a, isIntersecting: false }, { target: b, isIntersecting: false }]);
  assert.deepEqual(values, [['a', true], ['b', false]]); stopB(); assert.equal(disconnected, 1); assert.equal(watched.size, 0);
});
test('compact history retains offline media URLs; undo does not roll back newer paid task results', () => {
  const canvas = scene(1); Object.assign(canvas.nodes[0].data, { jobId: 'old', status: 'running', outputUrl: 'https://example.test/original' });
  const saved = JSON.parse(compactHistorySnapshot(canvas));
  assert.equal(saved.nodes[0].data.outputUrl, 'https://example.test/original');
  canvas.nodes[0].data.jobId = 'new'; canvas.nodes[0].data.outputAssetId = 'new-output'; canvas.nodes[0].data.status = 'succeeded';
  const restored = restoreHistoryNodes(saved.nodes, canvas.nodes);
  assert.equal(restored[0].data.jobId, 'new'); assert.equal(restored[0].data.outputAssetId, 'new-output'); assert.equal(restored[0].data.status, 'succeeded');
});
test('undo flushes an edit made before the debounce; immediate editing after undo invalidates redo', () => {
  const canvas = scene(1);
  const history = createCanvasHistory(compactHistorySnapshot(canvas), undefined, undefined, historyDocument(canvas));
  canvas.nodes[0].data.prompt = 'B'; history.record(compactHistorySnapshot(canvas), historyDocument(canvas));
  canvas.nodes[0].data.prompt = 'C'; // Not yet recorded by the delayed React effect.
  const previous = stepCanvasHistory(history, canvas, 'undo');
  assert.equal(previous.nodes[0].data.prompt, 'B');
  previous.nodes[0].data.prompt = 'D'; // New edit before a restoration/debounce effect could run.
  assert.equal(stepCanvasHistory(history, previous, 'redo'), undefined);
  assert.equal(previous.nodes[0].data.prompt, 'D');
  assert.equal(stepCanvasHistory(history, previous, 'undo').nodes[0].data.prompt, 'B');
});
test('undo/redo navigation establishes its baseline immediately, without clearing the redo branch', () => {
  const canvas = scene(1); const original = canvas.nodes[0].data.prompt;
  const history = createCanvasHistory(compactHistorySnapshot(canvas), undefined, undefined, historyDocument(canvas));
  canvas.nodes[0].data.prompt = 'B';
  const previous = stepCanvasHistory(history, canvas, 'undo'); assert.equal(previous.nodes[0].data.prompt, original);
  history.record(compactHistorySnapshot(previous), historyDocument(previous));
  const redo = stepCanvasHistory(history, previous, 'redo'); assert.equal(redo.nodes[0].data.prompt, 'B');
  assert.equal(stepCanvasHistory(history, redo, 'undo').nodes[0].data.prompt, original);
});
test('slow storage reads reconcile against edits made during the request, never a frozen snapshot', async () => {
  const baseline = scene(1); let local = serializeCanvas(baseline);
  const remote = structuredClone(baseline); remote.nodes[0].data.prompt = 'remote edit';
  let finish; const pending = new Promise(resolve => { finish = resolve; });
  const initial = readCanvasForReconcile(() => pending, () => local, () => false);
  const changed = structuredClone(baseline); changed.nodes[0].data.prompt = 'local edit during request'; local = serializeCanvas(changed);
  finish(remote); const result = await initial;
  assert.equal(result.localSnapshot, local);
  assert.equal(canvasSyncDecision(JSON.parse(result.localSnapshot), result.remote, 'r2', 'r1', serializeCanvas(baseline)), 'conflict');
  assert.equal(canvasSyncDecision(baseline, remote, 'r2', 'r1', serializeCanvas(baseline)), 'restore');
  let cancelled = false; const abandoned = readCanvasForReconcile(async () => remote, () => { throw new Error('must not read another canvas'); }, () => cancelled);
  cancelled = true; assert.equal(await abandoned, null);
});
test('a stale media unsubscribe cannot remove a newer observer for the same element', () => {
  let notify; let unobserved = 0; const values = []; const target = {};
  const watch = createMediaVisibilityRegistry(callback => { notify = callback; return { observe: () => {}, unobserve: () => unobserved++, disconnect: () => {} }; });
  const old = watch(target, () => values.push('old')); const current = watch(target, () => values.push('current'));
  old(); notify([{ target, isIntersecting: true }]); assert.deepEqual(values, ['current']); assert.equal(unobserved, 0);
  current(); assert.equal(unobserved, 1);
});
