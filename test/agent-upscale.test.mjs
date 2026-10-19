import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasNodePayload, canvasRevision, editAgentCanvas } from '../lib/agent-canvas.ts';
import { hydrateAgentUpscale } from '../lib/agent-upscale.ts';
import { upscaleModels } from '../lib/video-upscale.ts';
import { validateGeneration } from '../agent/core.mjs';
import { LocalService } from '../agent/service.mjs';

const source = { id: 'v1', projectId: 'p1', type: 'video', name: '源视频' };
const metadata = { assetId: 'v1', width: 1280, height: 720, duration: 5 };
const edit = (canvas, operation, data) => editAgentCanvas(canvas, { projectId: 'p1', operation, ...data });
function scene() {
  let canvas = { projectId: 'p1', canvasId: 'canvas2', nodes: [], edges: [] };
  canvas = edit(canvas, 'create', { nodeId: 'source', kind: 'assets', asset: source });
  canvas = edit(canvas, 'create', { nodeId: 'upscale', kind: 'videoUpscale' });
  return edit(canvas, 'connect', { source: 'source', target: 'upscale' });
}
const ready = async canvas => hydrateAgentUpscale(canvas, 'upscale', async () => metadata);
const read = async path => {
  if (path === '/projects') return [{ id: 'p1' }];
  if (path === '/generation/models') return { videoSuperResolution: upscaleModels.map(id => ({ id })) };
  if (path === '/projects/p1/assets/v1') return source;
  throw new Error(`unexpected ${path}`);
};
class Store {
  records = new Map();
  async init() {}
  async list(prefix) { return [...this.records.keys()].filter(k => k.startsWith(prefix)); }
  async get(key) { return structuredClone(this.records.get(key) ?? null); }
  async put(key, data) { this.records.set(key, structuredClone(data)); return data; }
}

test('agent creates and edits upscale nodes with safe defaults and no generation', async () => {
  const canvas = scene(); const data = canvas.nodes[1].data;
  assert.equal(data.title, 'Agent 视频超分'); assert.equal(data.model, upscaleModels[0]);
  assert.equal(data.outputFps, 30); assert.equal(data.ratio, 'source');
  const changed = edit(canvas, 'update', { nodeId: 'upscale', parameters: { outputResolution: '1080p', outputFps: 60, outputBitrate: 'high', cropX: 70, upscaleZoom: 20 } });
  assert.equal(changed.nodes[1].data.outputResolution, '1080p');
  assert.equal(data.outputResolution, '720p');
  assert.throws(() => edit(canvas, 'update', { nodeId: 'upscale', parameters: { upscaleSourceMetadata: metadata } }), /不支持/);
  assert.throws(() => edit(canvas, 'update', { nodeId: 'upscale', parameters: { sourceVideoAssetId: 'other' } }), /不支持/);
  assert.throws(() => edit(canvas, 'update', { nodeId: 'upscale', parameters: { videoMode: 'first_frame' } }), /不支持/);
  const image = edit(canvas, 'create', { nodeId: 'image', kind: 'imageGen' });
  assert.throws(() => edit(image, 'update', { nodeId: 'image', parameters: { outputFps: 60 } }), /不支持/);
});

test('metadata is probed from actual connected video, not supplied by the agent or saved document', async () => {
  const canvas = scene(); const revision = await canvasRevision(canvas); let probes = 0;
  canvas.nodes[1].data.upscaleSourceMetadata = { ...metadata, width: 9999 };
  const hydrated = await hydrateAgentUpscale(canvas, 'upscale', async (p, id) => { probes++; assert.equal(p, 'p1'); assert.equal(id, 'v1'); return metadata; });
  assert.equal(probes, 1); assert.equal(hydrated.nodes[1].data.upscaleSourceMetadata.width, 1280);
  assert.equal(await canvasRevision(hydrated), revision);
  assert.equal(canvasNodePayload(hydrated, 'upscale').sourceAssetId, 'v1');
  await assert.rejects(hydrateAgentUpscale(canvas, 'upscale', async () => ({ ...metadata, assetId: 'wrong' })), /尺寸/);
  for (const change of [c => { c.edges = []; }, c => { c.nodes[0].data.status = 'running'; }, c => { c.nodes[0].data.projectId = 'p2'; }, c => { c.nodes[0].data.assets[0].type = 'image'; }]) {
    const invalid = structuredClone(canvas); change(invalid);
    await assert.rejects(ready(invalid));
  }
});

