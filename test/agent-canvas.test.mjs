import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasRevision, canvasNodePayload, editAgentCanvas, summarizeCanvas } from '../lib/agent-canvas.ts';
import { BrowserBridge } from '../agent/core.mjs';
import { LocalService } from '../agent/service.mjs';

const empty = () => ({ projectId: 'p1', nodes: [], edges: [] });
const asset = { id: 'a1', projectId: 'p1', type: 'image', name: 'reference' };
const edit = (canvas, operation, data) => editAgentCanvas(canvas, { projectId: 'p1', operation, ...data });
function scene() {
  let c = edit(empty(), 'create', { nodeId: 'ref', kind: 'assets', asset, position: { x: 0, y: 0 } });
  c = edit(c, 'create', { nodeId: 'image', kind: 'imageGen', prompt: '绘制 @图片1', parameters: { model: 'm1' }, position: { x: 450, y: 0 } });
  return edit(c, 'connect', { source: 'ref', target: 'image' });
}
test('node operations preserve existing content and references compile from real edges', async () => {
  const c = scene();
  const before = await canvasRevision(c);
  const next = edit(c, 'update', { nodeId: 'image', title: '镜头一', position: { x: 500, y: 300 } });
  assert.deepEqual(c.nodes[1].position, { x: 450, y: 0 });
  assert.deepEqual(next.edges, c.edges);
  assert.notEqual(await canvasRevision(next), before);
  assert.deepEqual(canvasNodePayload(next, 'image').parameters.referenceImageAssetIds, ['a1']);
  assert.equal(canvasNodePayload(next, 'image').prompt, '绘制 @图片1');
  assert.equal(summarizeCanvas(next).nodes[1].references[0].alias, '图片1');
  assert.equal(await canvasRevision({ ...c, nodes: c.nodes.map(n => ({ ...n, selected: true, measured: { width: 300 } })) }), before);
});
test('rejects cross-project nodes, arbitrary parameters, cycles and missing references', () => {
  const c = scene();
  assert.throws(() => editAgentCanvas(c, { projectId: 'other', operation: 'update', nodeId: 'image' }));
  assert.throws(() => edit(c, 'create', { nodeId: 'bad', kind: 'assets', asset: { ...asset, projectId: 'other' } }));
  assert.throws(() => edit(c, 'update', { nodeId: 'image', parameters: { outputAssetId: 'arbitrary' } }));
  const noRef = edit(c, 'connect', { source: 'ref', target: 'image', disconnect: true });
  assert.throws(() => canvasNodePayload(noRef, 'image'), /没有连接/);
  let video = edit(c, 'create', { nodeId: 'video', kind: 'videoGen', parameters: { model: 'v1' } });
  video = edit(video, 'connect', { source: 'image', target: 'video' });
  assert.throws(() => edit(video, 'connect', { source: 'video', target: 'image' }), /循环/);
});
test('claim compares draft payload, locks node, and result stays on same node with stale-result guard', () => {
  const c = scene(); const payload = canvasNodePayload(c, 'image');
  const claim = { nodeId: 'image', requestId: 'req1', claimToken: JSON.stringify(payload), payload };
  assert.throws(() => edit(edit(c, 'update', { nodeId: 'image', prompt: 'changed' }), 'claim', claim), /已改变/);
  const locked = edit(c, 'claim', claim);
  assert.throws(() => edit(locked, 'update', { nodeId: 'image', prompt: 'overwrite' }), /不能改写/);
  assert.throws(() => edit(locked, 'connect', { source: 'ref', target: 'image', disconnect: true }), /不能修改/);
  const job = { id: 'j1', projectId: 'p1', type: 'image', status: 'succeeded', outputAssetId: 'output1', outputAsset: { type: 'image', url: 'http://example.test/output' } };
  const done = edit(locked, 'result', { nodeId: 'image', requestId: 'req1', job });
  assert.equal(done.nodes.length, 2); assert.equal(done.nodes[1].data.outputAssetId, 'output1');
  assert.equal(done.nodes[1].data.agentPending, false); assert.deepEqual(done.edges, c.edges);
  assert.throws(() => edit(done, 'result', { nodeId: 'image', requestId: 'old', job }), /旧结果/);
  const unknown = edit(locked, 'result', { nodeId: 'image', requestId: 'req1', state: 'unknown', error: 'timeout' });
  assert.equal(unknown.nodes[1].data.agentPending, true);
});
test('generated image connects as first frame of video', () => {
  const c = scene(); c.nodes[1].data.outputAssetId = 'generated1';
  let next = edit(c, 'create', { nodeId: 'video', kind: 'videoGen', prompt: '@图片1 缓慢转身', parameters: { model: 'v1', videoMode: 'first_frame' } });
  next = edit(next, 'connect', { source: 'image', target: 'video' });
  const payload = canvasNodePayload(next, 'video');
  assert.equal(payload.type, 'video'); assert.equal(payload.parameters.firstFrameAssetId, 'generated1');
});
test('canvas commands route only to the pinned tab and specified project', async () => {
  const b = new BrowserBridge(); b.poll('tab1', 'p1'); b.poll('tab2', 'p1'); b.poll('tab3', 'p2');
  const init = { method: 'POST', body: JSON.stringify({ canvasId: 'default' }) };
  assert.throws(() => b.request('/local-canvas/p3', init), /指定项目/);
  const pending = b.request('/local-canvas/p1', init);
  assert.deepEqual(b.poll('tab3', 'p2'), []); assert.deepEqual(b.poll('tab2', 'p1'), []);
  const [cmd] = b.poll('tab1', 'p1'); b.complete('tab1', { id: cmd.id, ok: true, data: 'ok' });
  assert.equal(await pending, 'ok');
});
test('node service validates, claims, submits once and writes successful result to original node', async () => {
  let canvas = scene(); let posts = 0;
  const records = new Map();
  const store = { get: async k => records.get(k) || null, put: async (k,v) => { records.set(k,v); return v; }, list: async () => [], init: async () => {} };
  const bridge = { connected: true, hasCanvas: () => true, request: async (path, init) => {
    if (path === '/local-canvas/p1') {
      const cmd = JSON.parse(init.body);
      if (cmd.operation === 'prepare') { const payload = canvasNodePayload(canvas, cmd.nodeId); return { payload, revision: await canvasRevision(canvas), claimToken: JSON.stringify(payload), canvasId: cmd.canvasId }; }
      canvas = editAgentCanvas(canvas, cmd); return { applied: true };
    }
    if (path === '/projects') return [{ id: 'p1' }];
    if (path === '/generation/models') return { image: [{ id: 'm1', sizeOptions: ['2K'], ratioOptions: ['1:1'] }] };
    if (path === '/projects/p1/assets/a1') return asset;
    if (path === '/projects/p1/generation-jobs') { posts++; assert.equal(canvas.nodes[1].data.agentPending, true); return { id: 'j1', projectId: 'p1', type: 'image', status: 'succeeded', outputAssetId: 'out1' }; }
    throw new Error(`unexpected ${path}`);
  } };
  const service = new LocalService(store, bridge);
  const input = { projectId: 'p1', canvasId: 'default', nodeId: 'image', requestId: 'req1', confirmPaid: true, expectedRevision: await canvasRevision(canvas) };
  const job = await service.generateNode(input); assert.equal(job.state, 'submitted');
  await service.syncNodes(); assert.equal(canvas.nodes[1].data.outputAssetId, 'out1'); assert.equal(canvas.nodes.length, 2);
  await service.generateNode(input); assert.equal(posts, 1);
  await assert.rejects(service.generateNode({ ...input, requestId: 'req2', expectedRevision: 'stale' }), /画布已改变/);
  assert.equal(posts, 1);
});
