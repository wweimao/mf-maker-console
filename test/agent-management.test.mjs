import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { editAgentCanvas } from '../lib/agent-canvas.ts';
import { absolutePosition } from '../lib/canvas-groups.ts';
import { LocalService } from '../agent/service.mjs';
import { BrowserBridge } from '../agent/core.mjs';
import { validateUpload, MAX_UPLOAD_BASE64 } from '../agent/uploads.mjs';
import { prepareUpload, transformMcpMessage } from '../scripts/agent-upload.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNCEAAAAASUVORK5CYII=';
const upload = { projectId: 'p', requestId: 'u1', name: '参考.png', base64: png, tags: ['人物', '人物', '风格'] };
const node = (id, x = 0, y = 0) => ({ id, type: 'workflow', position: { x, y }, data: { kind: 'imageGen', projectId: 'p', title: id, prompt: '保留', outputAssetId: 'out-' + id, status: 'succeeded' } });
const scene = () => ({ projectId: 'p', canvasId: 'c', nodes: [node('a', 100, 20), node('b', 600, 200), node('c', 1200, 40)], edges: [{ id: 'ab', source: 'a', target: 'b' }, { id: 'bc', source: 'b', target: 'c' }] });
const edit = (canvas, operation, more = {}) => editAgentCanvas(canvas, { projectId: 'p', canvasId: 'c', operation, ...more });
class MemoryStorage {
  records = new Map(); async init() {} async get(k) { return structuredClone(this.records.get(k) ?? null); }
  async put(k, v) { this.records.set(k, structuredClone(v)); return v; } async remove(k) { this.records.delete(k); }
  async list(prefix) { return [...this.records.keys()].filter(k => k.startsWith(prefix)); }
}
const bridgeFor = (handler) => ({ connected: true, request: async (url, init) => url === '/projects' ? [{ id: 'p' }] : handler(url, init) });

test('Agent groups are actual parent/child frames; moving, renaming and ungrouping preserves media and reference order', () => {
  const original = scene(); const grouped = edit(original, 'group', { nodeId: 'g', nodeIds: ['a', 'b'], title: '镜头一' });
  const group = grouped.nodes[0]; assert.equal(group.type, 'canvasGroup'); assert(group.width > 0 && group.height > 0);
  for (const n of original.nodes) assert.deepEqual(absolutePosition(grouped.nodes.find(x => x.id === n.id), grouped.nodes), n.position);
  const moved = edit(grouped, 'update', { nodeId: 'g', title: '新组名', position: { x: group.position.x + 50, y: group.position.y + 100 } });
  const result = edit(moved, 'ungroup', { groupIds: ['g'] });
  assert.deepEqual(result.edges, original.edges); assert.equal(result.nodes.length, original.nodes.length);
  assert.deepEqual(result.nodes.find(n => n.id === 'a').position, { x: 150, y: 120 });
  assert.equal(result.nodes.find(n => n.id === 'a').data.outputAssetId, 'out-a');
  assert.equal(original.nodes[0].parentId, undefined);
  assert.throws(() => edit(grouped, 'update', { nodeId: 'g', size: { width: 100, height: 100 } }), /不能裁掉/);
  assert.throws(() => edit(grouped, 'ungroup', { groupIds: ['a'] }), /不会删除普通节点/);
  assert.throws(() => edit(original, 'group', { nodeId: 'g', nodeIds: ['a', 'missing'] }), /不存在/);
  assert.throws(() => editAgentCanvas(original, { projectId: 'p', canvasId: 'other', operation: 'arrange' }), /画布编号/);
});

test('ungrouping only an inner group preserves its surviving outer parent and screen positions', () => {
  let c = edit(scene(), 'group', { nodeId: 'inner', nodeIds: ['a', 'b'] });
  c = edit(c, 'group', { nodeId: 'outer', nodeIds: ['inner', 'c'] });
  const before = absolutePosition(c.nodes.find(n => n.id === 'a'), c.nodes);
  const result = edit(c, 'ungroup', { groupIds: ['inner'] });
  assert.equal(result.nodes.find(n => n.id === 'a').parentId, 'outer');
  assert.deepEqual(absolutePosition(result.nodes.find(n => n.id === 'a'), result.nodes), before);
});

test('grid and dependency layout keep edge order and generation data; groups remain atomic and group frames expand for child layout', () => {
  const original = scene(); const flow = edit(original, 'arrange', { arrange: { layout: 'flow', gapX: 60 } });
  assert(flow.nodes[0].position.x < flow.nodes[1].position.x && flow.nodes[1].position.x < flow.nodes[2].position.x);
  assert.deepEqual(flow.edges, original.edges); assert.deepEqual(flow.nodes.map(n => n.data), original.nodes.map(n => n.data));
  const grouped = edit(original, 'group', { nodeId: 'g', nodeIds: ['a', 'b'] });
  const organized = edit(grouped, 'arrange', { arrange: { layout: 'grid', columns: 1 } });
  assert.deepEqual(organized.nodes.find(n => n.id === 'a').position, grouped.nodes.find(n => n.id === 'a').position);
  const inside = edit(grouped, 'arrange', { arrange: { parentId: 'g', columns: 1, origin: { x: 32, y: 56 } } });
  assert(inside.nodes.find(n => n.id === 'g').height >= 876);
  assert.deepEqual(inside.edges, original.edges);
  assert.throws(() => edit(grouped, 'arrange', { arrange: { nodeIds: ['a', 'c'] } }), /同一父组/);
  assert.throws(() => edit(original, 'arrange', { arrange: { columns: 0 } }), /无效/);
});