test('upscale claim includes crop/reference and rejects changed inputs; result remains a video on same node', async () => {
  const canvas = await ready(scene()); const payload = canvasNodePayload(canvas, 'upscale');
  const claim = { nodeId: 'upscale', requestId: 'req1', claimToken: JSON.stringify(payload), payload };
  const changed = edit(canvas, 'update', { nodeId: 'upscale', parameters: { outputFps: 60 } });
  assert.throws(() => edit(changed, 'claim', claim), /已改变/);
  const locked = edit(canvas, 'claim', claim);
  assert.throws(() => edit(locked, 'update', { nodeId: 'upscale', parameters: { cropX: 80 } }), /不能改写/);
  const job = { id: 'j1', projectId: 'p1', type: 'video_super_resolution', status: 'succeeded', outputAssetId: 'result1' };
  const done = edit(locked, 'result', { nodeId: 'upscale', requestId: 'req1', job });
  assert.equal(done.nodes.length, 2); assert.deepEqual(done.edges, canvas.edges);
  assert.equal(done.nodes[1].data.outputAssetType, 'video'); assert.equal(done.nodes[1].data.outputAssetId, 'result1');
  assert.throws(() => edit(locked, 'result', { nodeId: 'upscale', requestId: 'req1', job: { ...job, type: 'video' } }), /类型不匹配/);
  assert.throws(() => edit(done, 'result', { nodeId: 'upscale', requestId: 'old', job }), /旧结果/);
  let downstream = edit(done, 'create', { nodeId: 'upscale2', kind: 'videoUpscale' });
  downstream = edit(downstream, 'connect', { source: 'upscale', target: 'upscale2' });
  const next = await hydrateAgentUpscale(downstream, 'upscale2', async (p, id) => ({ ...metadata, assetId: id }));
  assert.equal(canvasNodePayload(next, 'upscale2').sourceAssetId, 'result1');
  assert.throws(() => edit(next, 'connect', { source: 'upscale2', target: 'upscale' }), /循环/);
});

test('gateway checks current upscale models and exact same-project video/crop/options before payment', async () => {
  const payload = canvasNodePayload(await ready(scene()), 'upscale');
  const input = { projectId: 'p1', requestId: 'req1', confirmPaid: true, ...payload };
  assert.deepEqual(await validateGeneration('video_super_resolution', input, read), payload);
  for (const update of [{ confirmPaid: false }, { sourceAssetId: 'other' }, { prompt: '重新生成' }, { parameters: { ...payload.parameters, outputFps: 120 } }, { parameters: { ...payload.parameters, outputResolution: '4K' } }, { parameters: { ...payload.parameters, enhanceStyle: 'hd' } }, { parameters: { ...payload.parameters, crop: { x: 1, y: 0, width: 854, height: 480 } } }]) await assert.rejects(validateGeneration('video_super_resolution', { ...input, ...update }, read));
  await assert.rejects(validateGeneration('video_super_resolution', input, async path => path === '/generation/models' ? { videoSuperResolution: [] } : read(path)), /未开放/);
  await assert.rejects(validateGeneration('video_super_resolution', input, async path => path.endsWith('/assets/v1') ? { ...source, projectId: 'p2' } : read(path)), /属于其他项目/);
  for (const model of upscaleModels.slice(1)) {
    const adjusted = edit(await ready(scene()), 'update', { nodeId: 'upscale', parameters: { model, scene: 'aigc', enhanceStyle: 'natural', bitDepth: 10 } });
    const body = canvasNodePayload(adjusted, 'upscale');
    assert.deepEqual(await validateGeneration('video_super_resolution', { ...input, ...body }, read), body);
  }
});

