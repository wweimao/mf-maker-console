import test from 'node:test';
import assert from 'node:assert/strict';
import { filterLibraryAssets, libraryTags, loadProjectLibrary, refreshedLibraryAssets } from '../lib/asset-library.ts';

const item = (id, type = 'image', tags = []) => ({ id, type, tags, name: `素材 ${id}`, projectId: 'p' });
const filter = { query: '', type: 'all', tag: '', untagged: false };

test('loads all 544 assets, including images after the first 60', async () => {
  const library = { image: Array.from({ length: 532 }, (_, i) => item(`i${i}`, 'image', i === 531 ? ['庞德'] : [])), video: Array.from({ length: 2 }, (_, i) => item(`v${i}`, 'video')), audio: Array.from({ length: 10 }, (_, i) => item(`a${i}`, 'audio')) };
  const requests = [];
  const progress = [];
  const result = await loadProjectLibrary('p', async (path) => {
    const url = new URL(path, 'http://example.test');
    requests.push(path);
    assert.equal(url.searchParams.get('libraryOnly'), 'true');
    const type = url.searchParams.get('type');
    const offset = Number(url.searchParams.get('cursor') || 0);
    const values = library[type];
    return { items: values.slice(offset, offset + 60), nextCursor: offset + 60 < values.length ? String(offset + 60) : null };
  }, { onProgress: (assets) => progress.push(assets.length) });
  assert.equal(result.assets.length, 544);
  assert.deepEqual(result.errors, []);
  assert.equal(requests.length, 11);
  assert.equal(progress.at(-1), 544);
  assert.deepEqual(filterLibraryAssets(result.assets, { ...filter, query: '庞德' }).map(a => a.id), ['i531']);
});

test('cursor tokens are encoded and overlapping pages do not duplicate assets', async () => {
  const result = await loadProjectLibrary('p', async (path) => {
    const url = new URL(path, 'http://example.test');
    if (url.searchParams.get('type') !== 'image') return { items: [] };
    if (!url.searchParams.has('cursor')) return { items: [item('one')], nextCursor: 'a+/= token' };
    assert.equal(url.searchParams.get('cursor'), 'a+/= token');
    return { items: [item('one'), item('two')], nextCursor: null };
  });
  assert.equal(result.assets.length, 2);
});

test('a failed type preserves other types and reports incomplete loading', async () => {
  const result = await loadProjectLibrary('p', async (path) => {
    const type = new URL(path, 'http://example.test').searchParams.get('type');
    if (type === 'image') throw new Error('请求超时');
    return { items: [item(type, type)] };
  });
  assert.equal(result.assets.length, 2);
  assert.deepEqual(result.errors, ['图片：请求超时']);
});

test('a partial background refresh retains prior items while accepting updated ones', () => {
  const previous = [item('image-old'), item('video-old', 'video')];
  const newer = [{ ...item('image-old'), tags: ['更新'] }, item('image-new')];
  assert.deepEqual(refreshedLibraryAssets(previous, newer, ['视频：请求超时'], true).map((asset) => asset.id), ['image-old', 'video-old', 'image-new']);
  assert.deepEqual(refreshedLibraryAssets(previous, newer, ['视频：请求超时'], true)[0].tags, ['更新']);
  assert.deepEqual(refreshedLibraryAssets(previous, newer, [], true), newer);
  assert.deepEqual(refreshedLibraryAssets(previous, newer, ['视频：请求超时'], false), newer);
});

test('repeated cursor reports an error instead of looping forever', async () => {
  let imageCalls = 0;
  const result = await loadProjectLibrary('p', async (path) => {
    if (!path.includes('type=image')) return { items: [] };
    imageCalls += 1;
    return { items: [item('one')], nextCursor: 'same' };
  });
  assert.equal(imageCalls, 2);
  assert.match(result.errors[0], /游标重复/);
});

test('stale responses cannot publish assets after switching projects', async () => {
  let current = true;
  let published = 0;
  const result = await loadProjectLibrary('p', async () => { current = false; return { items: [item('one')], nextCursor: 'more' }; }, { isCurrent: () => current, onProgress: () => { published += 1; } });
  assert.equal(published, 0);
  assert.equal(result.assets.length, 0);
});

test('name/tag search combines with type, exact tag, and unclassified filters', () => {
  const assets = [item('one', 'image', ['庞德', '特写']), item('two', 'video', ['庞德']), item('three', 'audio')];
  assert.deepEqual(filterLibraryAssets(assets, { ...filter, query: '#庞德 特写' }).map(a => a.id), ['one']);
  assert.deepEqual(filterLibraryAssets(assets, { ...filter, query: '庞德', type: 'video' }).map(a => a.id), ['two']);
  assert.equal(filterLibraryAssets(assets, { ...filter, tag: '庞' }).length, 0);
  assert.deepEqual(filterLibraryAssets(assets, { ...filter, untagged: true }).map(a => a.id), ['three']);
  assert.deepEqual(filterLibraryAssets(assets, { ...filter, query: 'THREE' }).map(a => a.id), ['three']);
  assert.equal(new Map(libraryTags(assets, 'all')).get('庞德'), 2);
  assert.equal(new Map(libraryTags(assets, 'image')).get('庞德'), 1);
});