test('upload validation rejects non-media, mixed paths, invalid encoding, tags and oversized files', () => {
  const metadata = validateUpload(upload); assert.deepEqual(metadata.tags, ['人物', '风格']); assert.equal(metadata.mimeType, 'image/png');
  for (const change of [{ name: '../secret.png' }, { name: 'config.txt' }, { base64: 'data:image/png;base64,' + png }, { base64: Buffer.from('not a media file').toString('base64') }, { base64: 'a'.repeat(MAX_UPLOAD_BASE64 + 4) }, { mimeType: 'video/mp4' }, { tags: ['a'.repeat(1001)] }, { filePath: 'C:/secret.png' }]) assert.throws(() => validateUpload({ ...upload, ...change }));
});

test('host launcher prepares a local file without forwarding host paths; rejects directories and invalid media', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mf-agent-test-'));
  try {
    const filePath = path.join(dir, '本机参考.png'); await writeFile(filePath, Buffer.from(png, 'base64'));
    const prepared = await prepareUpload('upload_asset', { projectId: 'p', requestId: 'u1', filePath });
    assert.equal(prepared.base64, png); assert.equal(prepared.name, '本机参考.png'); assert(!('filePath' in prepared));
    const rpc = await transformMcpMessage({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'upload_asset', arguments: { filePath } } });
    assert.equal(rpc.id, 5); assert.equal(rpc.params.arguments.base64, png);
    await assert.rejects(prepareUpload('upload_asset', { filePath: dir }));
    await assert.rejects(prepareUpload('upload_asset', { filePath, base64: png }));
    await assert.rejects(prepareUpload('upload_asset', { filePath: 'relative.png' }));
    await writeFile(filePath, 'non-media'); await assert.rejects(prepareUpload('upload_asset', { filePath }), /文件头/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('uploads are project checked, idempotent, leave no base64/path in the ledger and queue MinIO archival', async () => {
  let posts = 0; const storage = new MemoryStorage();
  const service = new LocalService(storage, bridgeFor(async (url, init) => {
    assert.equal(url, '/local-upload/p'); posts++; const payload = JSON.parse(init.body); assert.equal(payload.type, 'image/png'); assert.equal(payload.tags, '人物,风格');
    return { id: 'asset1', projectId: 'p', type: 'image', name: payload.name, url: 'signed-url' };
  }));
  const [a, b] = await Promise.all([service.tool('upload_asset', upload), service.tool('upload_asset', upload)]);
  assert.equal(a.state, 'completed'); assert.equal(b.assetId, 'asset1'); assert.equal(posts, 1);
  assert.equal((await service.tool('request_status', { projectId: 'p', requestId: 'u1' })).assetId, 'asset1');
  assert(!JSON.stringify([...storage.records]).includes(png)); assert(!JSON.stringify([...storage.records]).includes('signed-url'));
  assert.equal(service.archiveQueue.size, 1);
  await assert.rejects(service.uploadAsset({ ...upload, tags: ['other'] }), /requestId/);
  await assert.rejects(service.uploadAsset({ ...upload, projectId: 'foreign' }), /无权访问/); assert.equal(posts, 1);
});

test('uncertain uploads and restart-interrupted uploads never automatically submit again', async () => {
  const storage = new MemoryStorage(); let posts = 0;
  const bridge = bridgeFor(async () => { posts++; throw new Error('connection lost'); });
  const service = new LocalService(storage, bridge);
  assert.equal((await service.uploadAsset(upload)).state, 'unknown');
  assert.equal((await service.uploadAsset(upload)).state, 'unknown'); assert.equal(posts, 1);
  const old = await storage.get('projects/p/uploads/u1.json'); await storage.put('projects/p/uploads/u1.json', { ...old, state: 'uploading' });
  const restarted = new LocalService(storage, bridge); await restarted.init();
  assert.equal((await restarted.uploadAsset(upload)).state, 'unknown'); assert.equal(posts, 1);
});

test('request IDs cannot ambiguously refer to upload, management and paid generation records in one project', async () => {
  const storage = new MemoryStorage(); const service = new LocalService(storage, bridgeFor(async () => { throw new Error('must not submit'); }));
  await storage.put('projects/p/requests/u1.json', { state: 'submitted' });
  await assert.rejects(service.uploadAsset(upload), /另一类操作/);
  await assert.rejects(service.manageCanvas('canvas_create', { projectId: 'p', canvasId: 'new', requestId: 'u1', title: 'new' }), /另一类操作/);
  await storage.put('projects/p/uploads/gen1.json', { state: 'unknown' });
  await assert.rejects(service.generate('image', { projectId: 'p', requestId: 'gen1' }), /另一类操作/);
});

test('upload bridge commands require a capable refreshed page and are never replayed to another tab', async () => {
  const bridge = new BrowserBridge(); bridge.poll('old', 'p', 'default', true);
  assert.throws(() => bridge.request('/local-upload/p', { method: 'POST' }), /刷新/);
  bridge.poll('new', 'p', 'default', true, true);
  const result = bridge.request('/local-upload/p', { method: 'POST' });
  assert.deepEqual(bridge.poll('old', 'p'), []);
  const [cmd] = bridge.poll('new', 'p', 'default', true, true);
  bridge.complete('new', { id: cmd.id, ok: true, data: 'uploaded' }); assert.equal(await result, 'uploaded');
});

test('Agent can create and duplicate saved canvases without changing originals; stale copies and ID collisions are blocked', async () => {
  const storage = new MemoryStorage(); const service = new LocalService(storage, bridgeFor(() => {}));
  const create = { projectId: 'p', canvasId: 'new', requestId: 'create1', title: '画布四' };
  assert.equal((await service.tool('canvas_create', create)).state, 'completed');
  assert.equal((await service.tool('canvas_create', create)).title, '画布四');
  await assert.rejects(service.tool('canvas_create', { ...create, requestId: 'collision' }), /已存在/);
  const source = await service.saveCanvas('p', { canvas: scene(), title: '来源', baseRevision: null }, 'source');
  const duplicate = { projectId: 'p', canvasId: 'source', targetCanvasId: 'copy', requestId: 'copy1', title: '副本', expectedStorageRevision: source.revision };
  assert.equal((await service.tool('canvas_duplicate', duplicate)).state, 'completed');
  assert.deepEqual((await storage.get(service.canvasKey('p', 'copy'))).canvas, source.canvas);
  assert.equal((await storage.get(service.canvasKey('p', 'source'))).revision, source.revision);
  await assert.rejects(service.tool('canvas_duplicate', { ...duplicate, targetCanvasId: 'other', requestId: 'stale', expectedStorageRevision: 'stale' }), /版本已改变/);
  await assert.rejects(service.saveCanvas('p', { canvas: scene(), title: '来源', createOnly: true, baseRevision: source.revision }, 'source'), /禁止覆盖/);
});

test('only a confirmed, live-checked empty canvas can be deleted; original data and recoverable backup stay safe', async () => {
  const storage = new MemoryStorage();
  const service = new LocalService(storage, bridgeFor(async (_url, init) => { const cmd = JSON.parse(init.body); return { projectId: 'p', canvasId: cmd.canvasId, nodes: [], edges: [] }; }));
  const saved = await service.saveCanvas('p', { canvas: { projectId: 'p', nodes: [], edges: [] }, title: '空画布' }, 'empty');
  const input = { projectId: 'p', canvasId: 'empty', requestId: 'del', expectedStorageRevision: saved.revision, confirmDelete: true };
  await assert.rejects(service.tool('canvas_delete_empty', { ...input, confirmDelete: false }), /明确/);
  const result = await service.tool('canvas_delete_empty', input); assert(result.deleted);
  assert(await storage.get(result.backupKey)); assert.equal(await storage.get(service.canvasKey('p', 'empty')), null);
  assert((await service.tool('canvas_delete_empty', input)).deleted);
  const populated = await service.saveCanvas('p', { canvas: scene(), title: '不能删' }, 'populated');
  await assert.rejects(service.tool('canvas_delete_empty', { ...input, canvasId: 'populated', requestId: 'del2', expectedStorageRevision: populated.revision }), /并非空/);
});

test('new canvas operations forward explicit project/canvas targets, revisions and preview flag without implicit writes', async () => {
  const storage = new MemoryStorage(); const seen = [];
  const service = new LocalService(storage, bridgeFor(async (_url, init) => { seen.push(JSON.parse(init.body)); return { preview: true }; }));
  const base = { projectId: 'p', canvasId: 'default', requestId: 'op', expectedRevision: 'revision' };
  await service.tool('canvas_arrange', { ...base, arrange: { layout: 'flow' } });
  assert.equal(seen.at(-1).preview, true); assert.equal(seen.at(-1).operation, 'arrange');
  await service.tool('canvas_group', { ...base, nodeId: 'g', nodeIds: ['a', 'b'] }); assert.equal(seen.at(-1).operation, 'group');
  assert.deepEqual(seen.at(-1).nodeIds, ['a', 'b']);
  await service.tool('canvas_rename', { ...base, title: '新名', expectedStorageRevision: 'storage-revision' });
  assert.equal(seen.at(-1).operation, 'rename_canvas'); assert.equal(seen.at(-1).expectedStorageRevision, 'storage-revision');
  assert.equal(storage.records.size, 0);
});
