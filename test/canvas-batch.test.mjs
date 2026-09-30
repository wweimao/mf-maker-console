import test from 'node:test';
import assert from 'node:assert/strict';
import { planBatchGeneration } from '../lib/canvas-batch.ts';
const node = (id, kind, extra = {}) => ({ id, position: { x: 0, y: 0 }, data: { projectId: 'p', kind, title: id, prompt: '画面', ...extra } });
test('batch task counts include per-image quantities and skip running, invalid and non-generator nodes', () => {
  const nodes = [node('a', 'imageGen', { batchCount: 4 }), node('b', 'videoGen', { videoMode: 'text_to_video' }), node('busy', 'imageGen', { status: 'running' }), node('empty', 'imageGen', { prompt: '' }), node('text', 'prompt')];
  const result = planBatchGeneration({ projectId: 'p', nodes, edges: [] }, nodes.map((n) => n.id));
  assert.deepEqual(result.ids, ['a', 'b']);
  assert.equal(result.images, 4); assert.equal(result.videos, 1); assert.equal(result.total, 5); assert.equal(result.skipped.length, 2);
});
test('downstream batch nodes cannot consume a selected upstream node’s old output', () => {
  const nodes = [node('a', 'imageGen', { outputAssetId: 'old' }), node('b', 'videoGen', { videoMode: 'first_frame' })];
  const result = planBatchGeneration({ projectId: 'p', nodes, edges: [{ id: 'a-b', source: 'a', target: 'b' }] }, ['a', 'b']);
  assert.deepEqual(result.ids, ['a']); assert.match(result.skipped[0], /上游/);
});
