import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CanvasDatabase } from '../agent/canvas-db.mjs';
import { diffCanvas, applyCanvasPatches, reversePatches } from '../agent/canvas-patches.mjs';
import { serializeCanvas } from '../agent/canvas-document.mjs';
import { LocalService } from '../agent/service.mjs';
import { CanvasSyncSession } from '../lib/canvas-sync-session.ts';

const node = (id, prompt = id) => ({ id, type: 'workflow', position: { x: 100, y: 200 }, data: { kind: 'prompt', projectId: 'p', title: id, prompt, status: 'ready' } });
const scene = (count = 3) => ({ projectId: 'p', nodes: Array.from({ length: count }, (_, i) => node(`n${i}`)), edges: [] });
function setup(count = 3) {
  const db = new CanvasDatabase(); db.import('p', 'c', { title: '测试画布', canvas: scene(count) }); return db;
}
const command = (db, requestId, fields, revision = db.get('p', 'c').revision) => db.execute({ projectId: 'p', canvasId: 'c', operation: 'update', requestId, expectedRevision: revision, nodeId: 'n0', ...fields });
class MemoryStorage {
  records = new Map(); async init() {} async get(key) { return structuredClone(this.records.get(key) || null); }
  async put(key, value) { this.records.set(key, structuredClone(value)); return value; }
  async list(prefix) { return [...this.records.keys()].filter(k => k.startsWith(prefix)); }
}

test('migration preserves every canonical node, edge, group, and original source', () => {
  const original = scene(); const source = structuredClone(original); const db = setup();
  assert.equal(serializeCanvas(db.get('p', 'c').canvas), serializeCanvas(original));
  assert.deepEqual(original, source);
  assert.equal(db.import('p', 'c', { canvas: scene(9) }).canvas.nodes.length, 3);
  db.close();
});
test('migration preserves inherited orphan edges exactly, while later edits cannot create new orphan edges', () => {
  const db = new CanvasDatabase(); const original = scene(); original.edges = [{ id: 'old-orphan', source: 'missing-old-node', target: 'n0' }];
  db.import('p', 'c', { canvas: original }); assert.equal(serializeCanvas(db.get('p', 'c').canvas), serializeCanvas(original));
  command(db, 'edit-with-legacy', { prompt: 'safe edit' }); assert.deepEqual(db.get('p', 'c').canvas.edges, original.edges);
  const current = db.get('p', 'c'); const invalid = structuredClone(current.canvas); invalid.edges.push({ id: 'new-orphan', source: 'another-missing-node', target: 'n0' });
  assert.throws(() => db.patch('p', 'c', { requestId: 'invalid-edge', baseRevision: current.revision, changes: diffCanvas(current.canvas, invalid) }), /端点/);
  assert.deepEqual(db.get('p', 'c').canvas.edges, original.edges); db.close();
});

test('24 agents sharing one old revision can update different nodes; project/canvas IDs remain isolated', async () => {
  const db = setup(24); const revision = db.get('p', 'c').revision;
  await Promise.all(Array.from({ length: 24 }, (_, i) => Promise.resolve().then(() => command(db, `a${i}`, { nodeId: `n${i}`, prompt: `agent-${i}` }, revision))));
  assert(db.get('p', 'c').canvas.nodes.every((n, i) => n.data.prompt === `agent-${i}`));
  db.import('p', 'other', { canvas: scene() }); db.import('q', 'c', { canvas: { ...scene(), projectId: 'q', nodes: scene().nodes.map(n => ({ ...n, data: { ...n.data, projectId: 'q' } })) } });
  assert.equal(db.get('p', 'other').canvas.nodes[0].data.prompt, 'n0');
  assert.equal(db.get('q', 'c').canvas.nodes[0].data.prompt, 'n0');
  assert.throws(() => command(db, 'wrong-version', { prompt: 'bad' }, db.get('p', 'other').revision), /目标画布/);
  db.close();
});

