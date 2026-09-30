import test from 'node:test';
import assert from 'node:assert/strict';
import { cloneCanvasSelection, generationSettings } from '../lib/canvas-actions.ts';

const node = (id, data = {}, x = 0) => ({ id, position: { x, y: 10 }, data: { kind: 'videoGen', projectId: 'p', title: id, ...data } });
const edge = (source, target) => ({ id: `${source}-${target}`, source, target, targetHandle: 'input' });

test('copies every generation input and references without copying a running job', () => {
  const reference = node('ref', { kind: 'assets' });
  const source = node('video', { prompt: 'hello @图片1', model: 'new-model', resolution: '1080p', ratio: '16:9', duration: 9, generateAudio: false, videoMode: 'multimodal', status: 'running', jobId: 'charged', cost: 8, progress: 50, error: 'old' });
  const copy = cloneCanvasSelection([source], [edge('ref', 'video'), edge('video', 'downstream')], [reference, source], 'p', { x: 42, y: 42 });
  assert.equal(copy.nodes[0].data.prompt, source.data.prompt);
  assert.deepEqual(generationSettings(copy.nodes[0].data), generationSettings(source.data));
  assert.equal(copy.nodes[0].data.status, 'ready');
  for (const key of ['jobId', 'cost', 'progress', 'error']) assert.equal(copy.nodes[0].data[key], undefined);
  assert.deepEqual(copy.nodes[0].position, { x: 42, y: 52 });
  assert.equal(copy.edges.length, 1);
  assert.equal(copy.edges[0].source, 'ref');
  assert.equal(copy.edges[0].target, copy.nodes[0].id);
  assert.equal(copy.edges[0].targetHandle, 'input');
  assert.equal(source.data.jobId, 'charged');
});

test('multi-selection remaps internal edges and maintains relative positions', () => {
  const a = node('a', { outputAssetId: 'result', outputUrl: '/image.png' });
  const b = node('b', {}, 300);
  const copy = cloneCanvasSelection([a, b], [edge('a', 'b')], [a, b], 'p', { x: 500, y: 50 });
  assert.equal(copy.nodes[1].position.x - copy.nodes[0].position.x, 300);
  assert.equal(copy.edges[0].source, copy.nodes[0].id);
  assert.equal(copy.edges[0].target, copy.nodes[1].id);
  assert.equal(copy.nodes[0].data.outputAssetId, 'result');
  assert.equal(copy.nodes[0].data.status, 'succeeded');
});

test('rejects foreign project nodes or assets and drops removed reference sources', () => {
  assert.throws(() => cloneCanvasSelection([node('x', { projectId: 'other' })], [], [], 'p', { x: 0, y: 0 }), /跨项目/);
  assert.throws(() => cloneCanvasSelection([node('x', { assets: [{ projectId: 'other' }] })], [], [], 'p', { x: 0, y: 0 }), /跨项目/);
  assert.equal(cloneCanvasSelection([node('x')], [edge('removed', 'x')], [], 'p', { x: 0, y: 0 }).edges.length, 0);
});

test('new-node defaults retain false and zero values while excluding prompt, references and outputs', () => {
  assert.deepEqual(generationSettings({ model: 'v', duration: 10, generateAudio: false, batchCount: 1, prompt: 'not inherited', assets: [], outputAssetId: 'old', jobId: 'old' }), { model: 'v', batchCount: 1, duration: 10, generateAudio: false });
});