test('node service submits upscale once to confirmed canvas, resumes watch after restart and archives terminal output', async () => {
  let canvas = scene(); let submits = 0; let terminal = false;
  const storage = new Store();
  await storage.put('projects/p1/canvases/canvas2.json', { canvas });
  const bridge = { connected: true, hasCanvas: () => true, request: async (path, init) => {
    if (path === '/local-canvas/p1') {
      const command = JSON.parse(init.body); assert.equal(command.canvasId, 'canvas2');
      if (['prepare', 'claim'].includes(command.operation)) canvas = await ready(canvas);
      if (command.operation === 'prepare') { const payload = canvasNodePayload(canvas, command.nodeId); return { canvasId: 'canvas2', payload, claimToken: JSON.stringify(payload), revision: await canvasRevision(canvas) }; }
      canvas = editAgentCanvas(canvas, command); return { applied: true };
    }
    if (path === '/projects/p1/generation-jobs') {
      submits++; const payload = JSON.parse(init.body);
      assert.equal(payload.type, 'video_super_resolution'); assert.equal(payload.sourceAssetId, 'v1');
      assert.equal(canvas.nodes[1].data.agentPending, true);
      return { id: 'j1', projectId: 'p1', type: 'video_super_resolution', status: 'running' };
    }
    if (path.startsWith('/projects/p1/generation-jobs?')) { assert.match(path, /type=video_super_resolution/); return { items: [{ id: 'j1', projectId: 'p1', type: 'video_super_resolution', status: terminal ? 'succeeded' : 'running', ...(terminal ? { outputAssetId: 'result1' } : {}) }] }; }
    return read(path);
  } };
  const service = new LocalService(storage, bridge);
  const input = { projectId: 'p1', canvasId: 'canvas2', nodeId: 'upscale', requestId: 'req1', confirmPaid: true, expectedRevision: await canvasRevision(canvas) };
  const record = await service.generateNode(input); assert.equal(record.state, 'submitted');
  await service.syncNodes(); assert.equal(canvas.nodes[1].data.status, 'running');
  await service.generateNode(input); assert.equal(submits, 1);
  const restored = new LocalService(storage, bridge); await restored.init(); terminal = true;
  await restored.tick(); await restored.syncNodes();
  assert.equal(restored.watches.size, 0); assert.equal(restored.archiveQueue.size, 1);
  assert.equal(canvas.nodes[1].data.outputAssetId, 'result1'); assert.equal(canvas.nodes[1].data.outputAssetType, 'video');
  assert.equal((await restored.tool('request_status', { projectId: 'p1', requestId: 'req1' })).job.status, 'succeeded');
  await restored.generateNode(input); assert.equal(submits, 1);
});

test('upscale watcher syncs failed jobs and uncertain paid submissions never resubmit', async () => {
  const payload = canvasNodePayload(await ready(scene()), 'upscale'); let submits = 0;
  const storage = new Store();
  const service = new LocalService(storage, { connected: true, request: async (path, init) => { if (!init) return read(path); submits++; throw new Error('lost response'); } });
  const input = { projectId: 'p1', requestId: 'req1', confirmPaid: true, ...payload };
  assert.equal((await service.generate('video_super_resolution', input)).state, 'unknown');
  await service.generate('video_super_resolution', input); assert.equal(submits, 1);
  service.bridge.request = async path => { assert.match(path, /type=video_super_resolution/); return [{ id: 'j2', projectId: 'p1', type: 'video_super_resolution', status: 'failed', errorMessage: '源视频不可用' }]; };
  service.watches.set('projects/p1/requests/req2.json', { projectId: 'p1', canvasId: 'canvas2', nodeId: 'upscale', requestId: 'req2', type: 'video_super_resolution', state: 'submitted', job: { id: 'j2' } });
  await service.tick(); assert.equal(service.watches.size, 0); assert.equal(service.archiveQueue.size, 0);
  assert.equal(service.nodeUpdates.get('projects/p1/requests/req2.json').job.status, 'failed');
});