test('same-node independent fields merge; a real same-field conflict preserves both proposal and current value', () => {
  const db = setup(); const revision = db.get('p', 'c').revision;
  command(db, 'prompt', { prompt: 'first writer' }, revision);
  command(db, 'position', { position: { x: 900, y: 800 } }, revision);
  const saved = db.get('p', 'c');
  assert.equal(saved.canvas.nodes[0].data.prompt, 'first writer'); assert.deepEqual(saved.canvas.nodes[0].position, { x: 900, y: 800 });
  assert.throws(() => command(db, 'second-prompt', { prompt: 'second writer' }, revision), e => e.status === 409 && e.conflicts[0].current === 'first writer' && e.conflicts[0].proposed === 'second writer');
  assert.equal(db.get('p', 'c').revision, saved.revision); assert.equal(db.receipt('p', 'second-prompt'), null);
  db.close();
});

test('operation and receipt survive restart; retries never repeat or cross canvas boundaries', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'canvas-db-test-')); const file = join(directory, 'canvas.sqlite');
  let db = new CanvasDatabase(file);
  try {
    db.import('p', 'c', { canvas: scene() }); const revision = db.get('p', 'c').revision;
    const fields = { title: 'renamed' }; const first = command(db, 'stable', fields, revision);
    db.close(); db = new CanvasDatabase(file);
    assert.deepEqual(command(db, 'stable', fields, revision), first);
    assert.equal(db.get('p', 'c').sequence, 1);
    assert.throws(() => command(db, 'stable', { title: 'different' }, revision), /requestId/);
    db.import('p', 'd', { canvas: scene() });
    assert.throws(() => db.execute({ projectId: 'p', canvasId: 'd', operation: 'update', requestId: 'stable', expectedRevision: db.get('p', 'd').revision, nodeId: 'n0', title: 'renamed' }), /requestId/);
    const copy = join(directory, 'backup.sqlite'); await db.backup(copy); const restored = new CanvasDatabase(copy);
    assert.equal(restored.get('p', 'c').revision, first.revision); assert.equal(restored.receipt('p', 'stable').result.revision, first.revision); restored.close();
  } finally { db.close(); await rm(directory, { recursive: true, force: true }); }
});

test('batch edits are atomic and can reference new nodes without partial commits', () => {
  const db = setup(); const expectedRevision = db.get('p', 'c').revision;
  const good = { operation: 'create', nodeId: 'new', kind: 'imageGen', prompt: 'scene' };
  assert.throws(() => db.batch('p', 'c', { requestId: 'bad-batch', expectedRevision, operations: [good, { operation: 'connect', source: 'missing', target: 'new' }] }));
  assert.equal(db.get('p', 'c').revision, expectedRevision); assert(!db.get('p', 'c').canvas.nodes.some(n => n.id === 'new'));
  const input = { requestId: 'batch', expectedRevision, operations: [good, { operation: 'connect', source: 'n0', target: 'new' }] };
  const receipt = db.batch('p', 'c', input); assert.equal(receipt.operationCount, 2); assert.equal(receipt.sequence, 1);
  assert.deepEqual(db.batch('p', 'c', input), receipt); assert.equal(db.get('p', 'c').canvas.edges.length, 1); db.close();
});
test('multiple new groups keep parent-before-child order and untouched members after one batch', () => {
  const db = setup(4); const saved = db.get('p', 'c');
  db.batch('p', 'c', { requestId: 'two-groups', expectedRevision: saved.revision, operations: [{ operation: 'group', nodeId: 'g1', nodeIds: ['n0', 'n1'] }, { operation: 'group', nodeId: 'g2', nodeIds: ['n2', 'n3'] }] });
  const nodes = db.get('p', 'c').canvas.nodes;
  for (const n of nodes) if (n.parentId) assert(nodes.findIndex(p => p.id === n.parentId) < nodes.indexOf(n));
  assert.deepEqual(nodes.filter(n => n.data.kind === 'prompt').map(n => n.id), ['n0', 'n1', 'n2', 'n3']); db.close();
});

