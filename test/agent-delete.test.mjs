import test from 'node:test';
import assert from 'node:assert/strict';
import { CanvasDatabase } from '../agent/canvas-db.mjs';
import { LocalService } from '../agent/service.mjs';
import { editAgentCanvas, planNodeDeletion } from '../lib/agent-canvas.ts';
const node = (id, kind = 'prompt', extra = {}) => ({ id, position: { x: 10, y: 20 }, data: { kind, title: id, projectId: 'p', ...extra } });
const scene = () => ({ projectId: 'p', canvasId: 'c', nodes: [node('ref', 'assets'), node('text'), node('image', 'imageGen'), node('video', 'videoGen')], edges: [{ id: 'a', source: 'ref', target: 'image' }, { id: 'b', source: 'text', target: 'image' }, { id: 'c', source: 'image', target: 'video' }] });
const cmd = (extra = {}) => ({ projectId: 'p', canvasId: 'c', operation: 'delete_nodes', requestId: 'delete1', nodeIds: ['ref'], ...extra });
const setup = canvas => { const db = new CanvasDatabase(); db.import('p', 'c', { canvas: canvas || scene() }); return db; };

void test('deleting a reference removes only that node and incident edge, never the text or downstream', () => {
  const original = scene(); const next = editAgentCanvas(original, cmd({ preview: false, confirmDelete: true }));
  assert.deepEqual(next.nodes.map(n => n.id), ['text', 'image', 'video']);
  assert.deepEqual(next.edges.map(e => e.id), ['b', 'c']); assert.equal(original.nodes.length, 4);
  const plan = planNodeDeletion(original, cmd()); assert.deepEqual(plan.affectedNodeIds, ['image']); assert.equal(plan.mediaDeleted, false);
});
void test('default preview and missing confirmation never delete; inputs and explicit targets are validated', () => {
  assert.deepEqual(editAgentCanvas(scene(), cmd()), scene());
  assert.throws(() => editAgentCanvas(scene(), cmd({ preview: false })), /confirmDelete/);
  for (const nodeIds of [[], ['missing'], ['ref', 'ref'], ['../bad']]) assert.throws(() => planNodeDeletion(scene(), cmd({ nodeIds })));
  assert.throws(() => planNodeDeletion(scene(), cmd({ canvasId: 'other' })), /不匹配/);
  assert.throws(() => planNodeDeletion(scene(), cmd({ projectId: 'other' })), /不匹配/);
});
void test('nonempty groups require explicit descendant scope; nested hierarchy is included but reference neighbors are not', () => {
  const canvas = scene(); canvas.nodes.unshift(node('g', 'group'), { ...node('nested', 'group'), parentId: 'g' }); canvas.nodes[2].parentId = 'nested';
  assert.throws(() => planNodeDeletion(canvas, cmd({ nodeIds: ['g'] })), /非空分组/);
  const plan = planNodeDeletion(canvas, cmd({ nodeIds: ['g'], includeChildren: true }));
  assert.deepEqual(plan.nodeIds, ['g', 'nested', 'ref']);
  const next = editAgentCanvas(canvas, cmd({ nodeIds: ['g'], includeChildren: true, preview: false, confirmDelete: true }));
  assert.deepEqual(next.nodes.map(n => n.id), ['text', 'image', 'video']);
});
void test('running, pending and waiting nodes or downstream inputs are protected, while unrelated active nodes are allowed', () => {
  for (const data of [{ status: 'running' }, { status: 'waiting' }, { agentPending: true }]) for (const id of ['ref', 'image']) {
    const canvas = scene(); Object.assign(canvas.nodes.find(n => n.id === id).data, data);
    assert.throws(() => planNodeDeletion(canvas, cmd()), /仍在执行/);
  }
  const canvas = scene(); canvas.nodes[3].data.status = 'running'; assert.equal(planNodeDeletion(canvas, cmd()).deletedNodeCount, 1);
});
void test('preview returns exact scope without changing revision/receipts; apply is atomic and stable request replay works', () => {
  const db = setup(); try {
    const revision = db.get('p', 'c').revision; const input = cmd({ expectedRevision: revision });
    const preview = db.execute(input); assert.equal(preview.preview, true); assert.equal(preview.deletedEdgeCount, 1);
    assert.equal(db.get('p', 'c').revision, revision); assert.equal(db.receipt('p', 'delete1'), null);
    const apply = { ...input, preview: false, confirmDelete: true }; const result = db.execute(apply);
    assert(result.applied); assert.equal(result.deletedNodeCount, 1); assert.equal(result.mediaDeleted, false);
    assert.deepEqual(db.execute(apply), result); assert.deepEqual(db.receipt('p', 'delete1').result, result);
    assert.equal(db.get('p', 'c').canvas.nodes.length, 3);
    assert.throws(() => db.execute({ ...apply, nodeIds: ['text'] }), /requestId/);
  } finally { db.close(); }
});
void test('any intervening edit rejects destructive apply, including new edges or group members; other canvases are isolated', () => {
  const db = setup(); try {
    const old = db.get('p', 'c').revision;
    db.execute({ projectId: 'p', canvasId: 'c', operation: 'update', nodeId: 'text', prompt: 'new', requestId: 'edit', expectedRevision: old });
    assert.throws(() => db.execute(cmd({ preview: false, confirmDelete: true, expectedRevision: old })), e => e.status === 409);
    assert.equal(db.get('p', 'c').canvas.nodes.length, 4); assert.equal(db.receipt('p', 'delete1'), null);
    db.import('p', 'other', { canvas: scene() });
    assert.throws(() => db.execute(cmd({ expectedRevision: db.get('p', 'other').revision })), e => e.status === 409);
    assert.equal(db.get('p', 'other').canvas.nodes.length, 4);
  } finally { db.close(); }
});
void test('new group members or incident edges invalidate a previously reviewed delete scope', () => {
  for (const change of ['member', 'edge']) {
    const canvas = scene(); canvas.nodes.unshift(node('g', 'group')); canvas.nodes[1].parentId = 'g';
    const db = setup(canvas); try {
      const saved = db.get('p', 'c'); const input = cmd({ nodeIds: ['g'], includeChildren: true, expectedRevision: saved.revision });
      const preview = db.execute(input); assert.equal(preview.deletedNodeCount, 2);
      const next = structuredClone(saved.canvas);
      if (change === 'member') next.nodes.push({ ...node('new'), parentId: 'g' });
      else next.edges.push({ id: 'new-edge', source: 'ref', target: 'video' });
      db.save('p', 'c', { canvas: next, baseRevision: saved.revision });
      assert.throws(() => db.execute({ ...input, preview: false, confirmDelete: true }), e => e.status === 409);
      assert(db.get('p', 'c').canvas.nodes.some(n => n.id === 'ref'));
    } finally { db.close(); }
  }
});

void test('public CLI/MCP service shares safe defaults, never calls company/browser/media removal', async () => {
  const db = setup();
  const forbidden = () => { throw new Error('unexpected external call'); };
  const service = new LocalService({ get: async () => null, put: forbidden, remove: forbidden, list: forbidden }, { request: forbidden }, db);
  try {
    const args = { projectId: 'p', canvasId: 'c', requestId: 'service-delete', expectedRevision: db.get('p', 'c').revision, nodeIds: ['ref'] };
    const preview = await service.tool('canvas_delete_nodes', args); assert.equal(preview.preview, true);
    const result = await service.tool('canvas_delete_nodes', { ...args, preview: false, confirmDelete: true });
    assert(result.applied); assert.deepEqual((await service.tool('request_status', { projectId: 'p', requestId: 'service-delete' })), result);
  } finally { db.close(); }
});
