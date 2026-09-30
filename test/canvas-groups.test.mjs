import test from 'node:test';
import assert from 'node:assert/strict';
import { absolutePosition, selectionWithChildren, groupSelection, ungroupSelection } from '../lib/canvas-groups.ts';
import { cloneCanvasSelection } from '../lib/canvas-actions.ts';
import { collectDownloadAssets } from '../lib/canvas-downloads.ts';

const node = (id, x = 0, y = 0, extra = {}) => ({ id, position: { x, y }, measured: { width: 310, height: 320 }, data: { kind: 'imageGen', title: id, projectId: 'p' }, ...extra });
const group = () => node('group', 0, 0, { type: 'canvasGroup', data: { kind: 'group', title: '分组', projectId: 'p' } });

test('grouping encloses selected nodes, preserves absolute positions and selects only the frame', () => {
  const original = [node('a', -100, 40), node('b', 400, 100), node('c', 900, 0)];
  const result = groupSelection(original, original.slice(0, 2), group());
  assert.equal(result[0].id, 'group');
  assert.equal(result[0].width, 874);
  assert.equal(result[0].height, 468);
  for (const source of original) assert.deepEqual(absolutePosition(result.find((n) => n.id === source.id), result), source.position);
  assert.deepEqual(result.filter((n) => n.selected).map((n) => n.id), ['group']);
  assert.equal(result.find((n) => n.id === 'c').parentId, undefined);
  assert.equal(original[0].parentId, undefined);
});

test('moving and then ungrouping keeps children at their new positions', () => {
  const original = [node('a'), node('b', 400, 50)];
  const result = groupSelection(original, original, group());
  result[0].position.x += 120;
  result[0].position.y -= 80;
  const detached = ungroupSelection(result, new Set(['group']));
  assert.equal(detached.length, 2);
  for (const [index, child] of detached.entries()) {
    assert.equal(child.parentId, undefined);
    assert.deepEqual(child.position, { x: original[index].position.x + 120, y: original[index].position.y - 80 });
  }
});

test('copying groups remaps parents once, preserves internal and incoming reference edges', () => {
  const original = [node('a'), node('b', 400)];
  const grouped = groupSelection(original, original, group());
  const selection = selectionWithChildren(grouped, [grouped[0]]);
  const edges = [{ id: 'ref', source: 'a', target: 'b' }];
  const copied = cloneCanvasSelection(selection, edges, grouped, 'p', { x: 200, y: 300 });
  assert.equal(copied.nodes.length, 3);
  assert.equal(copied.nodes[1].parentId, copied.nodes[0].id);
  assert.deepEqual(copied.nodes[1].position, grouped[1].position);
  assert.deepEqual(absolutePosition(copied.nodes[1], copied.nodes), { x: 200, y: 300 });
  assert.deepEqual(copied.nodes.filter((n) => n.selected).map((n) => n.id), [copied.nodes[0].id]);
  assert.equal(copied.edges[0].source, copied.nodes[1].id);
  assert.equal(copied.edges[0].target, copied.nodes[2].id);
  const loneCopy = cloneCanvasSelection([grouped[1]], [], grouped, 'p', { x: 42, y: 42 });
  assert.equal(loneCopy.nodes[0].parentId, undefined);
  assert.deepEqual(loneCopy.nodes[0].position, { x: 42, y: 42 });
});

test('nested groups expand selection recursively and ungroup without moving nodes', () => {
  const inner = groupSelection([node('a'), node('b', 400)], [node('a'), node('b', 400)], group());
  const outer = groupSelection([...inner, node('c', 1000)], [inner[0], node('c', 1000)], { ...group(), id: 'outer' });
  assert.equal(selectionWithChildren(outer, [outer[0]]).length, 5);
  const detached = ungroupSelection(outer, new Set(['outer', 'group']));
  assert.deepEqual(detached.map((n) => n.position), [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 1000, y: 0 }]);
});

test('grouping rejects foreign projects', () => {
  assert.throws(() => groupSelection([node('a')], [node('a')], { ...group(), data: { kind: 'group', projectId: 'other' } }), /跨项目/);
});

test('batch downloads deduplicate media, omit empty/text nodes and keep project boundaries', () => {
  const media = { id: 'image', name: '图片.png', projectId: 'p' };
  const asset = node('asset', 0, 0, { data: { kind: 'assets', projectId: 'p', assets: [media, { id: 'audio', name: '音频.wav', projectId: 'p' }, { id: 'bad', projectId: 'other' }] } });
  const output = node('output', 0, 0, { data: { kind: 'videoGen', projectId: 'p', title: '视频', outputAssetId: 'video', assets: [media] } });
  const duplicate = node('dupe', 0, 0, { data: { kind: 'imageGen', projectId: 'p', outputAssetId: 'image' } });
  const foreign = node('foreign', 0, 0, { data: { kind: 'imageGen', projectId: 'other', outputAssetId: 'foreign' } });
  assert.deepEqual(collectDownloadAssets([asset, output, duplicate, node('empty'), foreign, group()], 'p').map((a) => a.id), ['image', 'audio', 'video']);
});