test('groups merge unrelated text edits but refuse concurrent geometry changes', () => {
  const db = setup(); const expectedRevision = db.get('p', 'c').revision;
  command(db, 'text', { prompt: 'new text' }, expectedRevision);
  const group = { projectId: 'p', canvasId: 'c', operation: 'group', nodeId: 'g', nodeIds: ['n0', 'n1'], requestId: 'group', expectedRevision };
  db.execute(group); assert.equal(db.get('p', 'c').canvas.nodes.find(n => n.id === 'n0').data.prompt, 'new text');
  const beforeMove = db.get('p', 'c').revision;
  command(db, 'move', { nodeId: 'n0', position: { x: 400, y: 400 } }, beforeMove);
  assert.throws(() => db.execute({ projectId: 'p', canvasId: 'c', operation: 'ungroup', groupIds: ['g'], requestId: 'ungroup', expectedRevision: beforeMove }), /依赖/);
  assert(db.get('p', 'c').canvas.nodes.some(n => n.id === 'g')); db.close();
});

test('patch reversal restores order after deletions; node/edge changes form a reversible event stream', () => {
  const before = scene(); const after = { ...scene(), nodes: [node('new'), node('n1')] };
  const changes = diffCanvas(before, after);
  assert.equal(serializeCanvas(applyCanvasPatches(before, changes)), serializeCanvas(after));
  assert.equal(serializeCanvas(applyCanvasPatches(after, reversePatches(changes), { verify: false })), serializeCanvas(before));
  const db = setup(); const base = db.get('p', 'c');
  db.patch('p', 'c', { requestId: 'patch', baseRevision: base.revision, changes });
  const stream = db.changes('p', 'c', base.revision); assert.equal(stream.events.length, 1);
  assert.equal(serializeCanvas(applyCanvasPatches(base.canvas, stream.events[0].changes)), serializeCanvas(after));
  command(db, 'old-read', { nodeId: 'n1', prompt: 'still valid' }, base.revision); db.close();
});

test('server canvas reads, writes, and grouping work without any browser client', async () => {
  const db = setup(); const storage = new MemoryStorage();
  const service = new LocalService(storage, { connected: false, request: () => { throw new Error('browser must not be used'); } }, db);
  const read = await service.tool('canvas_read', { projectId: 'p', canvasId: 'c' });
  await service.tool('canvas_update_node', { projectId: 'p', canvasId: 'c', requestId: 'headless', expectedRevision: read.revision, nodeId: 'n0', prompt: 'headless edit' });
  assert.equal((await service.tool('canvas_read', { projectId: 'p', canvasId: 'c' })).nodes[0].data.prompt, 'headless edit');
  assert.equal((await service.tool('request_status', { projectId: 'p', requestId: 'headless' })).applied, true);
  await service.snapshotTick(); assert.equal((await storage.get('projects/p/canvases/c.json')).canvas.nodes[0].data.prompt, 'headless edit');
  assert.equal(db.pendingSnapshots().length, 0); db.close();
});
test('known-project canvas creation and confirmed empty deletion work offline; cleanup failure cannot lose the delete receipt', async () => {
  const db = setup(); const storage = new MemoryStorage(); storage.remove = async () => { throw new Error('MinIO cleanup unavailable'); };
  const service = new LocalService(storage, { connected: false, request: () => { throw new Error('browser must not be used'); } }, db);
  const create = await service.tool('canvas_create', { projectId: 'p', canvasId: 'new', title: 'new canvas', requestId: 'create-offline' });
  assert.equal(create.state, 'completed'); const saved = db.get('p', 'new');
  const input = { projectId: 'p', canvasId: 'new', expectedStorageRevision: saved.revision, requestId: 'delete-offline', confirmDelete: true };
  const deleted = await service.tool('canvas_delete_empty', input); assert.equal(deleted.state, 'completed');
  assert.equal(db.get('p', 'new'), null); assert.equal((await service.tool('request_status', { projectId: 'p', requestId: 'delete-offline' })).deleted, true);
  assert.deepEqual(await service.tool('canvas_delete_empty', input), deleted); db.close();
});

