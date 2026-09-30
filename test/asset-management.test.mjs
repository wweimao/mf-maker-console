import test from 'node:test';
import assert from 'node:assert/strict';
import { assetEndpoint, editAssetTags, saveAssetTags, assetManagementError } from '../lib/asset-management.ts';
import { getNodeInputs } from '../lib/canvas-graph.ts';
import { replaceNodeMedia } from '../lib/canvas-replace.ts';

const asset = { id: 'a/b', projectId: 'p', tags: ['角色', '旧标签'], type: 'image', name: 'picture.png', url: 'https://example.test/signed' };

test('adding tags preserves existing tags and deduplicates comma/newline input', () => {
  assert.deepEqual(editAssetTags(asset.tags, { kind: 'add', text: '角色， 新标签;人像\n测试,人像' }), ['角色', '旧标签', '新标签', '人像', '测试']);
  assert.throws(() => editAssetTags([], { kind: 'add', text: ' ， ;\n' }), /至少一个/);
});

test('renaming affects one tag only, preserves its order, and rejects a stale target', () => {
  assert.deepEqual(editAssetTags(asset.tags, { kind: 'rename', oldTag: '旧标签', name: '新标签' }), ['角色', '新标签']);
  assert.deepEqual(editAssetTags(asset.tags, { kind: 'rename', oldTag: '旧标签', name: '角色' }), ['角色']);
  assert.throws(() => editAssetTags(asset.tags, { kind: 'rename', oldTag: 'gone', name: '新标签' }), /已被修改/);
  assert.deepEqual(asset.tags, ['角色', '旧标签']);
});

test('tag update rereads server tags and sends only tags to the verified project-scoped endpoint', async () => {
  const requests = [];
  const updated = await saveAssetTags(async (path, init) => {
    requests.push({ path, init });
    return init ? { ...asset, tags: JSON.parse(init.body).tags.split(','), url: undefined } : { ...asset, tags: [...asset.tags, '后台新增'] };
  }, 'p', asset, { kind: 'add', text: '新增' });
  assert.equal(requests[0].path, '/projects/p/assets/a%2Fb');
  assert.equal(requests[0].init, undefined);
  assert.equal(requests[1].init.method, 'PATCH');
  assert.deepEqual(JSON.parse(requests[1].init.body), { tags: '角色,旧标签,后台新增,新增' });
  assert.equal(updated.url, asset.url);
  assert.equal(updated.name, 'picture.png');
});

test('rejects cross-project edits and mismatched server identities before any write', async () => {
  let calls = 0;
  assert.throws(() => assetEndpoint('other', asset), /其他项目/);
  await assert.rejects(saveAssetTags(async () => { calls++; return { ...asset, projectId: 'other' }; }, 'p', asset, { kind: 'add', text: 'new' }), /不匹配/);
  assert.equal(calls, 1);
  assert.match(assetManagementError(new Error('Forbidden (403)')), /没有操作/);
  assert.match(assetManagementError(new Error('401')), /登录已失效/);
});

test('permission denial is propagated without changing cached assets', async () => {
  await assert.rejects(saveAssetTags(async (_path, init) => { if (init) throw new Error('403'); return asset; }, 'p', asset, { kind: 'add', text: 'new' }), /403/);
  assert.deepEqual(asset.tags, ['角色', '旧标签']);
});

test('deleted reference nodes remain on the canvas but cannot supply generation inputs until replaced', () => {
  const source = { id: 'node', position: { x: 2, y: 3 }, data: { kind: 'assets', projectId: 'p', title: 'pic', mediaDeleted: true, assets: [asset] } };
  const edges = [{ id: 'e', source: 'node', target: 'generator' }];
  assert.deepEqual(getNodeInputs('generator', [source], edges, 'p').assets, []);
  const replaced = replaceNodeMedia(source, { ...asset, id: 'new' }, 'p');
  assert.equal(replaced.data.mediaDeleted, false);
  assert.equal(getNodeInputs('generator', [replaced], edges, 'p').assets[0].id, 'new');
  assert.equal(replaced.id, source.id);
});
