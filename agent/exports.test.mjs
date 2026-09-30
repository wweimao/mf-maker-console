import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { ExportJobs, exportFilename, exportZip } from './exports.mjs';
test('ZIP entry names are unique, safe and have media extensions', () => {
  assert.equal(exportFilename('../CON', 0, { mimeType: 'video/mp4' }), '001-_CON.mp4');
  assert.notEqual(exportFilename('视频', 0, { mimeType: 'video/mp4' }), exportFilename('视频', 1, { mimeType: 'video/mp4' }));
});
test('streams a single ZIP with every selected item, without buffering full media', async () => {
  const opened = []; const chunks = [];
  for await (const chunk of exportZip([{ name: '一', media: { id: 'a', mimeType: 'video/mp4' } }, { name: '二', media: { id: 'b', mimeType: 'image/png' } }], async (media) => { opened.push(media.id); return Readable.from([Buffer.from(`media-${media.id}`)]); })) chunks.push(chunk);
  const zip = Buffer.concat(chunks);
  assert.deepEqual(opened, ['a', 'b']); assert.equal(zip.readUInt32LE(), 0x04034b50);
  const end = zip.length - 22; assert.equal(zip.readUInt32LE(end), 0x06054b50); assert.equal(zip.readUInt16LE(end + 10), 2);
  assert.ok(zip.includes(Buffer.from('001-一.mp4'))); assert.ok(zip.includes(Buffer.from('002-二.png')));
});
test('export jobs are project-scoped, deduplicate IDs, and report missing media instead of silently omitting it', async () => {
  const jobs = new ExportJobs(async (projectId, id) => { if (id === 'bad') throw new Error('原文件过期'); return { projectId, id }; }, () => {});
  const created = jobs.create('p', [{ id: 'a' }, { id: 'a' }, { id: 'bad' }]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(jobs.status('p', created.id).total, 2);
  assert.equal(jobs.status('p', created.id).state, 'failed');
  assert.throws(() => jobs.stream('p', created.id), /未全部/);
  assert.throws(() => jobs.status('other', created.id), /不存在/);
  assert.throws(() => jobs.create('p', [{ id: '../outside' }]), /无效/);
});