function browser(db, initial, overrides = {}) {
  let live = structuredClone(initial); let record; let posts = 0;
  const options = { projectId: 'p', canvasId: 'c', title: () => '测试', read: () => live, apply: next => { live = structuredClone(next); }, onTitle: () => {}, load: async () => record,
    persist: async next => { record = structuredClone(next); },
    api: async (path, init) => {
      if (init?.method === 'POST') { posts++; return db.patch('p', 'c', JSON.parse(init.body)); }
      const url = new URL(path, 'http://localhost');
      if (url.pathname.endsWith('/changes')) return db.changes('p', 'c', url.searchParams.get('after'));
      return db.get('p', 'c');
    }, ...overrides };
  const session = new CanvasSyncSession(options);
  return { session, options, get live() { return live; }, set live(value) { live = value; }, get record() { return record; }, get posts() { return posts; } };
}

test('dismissing exact failed archives preserves records, survives restart and prevents automatic requeue', async () => {
  const db = setup(); const storage = new MemoryStorage(); const service = new LocalService(storage, { connected: true }, db);
  const ids = Array.from({ length: 24 }, (_, i) => `expired${i}`);
  for (const assetId of [...ids, 'unrelated']) {
    const entry = { projectId: 'p', assetId, state: 'error', error: 'expired', retryAt: 0 };
    const key = `projects/p/archive-queue/${assetId}.json`; await storage.put(key, entry); service.archiveQueue.set(key, entry);
  }
  let fail; service.ensureArchived = () => new Promise((_, reject) => { fail = reject; });
  const worker = service.archiveTick();
  const input = { requestId: 'dismiss24', assetIds: ids, confirmDismiss: true };
  const result = await service.dismissArchiveErrors('p', input); assert.equal(result.dismissed, 24);
  fail(new Error('late archive failure')); await worker;
  assert.equal(service.archiveQueue.size, 1); assert.equal((await service.queueArchive('p', ids[0])).state, 'dismissed');
  assert.equal((await storage.get(`projects/p/archive-queue/${ids[0]}.json`)).state, 'error');
  assert.deepEqual(await service.dismissArchiveErrors('p', input), result);
  await assert.rejects(service.dismissArchiveErrors('p', { ...input, requestId: 'bad', assetIds: ['unrelated', 'missing'] }), /状态已变化/);
  assert.equal(service.archiveQueue.size, 1);
  const restored = new LocalService(storage, { connected: false }, db); await restored.init();
  assert.equal(restored.archiveQueue.size, 1); assert(restored.archiveQueue.has('projects/p/archive-queue/unrelated.json'));
  assert.equal((await restored.queueArchive('p', ids[0])).state, 'dismissed'); db.close();
});

test('browser merges agent changes while retaining a local unsent prompt on another node', async () => {
  const db = setup(); const b = browser(db, { projectId: 'p', nodes: [], edges: [] }); await b.session.flush();
  const revision = db.get('p', 'c').revision; command(db, 'agent', { nodeId: 'n1', prompt: 'agent prompt' }, revision);
  b.live.nodes[0].data.prompt = 'typing in browser'; await b.session.flushAll();
  assert.equal(b.live.nodes[0].data.prompt, 'typing in browser'); assert.equal(b.live.nodes[1].data.prompt, 'agent prompt');
  assert.equal(db.get('p', 'c').canvas.nodes[0].data.prompt, 'typing in browser'); db.close();
});

test('browser response loss reuses its durable request ID and applies edits typed during submission', async () => {
  const db = setup(); const b = browser(db, { projectId: 'p', nodes: [], edges: [] }); await b.session.flush();
  const api = b.options.api; let failed = false;
  b.options.api = async (path, init) => {
    const result = await api(path, init);
    if (init?.method === 'POST' && !failed) { failed = true; b.live.nodes[0].data.prompt = 'typed while waiting'; throw new Error('response lost'); }
    return result;
  };
  b.live.nodes[0].data.prompt = 'submitted prompt'; await assert.rejects(b.session.flush(), /response lost/);
  const requestId = b.record.pending.requestId; assert.equal(db.get('p', 'c').sequence, 1);
  await b.session.flushAll();
  assert.equal(db.get('p', 'c').canvas.nodes[0].data.prompt, 'typed while waiting');
  assert.equal(db.receipt('p', requestId).result.sequence, 1); assert.equal(db.get('p', 'c').sequence, 2); db.close();
});

