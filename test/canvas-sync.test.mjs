import test from 'node:test';
import assert from 'node:assert/strict';
import { serializeCanvas, canvasSyncDecision, describeCanvasDifference } from '../agent/canvas-document.mjs';
const canvas = { projectId: 'p', nodes: [{ id: 'a', position: { x: 0, y: 0 }, data: { kind: 'imageGen', title: '镜头1', prompt: '人物', outputAssetId: 'img', outputUrl: 'https://media/old' } }], edges: [] };
test('runtime measurements, cached references, signed URLs and hydration defaults do not cause document conflicts', () => {
  const local = structuredClone(canvas);
  Object.assign(local.nodes[0], { selected: true, measured: { width: 123 }, width: 123 });
  Object.assign(local.nodes[0].data, { assets: [{ id: 'cached' }], inputTexts: ['cached'], subtitle: '已完成', outputUrl: 'https://media/new', resolution: '2K', ratio: '1:1', quality: 'high', batchCount: 1 });
  assert.equal(serializeCanvas(local), serializeCanvas(canvas));
  assert.equal(canvasSyncDecision(local, canvas, 'r2', 'r1', null), 'equal');
  assert.deepEqual(describeCanvasDifference(local, canvas), []);
});
test('acknowledged revision permits unsaved local work; simultaneous actual edits remain visible conflicts', () => {
  const local = structuredClone(canvas); local.nodes[0].data.prompt = '新人物';
  assert.equal(canvasSyncDecision(local, canvas, 'r1', 'r1', null), 'save');
  assert.equal(canvasSyncDecision(canvas, local, 'r2', 'r1', serializeCanvas(canvas)), 'restore');
  const remote = structuredClone(canvas); remote.nodes[0].position.x = 100;
  assert.equal(canvasSyncDecision(local, remote, 'r2', 'r1', serializeCanvas(canvas)), 'conflict');
  assert.match(describeCanvasDifference(local, remote)[0], /位置.*提示词/);
});
test('reference ordering and group dimensions remain meaningful document content', () => {
  const a = { ...canvas, edges: [{ source: 'x', target: 'a' }, { source: 'y', target: 'a' }] };
  assert.notEqual(serializeCanvas(a), serializeCanvas({ ...a, edges: [...a.edges].reverse() }));
  const group = { projectId: 'p', nodes: [{ id: 'g', width: 100, data: { kind: 'group' } }], edges: [] };
  assert.notEqual(serializeCanvas(group), serializeCanvas({ ...group, nodes: [{ ...group.nodes[0], width: 200 }] }));
});
