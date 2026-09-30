import test from 'node:test';
import assert from 'node:assert/strict';
import { compilePrompt, getNodeInputs, migrateUnifiedCanvas, removeInputReference } from '../lib/canvas-graph.ts';

const asset = (id, projectId = 'p') => ({ id, projectId, type: 'image', name: id });
const node = (id, kind, extra = {}) => ({ id, position: { x: 0, y: 0 }, data: { kind, title: id, projectId: 'p', ...extra } });
const edge = (source, target) => ({ id: `${source}-${target}`, source, target });

test('reference inputs are local to the connected branch', () => {
  const nodes = [node('a', 'assets', { assets: [asset('a')] }), node('b', 'assets', { assets: [asset('b')] }), node('g1', 'imageGen'), node('g2', 'imageGen')];
  const edges = [edge('a', 'g1'), edge('b', 'g2')];
  assert.deepEqual(getNodeInputs('g1', nodes, edges, 'p').assets.map(a => a.id), ['a']);
  assert.deepEqual(getNodeInputs('g2', nodes, edges, 'p').assets.map(a => a.id), ['b']);
  assert.deepEqual(getNodeInputs('g1', nodes, [], 'p').assets, []);
});

test('a unified image output supplies the next video node directly', () => {
  const nodes = [node('image', 'imageGen', { outputAssetId: 'generated-image', outputUrl: '/image.jpg' }), node('video', 'videoGen')];
  assert.equal(getNodeInputs('video', nodes, [edge('image', 'video')], 'p').assets[0].id, 'generated-image');
});

test('removing an image reference never removes the connected text prompt', () => {
  const reference = asset('portrait');
  const nodes = [
    node('image-source', 'assets', { assets: [reference] }),
    node('text', 'prompt', { prompt: '画面风格', assets: [reference] }),
    node('image', 'imageGen'),
    node('video', 'videoGen'),
  ];
  const edges = [edge('image-source', 'image'), edge('text', 'image'), edge('image-source', 'video'), edge('text', 'video')];
  const afterImage = removeInputReference('image', nodes, edges, { assetId: 'portrait' });
  assert.deepEqual(afterImage.map((item) => item.id), ['text-image', 'image-source-video', 'text-video']);
  assert.deepEqual(removeInputReference('image', nodes, edges, { sourceId: 'text' }).map((item) => item.id), ['image-source-image', 'image-source-video', 'text-video']);
  assert.deepEqual(removeInputReference('video', nodes, edges, { assetId: 'portrait' }).map((item) => item.id), ['image-source-image', 'text-image', 'text-video']);
});

test('removing a generated image reference preserves a text edge with cached media', () => {
  const reference = asset('generated-portrait');
  const nodes = [
    node('generated', 'imageGen', { outputAssetId: reference.id }),
    node('text', 'prompt', { prompt: '保持角色一致', assets: [reference] }),
    node('next-image', 'imageGen'),
  ];
  const edges = [edge('generated', 'next-image'), edge('text', 'next-image')];
  assert.deepEqual(removeInputReference('next-image', nodes, edges, { assetId: reference.id }), [edge('text', 'next-image')]);
});

test('foreign-project assets cannot enter a request or migration', () => {
  const nodes = [node('source', 'assets', { assets: [asset('private', 'other')] }), node('g', 'imageGen')];
  assert.deepEqual(getNodeInputs('g', nodes, [edge('source', 'g')], 'p').assets, []);
  assert.throws(() => migrateUnifiedCanvas(nodes, [], 'p'), /其他项目/);
});

test('migration merges generation and result, reroutes outgoing edges, retains inputs', () => {
  const nodes = [node('ref', 'assets', { assets: [asset('input')] }), node('text', 'prompt', { prompt: 'description' }), node('image', 'imageGen'), node('result', 'imageResult', { outputAssetId: 'output' }), node('video', 'videoGen')];
  const edges = [edge('ref', 'text'), edge('text', 'image'), edge('image', 'result'), edge('result', 'video')];
  const migrated = migrateUnifiedCanvas(nodes, edges, 'p');
  assert.equal(migrated.nodes.length, 4);
  assert.equal(migrated.nodes.find(n => n.id === 'image').data.outputAssetId, 'output');
  assert.ok(migrated.edges.some(e => e.source === 'image' && e.target === 'video'));
  assert.ok(migrated.edges.some(e => e.source === 'ref' && e.target === 'image'));
  assert.ok(migrated.edges.every(e => e.source !== e.target));
  assert.equal(nodes.find(n => n.id === 'image').data.outputAssetId, undefined);
  assert.deepEqual(migrateUnifiedCanvas(migrated.nodes, migrated.edges, 'p'), migrated);
});

test('batch output migration preserves additional results and deduplicates references', () => {
  const nodes = [node('a', 'imageGen'), node('r1', 'imageResult', { outputAssetId: 'one' }), node('r2', 'imageResult', { outputAssetId: 'two' }), node('v', 'videoGen')];
  const migrated = migrateUnifiedCanvas(nodes, [edge('a', 'r1'), edge('a', 'r2'), edge('r1', 'v'), edge('a', 'v')], 'p');
  assert.ok(migrated.nodes.some(n => n.id === 'r2' && n.data.kind === 'imageGen' && n.data.outputAssetId === 'two'));
  assert.equal(getNodeInputs('v', migrated.nodes, migrated.edges, 'p').assets.length, 1);
});

test('prompt aliases retain attachment numbering and reject missing references', () => {
  assert.equal(compilePrompt('让@图片2微笑', [asset('first'), asset('second')], [{ text: 'use cinematic lighting' }]), 'use cinematic lighting\n\n让@图片2微笑');
  assert.throws(() => compilePrompt('@图片2', [asset('first')], []), /没有连接/);
  assert.equal(compilePrompt('', [], [{ text: 'connected text' }]), 'connected text');
});