test('browser IndexedDB quota failure prevents sending edits on every retry', async () => {
  const db = setup(); const b = browser(db, { projectId: 'p', nodes: [], edges: [] }); await b.session.flush();
  b.live.nodes[0].data.prompt = 'must retain'; b.options.persist = async () => { throw new Error('quota exceeded'); };
  await assert.rejects(b.session.flush(), /quota/); await assert.rejects(b.session.flush(), /quota/);
  assert.equal(b.posts, 0); assert.equal(db.get('p', 'c').sequence, 0); assert.equal(b.live.nodes[0].data.prompt, 'must retain'); db.close();
});

test('browser true same-field conflict keeps the local draft and authoritative server value', async () => {
  const db = setup(); const b = browser(db, { projectId: 'p', nodes: [], edges: [] }); await b.session.flush();
  b.live.nodes[0].data.prompt = 'user draft'; command(db, 'agent', { prompt: 'agent authoritative' });
  await assert.rejects(b.session.flush(), e => e.status === 409);
  assert(b.session.conflict); assert.equal(b.record.canvas.nodes[0].data.prompt, 'user draft');
  assert.equal(db.get('p', 'c').canvas.nodes[0].data.prompt, 'agent authoritative'); db.close();
});
test('remote prompt update waits for an idle focused editor to blur, preserving its current text/caret', async () => {
  const db = setup(); let editing;
  const b = browser(db, { projectId: 'p', nodes: [], edges: [] }, { editingNodeId: () => editing }); await b.session.flush();
  editing = 'n0'; command(db, 'remote-text', { prompt: 'remote replacement' });
  await b.session.flush(); assert.equal(b.live.nodes[0].data.prompt, 'n0'); assert(b.session.deferred);
  editing = undefined; await b.session.flush(); assert.equal(b.live.nodes[0].data.prompt, 'remote replacement'); assert(!b.session.deferred); db.close();
});

test('generation claim and task reservation persist atomically; another request cannot submit the same busy node', async () => {
  const db = setup(); const saved = db.get('p', 'c'); saved.canvas.nodes[0].data = { kind: 'imageGen', projectId: 'p', title: 'image', prompt: 'scene', model: 'm', status: 'ready' };
  db.save('p', 'c', { canvas: saved.canvas, baseRevision: saved.revision });
  let submits = 0; const storage = new MemoryStorage();
  const bridge = { connected: true, request: async (path, init) => {
    if (path === '/projects') return [{ id: 'p' }];
    if (path === '/generation/models') return { image: [{ id: 'm', sizeOptions: ['2K'], ratioOptions: ['1:1'] }] };
    if (init?.method === 'POST') { submits++; assert.equal(db.getRecord('projects/p/requests/gen1.json').state, 'submitting'); assert.equal(db.get('p', 'c').canvas.nodes[0].data.agentRequestId, 'gen1'); return { id: 'job', projectId: 'p', type: 'image', status: 'running' }; }
    throw new Error(path);
  } };
  const service = new LocalService(storage, bridge, db); const expectedRevision = db.get('p', 'c').revision;
  const input = { projectId: 'p', canvasId: 'c', nodeId: 'n0', requestId: 'gen1', expectedRevision, confirmPaid: true };
  assert.equal((await service.generateNode(input)).state, 'submitted'); assert.equal((await service.generateNode(input)).state, 'submitted');
  const other = await service.generateNode({ ...input, requestId: 'gen2', expectedRevision: db.get('p', 'c').revision });
  assert.equal(other.state, 'rejected'); assert.equal(submits, 1);
  await service.syncNodes(); assert.equal(db.get('p', 'c').canvas.nodes[0].data.jobId, 'job');
  const restarted = new LocalService(storage, { ...bridge, connected: false }, db); await restarted.init();
  assert.equal(restarted.watches.size, 1); await restarted.syncNodes(); assert.equal(db.get('p', 'c').canvas.nodes[0].data.jobId, 'job'); db.close();
});
