import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssetUrlResolver, normalizeAssetUrl } from '../lib/asset-url.ts';

test('relative asset URLs resolve to Maker, not localhost, and preserve signed queries', () => {
  assert.equal(normalizeAssetUrl('/media/a.jpg?signature=a%2Bb'), 'http://192.168.100.16:3000/media/a.jpg?signature=a%2Bb');
  assert.equal(normalizeAssetUrl('https://cdn.example/a.jpg?signature=x'), 'https://cdn.example/a.jpg?signature=x');
  assert.equal(normalizeAssetUrl('javascript:alert(1)'), '');
  assert.equal(normalizeAssetUrl('/local-api/projects/p/media/a/file'), '/local-api/projects/p/media/a/file');
});

test('same asset coalesces requests, isolates projects and refreshes failed or expired URLs', async () => {
  let time = 1000;
  const calls = [];
  const resolve = createAssetUrlResolver(async (path) => { calls.push(path); return { url: `https://cdn.example/image?version=${calls.length}` }; }, () => time);
  const pair = await Promise.all([resolve('p', 'a/b'), resolve('p', 'a/b')]);
  assert.equal(calls.length, 1);
  assert.equal(pair[0], pair[1]);
  assert.match(calls[0], /a%2Fb\/url$/);
  await resolve('other', 'a/b');
  assert.equal(calls.length, 2);
  assert.equal(await resolve('p', 'a/b'), pair[0]);
  assert.notEqual(await resolve('p', 'a/b', true), pair[0]);
  time += 61000;
  await resolve('p', 'a/b');
  assert.equal(calls.length, 4);
});

test('failed reads do not poison retry cache; empty URLs are not treated as success', async () => {
  let calls = 0;
  const resolve = createAssetUrlResolver(async () => { calls += 1; return { url: calls === 1 ? '' : '/valid.jpg' }; });
  await assert.rejects(resolve('p', 'a'), /没有返回/);
  assert.equal(await resolve('p', 'a'), 'http://192.168.100.16:3000/valid.jpg');
  await assert.rejects(resolve('', 'a'), /缺少/);
});

test('restoring a large canvas uses at most four concurrent link reads', async () => {
  let active = 0;
  let max = 0;
  const resolve = createAssetUrlResolver(async () => {
    max = Math.max(max, ++active);
    await new Promise((done) => setTimeout(done, 2));
    active -= 1;
    return { url: '/asset.jpg' };
  });
  await Promise.all(Array.from({ length: 12 }, (_, index) => resolve('p', String(index))));
  assert.equal(max, 4);
});
