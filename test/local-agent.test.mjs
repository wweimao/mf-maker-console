import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserBridge, fingerprint, identifier, validateGeneration, validateCanvas } from '../agent/core.mjs';
import { LocalService } from '../agent/service.mjs';

const input = { projectId: 'p1', requestId: 'request1', confirmPaid: true, prompt: '使用 @图片1', model: 'm1', parameters: { referenceImageAssetIds: ['a1'] } };
const read = async (path) => {
  if (path === '/projects') return [{ id: 'p1' }];
  if (path === '/generation/models') return { image: [{ id: 'm1', sizeOptions: ['2K'], ratioOptions: ['1:1'] }], video: [{ id: 'v1', resolutionOptions: ['720p'], ratioOptions: ['1:1'], durationRange: { min: 4, max: 10, default: 5 } }] };
  if (path === '/projects/p1/assets/a1') return { id: 'a1', projectId: 'p1', type: 'image' };
  if (path === '/projects/p1/assets/b1') return { id: 'b1', projectId: 'p2', type: 'image' };
  throw new Error('unexpected read');
};
class MemoryStorage {
  records = new Map();
  async init() {}
  async get(key) { return structuredClone(this.records.get(key) ?? null); }
  async put(key, data) { this.records.set(key, structuredClone(data)); return data; }
  async remove(key) { this.records.delete(key); }
  async list(prefix) { return [...this.records.keys()].filter((k) => k.startsWith(prefix)); }
}
test('generation keeps @ references and validates live models, permissions, parameters and project ownership', async () => {
  const payload = await validateGeneration('image', input, read);
  assert.equal(payload.prompt, '使用 @图片1'); assert.equal(payload.parameters.resolution, '2K');
  for (const update of [{ confirmPaid: false }, { projectId: 'p2' }, { model: 'offline' }, { prompt: '@图片2' }, { parameters: { output_format: 'png' } }, { parameters: { referenceImageAssetIds: ['b1'] } }]) {
    await assert.rejects(validateGeneration('image', { ...input, ...update }, read));
  }
  await assert.rejects(validateGeneration('video', { ...input, model: 'v1', parameters: { duration: 60 } }, read));
  await assert.rejects(validateGeneration('video', { ...input, model: 'v1', parameters: { videoMode: 'first_frame' } }, read));
  const video = await validateGeneration('video', { ...input, model: 'v1', parameters: { videoMode: 'first_frame', firstFrameAssetId: 'a1' } }, read);
  assert.equal(video.parameters.duration, 5);
});
test('paths and canvas cannot escape project namespace', () => {
  for (const value of ['../p1', 'p1/a1', '', 'p1?x=1']) assert.throws(() => identifier(value));
  assert.throws(() => validateCanvas('p1', { projectId: 'p2', nodes: [], edges: [] }));
  assert.throws(() => validateCanvas('p1', { projectId: 'p1', nodes: [{ data: { assets: [{ projectId: 'p2' }] } }], edges: [] }));
  assert.equal(fingerprint({ a: 1, b: 2 }), fingerprint({ b: 2, a: 1 }));
});
test('resource inspection is read-only and stays within a validated project and page', async () => {
  const paths = [];
  const service = new LocalService(new MemoryStorage(), { request: async (path) => { paths.push(path); return { items: [] }; } });
  await service.tool('resources', { projectId: 'p1', page: 2, pageSize: 50 });
  await service.tool('video_upscale_jobs', { projectId: 'p1' });
  assert.deepEqual(paths, ['/projects/p1/resources?page=2&pageSize=50', '/projects/p1/generation-jobs?type=video_super_resolution']);
  await assert.rejects(service.tool('resources', { projectId: '../p2' }), /无效/);
  await assert.rejects(service.tool('resources', { projectId: 'p1', page: 0 }), /分页/);
});
test('browser commands are claimed once across tabs and wrong client cannot acknowledge', async () => {
  const bridge = new BrowserBridge();
  assert.throws(() => bridge.request('/projects'), /Chrome/);
  bridge.poll('tab1');
  const result = bridge.request('/projects');
  const [command] = bridge.poll('tab1');
  assert.deepEqual(bridge.poll('tab2'), []);
  bridge.complete('tab2', { id: command.id, ok: true, data: 'wrong' });
  assert.equal(bridge.commands.size, 1);
  bridge.complete('tab1', { id: command.id, ok: true, data: [] });
  assert.deepEqual(await result, []);
});
test('paid submission is idempotent across concurrent calls and service restarts', async () => {
  let submits = 0;
  const storage = new MemoryStorage();
  const bridge = { connected: true, request: async (path, init) => {
    if (!init) return read(path);
    submits++; return { id: 'j1', projectId: 'p1', type: 'image', status: 'running' };
  } };
  const service = new LocalService(storage, bridge);
  const records = await Promise.all([service.generate('image', input), service.generate('image', input)]);
  assert.equal(submits, 1); assert.equal(records[0].job.id, records[1].job.id);
  await assert.rejects(service.generate('image', { ...input, prompt: 'different' }), /requestId/);
  const restored = new LocalService(storage, bridge); await restored.init();
  await restored.generate('image', input); assert.equal(submits, 1); assert.equal(restored.watches.size, 1);
});
test('uncertain paid result is persisted and never retried', async () => {
  let submits = 0;
  const storage = new MemoryStorage();
  const service = new LocalService(storage, { connected: true, request: async (path, init) => { if (!init) return read(path); submits++; throw new Error('lost response'); } });
  assert.equal((await service.generate('image', input)).state, 'unknown');
  assert.equal((await service.generate('image', input)).state, 'unknown'); assert.equal(submits, 1);
  await storage.put('projects/p1/requests/request2.json', { state: 'submitting' });
  await service.init(); assert.equal((await storage.get('projects/p1/requests/request2.json')).state, 'unknown');
});
test('canvas optimistic revisions reject stale overwrites and preserve original', async () => {
  const storage = new MemoryStorage(); const service = new LocalService(storage, {});
  const canvas = { projectId: 'p1', nodes: [], edges: [] };
  const first = await service.saveCanvas('p1', { canvas, title: '原画布' });
  assert.equal((await service.saveCanvas('p1', { canvas, title: '原画布' })).revision, first.revision);
  const changed = { ...canvas, nodes: [{ id: 'new', position: { x: 0, y: 0 }, data: { kind: 'prompt', title: '新文本' } }] };
  await assert.rejects(service.saveCanvas('p1', { canvas: changed, title: '原画布' }), { status: 409 });
  const next = await service.saveCanvas('p1', { canvas: changed, title: '原画布', baseRevision: first.revision });
  assert.notEqual(next.revision, first.revision);
  const second = await service.saveCanvas('p1', { canvas, title: '第二张', baseRevision: null }, 'canvas2');
  assert.notEqual(second.revision, next.revision);
  assert.equal((await storage.get('projects/p1/canvas.json')).revision, next.revision);
  assert.deepEqual((await service.listCanvases('p1')).map((item) => item.id), ['default', 'canvas2']);
  assert.equal((await service.tool('canvas_get', { projectId: 'p1', canvasId: 'canvas2' })).title, '第二张');
  await assert.rejects(service.saveCanvas('p2', { canvas, title: '错项目' }, 'canvas3'));
});
test('only an unchanged empty non-target canvas can be deleted with a recoverable backup', async () => {
  const storage = new MemoryStorage(); const service = new LocalService(storage, {});
  const empty = { projectId: 'p1', nodes: [], edges: [] };
  const kept = await service.saveCanvas('p1', { canvas: empty, title: '画布 2', baseRevision: null }, 'kept');
  const duplicate = await service.saveCanvas('p1', { canvas: empty, title: '画布 2', baseRevision: null }, 'duplicate');
  await storage.put('projects/p1/agent-target.json', { canvasId: 'kept' });
  await assert.rejects(service.deleteEmptyCanvas('p1', 'duplicate', duplicate.revision, false), /明确确认/);
  await assert.rejects(service.deleteEmptyCanvas('p1', 'duplicate', 'stale', true), /画布已改变/);
  await assert.rejects(service.deleteEmptyCanvas('p1', 'kept', kept.revision, true), /Agent 当前目标/);
  await assert.rejects(service.deleteEmptyCanvas('p1', 'default', null, true), /非原画布/);
  const result = await service.deleteEmptyCanvas('p1', 'duplicate', duplicate.revision, true);
  assert.equal(result.deleted, true);
  assert.equal((await storage.get(result.backupKey)).revision, duplicate.revision);
  assert.equal(await storage.get(service.canvasKey('p1', 'duplicate')), null);
  assert.deepEqual((await service.listCanvases('p1')).map((item) => item.id), ['default', 'kept']);
  assert.deepEqual(await service.deletedCanvasIds('p1'), ['duplicate']);
  const nonempty = await service.saveCanvas('p1', { canvas: { projectId: 'p1', nodes: [{ id: 'n1', type: 'workflow', position: { x: 0, y: 0 }, data: { kind: 'prompt', projectId: 'p1' } }], edges: [] }, title: '有内容', baseRevision: null }, 'nonempty');
  await assert.rejects(service.deleteEmptyCanvas('p1', 'nonempty', nonempty.revision, true), /并非空画布/);
});
test('asset tag lookup keeps only exact same-project image matches while preserving pagination', async () => {
  const service = new LocalService(new MemoryStorage(), { request: async (path) => {
    assert.match(path, /\/projects\/p1\/assets\/browse\?/);
    assert.match(path, /type=image/);
    assert.match(path, /tag=%E5%88%98%E5%A4%87/);
    return { items: [
      { id: 'a1', projectId: 'p1', type: 'image', tags: ['刘备'] },
      { id: 'a2', projectId: 'p1', type: 'image', tags: ['刘备同人'] },
      { id: 'a3', projectId: 'p1', type: 'video', tags: ['刘备'] },
    ], nextCursor: 'page2' };
  } });
  const result = await service.tool('assets', { projectId: 'p1', type: 'image', tag: '刘备' });
  assert.deepEqual(result.items.map((asset) => asset.id), ['a1']);
  assert.equal(result.nextCursor, 'page2');
});
test('agent target is resolved per project and never inferred from the visible canvas', async () => {
  const storage = new MemoryStorage();
  const commands = [];
  const service = new LocalService(storage, { request: async (_path, init) => {
    const command = JSON.parse(init.body); commands.push(command); return { projectId: command.projectId, canvasId: command.canvasId };
  } });
  await service.saveCanvas('p1', { canvas: { projectId: 'p1', nodes: [], edges: [] }, title: '画布 2', baseRevision: null }, 'canvas2');
  assert.deepEqual((await service.tool('canvases', { projectId: 'p1' })).items.map((item) => item.title), ['原画布', '画布 2']);
  await service.tool('canvas_set_target', { projectId: 'p1', canvasId: 'canvas2' });
  assert.equal((await service.tool('canvases', { projectId: 'p1' })).targetCanvasId, 'canvas2');
  await assert.rejects(service.tool('canvas_read', { projectId: 'p1' }), /明确提供 canvasId/);
  assert.equal((await service.tool('canvas_read', { projectId: 'p1', canvasId: 'canvas2' })).canvasId, 'canvas2');
  assert.equal(commands.at(-1).canvasId, 'canvas2');
  assert.equal((await service.tool('canvas_read', { projectId: 'p1', canvasId: 'default' })).canvasId, 'default');
  assert.equal((await service.tool('canvases', { projectId: 'p2' })).targetCanvasId, 'default');
  await assert.rejects(service.tool('canvas_set_target', { projectId: 'p1', canvasId: 'missing' }), /不存在/);
});
test('late job result stays queued while the target canvas handler is temporarily unavailable', async () => {
  const storage = new MemoryStorage(); let available = false; let updates = 0;
  const service = new LocalService(storage, { hasCanvas: () => true, request: async (_path, init) => {
    const command = JSON.parse(init.body);
    if (!available) throw new Error('目标画布暂时不可用');
    assert.equal(command.canvasId, 'canvas2');
    updates++; return { applied: true };
  } });
  const record = { projectId: 'p1', canvasId: 'canvas2', nodeId: 'node1', requestId: 'req1', state: 'submitted', job: { status: 'succeeded' } };
  service.nodeUpdates.set('p1/req1', record);
  await service.syncNodes(); assert.equal(updates, 0); assert.equal(service.nodeUpdates.size, 1);
  available = true; await service.syncNodes(); assert.equal(updates, 1); assert.equal(service.nodeUpdates.size, 0);
});
test('watcher records terminal failure and only queues successful output for archive', async () => {
  const storage = new MemoryStorage();
  const service = new LocalService(storage, { connected: true, request: async () => [{ id: 'j1', projectId: 'p1', type: 'image', status: 'failed', errorMessage: '拒绝' }] });
  service.watches.set('projects/p1/requests/r1.json', { projectId: 'p1', type: 'image', job: { id: 'j1' } });
  await service.tick(); assert.equal(service.watches.size, 0); assert.equal(service.archiveQueue.size, 0);
  assert.equal((await storage.get('projects/p1/requests/r1.json')).job.status, 'failed');
  service.bridge.request = async () => [{ id: 'j2', projectId: 'p1', type: 'image', status: 'succeeded', outputAssetId: 'a1' }];
  service.watches.set('projects/p1/requests/r2.json', { projectId: 'p1', type: 'image', job: { id: 'j2' } });
  await service.tick(); assert.equal(service.archiveQueue.size, 1);
});
