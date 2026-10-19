import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { MediaPreviews } from './previews.mjs';

function storage(original) {
  const objects = new Map(); let originalReads = 0;
  return { bucket: 'test', objects, reads: () => originalReads, client: {
    statObject: async () => ({ size: original.length, etag: 'version1' }),
    getObject: async (bucket, key) => {
      if (key.endsWith('/original')) { originalReads++; return Readable.from([original]); }
      if (objects.has(key)) return Readable.from([objects.get(key)]);
      throw Object.assign(new Error('missing'), { code: 'NoSuchKey' });
    },
    putObject: async (bucket, key, bytes) => objects.set(key, bytes),
  } };
}
const metadata = id => ({ id, projectId: 'p', mimeType: 'image/png', objectKey: `projects/p/media/${id}/original` });
test('4K original remains unchanged, bounded preview is WebP and concurrent identical requests coalesce', async () => {
  const original = await sharp({ create: { width: 4096, height: 2048, channels: 3, background: '#408080' } }).png().toBuffer();
  const store = storage(original); const previews = new MediaPreviews(store);
  const [a, b] = await Promise.all([previews.get('p', 'a', metadata('a')), previews.get('p', 'a', metadata('a'))]);
  assert.equal(a, b); assert.equal(store.reads(), 1);
  const image = await sharp(a).metadata(); assert.equal(image.format, 'webp'); assert.equal(image.width, 384); assert.equal(image.height, 192);
  assert.equal((await sharp(original).metadata()).width, 4096);
  await previews.get('p', 'a', metadata('a')); assert.equal(store.reads(), 1);
  assert.equal(previews.pending.size, 0); assert.equal(store.objects.size, 1);
});
test('preview sizes, source limits and project isolation are enforced, corrupt images do not poison queue', async () => {
  const store = storage(Buffer.from('corrupt')); const previews = new MediaPreviews(store);
  assert.throws(() => previews.get('other', 'a', metadata('a')), /归属/);
  assert.throws(() => previews.get('p', 'a', metadata('a'), 9999), /尺寸/);
  assert.throws(() => previews.get('p', 'a', { ...metadata('a'), mimeType: 'image/svg+xml' }), /不支持/);
  await assert.rejects(previews.get('p', 'a', metadata('a')));
  await assert.rejects(previews.get('p', 'b', metadata('b'))); assert.equal(previews.pending.size, 0);
  store.client.statObject = async () => ({ size: 33 * 1024 * 1024, etag: 'big' });
  await assert.rejects(previews.get('p', 'c', metadata('c')), /过大/);
});
