import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { prepareDownload, savePreparedDownload } from '../scripts/agent-download.mjs';
import { DownloadRelay } from '../scripts/agent-download-relay.mjs';
import { prepareMediaDownload } from '../agent/downloads.mjs';
import { ExportJobs } from '../agent/exports.mjs';

const manifest = () => ({ state: 'ready_for_download', saved: false, projectId: 'p', assetId: 'a', assetCount: 1, download: { kind: 'asset', projectId: 'p', assetId: 'a', expectedBytes: 4 } });
const transport = bytes => () => ({ stream: Readable.from([bytes]), done: Promise.resolve(), cancel() {} });
async function fixture(fn) {
  const directory = await mkdtemp(path.join(tmpdir(), 'agent-download-test-'));
  try { await fn(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
test('host validates output paths, refuses existing files and keeps the real path out of Docker arguments', async () => fixture(async directory => {
  for (const outputPath of ['relative.png', directory + path.sep, '']) await assert.rejects(prepareDownload('download_asset', { outputPath }));
  await assert.rejects(prepareDownload('download_zip', { outputPath: path.join(directory, 'wrong.png') }), /.zip/);
  await assert.rejects(prepareDownload('download_asset', { outputPath: path.join(directory, 'CON.png') }));
  const outputPath = path.join(directory, '中文图片.png'); const prepared = await prepareDownload('download_asset', { projectId: 'p', assetId: 'a', outputPath });
  assert.equal(prepared.backendInput.outputPath, 'host-managed'); assert.equal(prepared.outputPath, outputPath);
  await writeFile(outputPath, 'keep'); await assert.rejects(prepareDownload('download_asset', { outputPath }), /不会覆盖/);
}));

test('host saves exact binary bytes and SHA256, with no partial files left behind', async () => fixture(async directory => {
  const bytes = Buffer.from([0, 255, 1, 2]); const outputPath = path.join(directory, 'output', '音视频.bin');
  const prepared = await prepareDownload('download_asset', { projectId: 'p', assetId: 'a', outputPath });
  const result = await savePreparedDownload(prepared, manifest(), '.', { transport: transport(bytes) });
  assert.deepEqual(await readFile(outputPath), bytes); assert.equal(result.saved, true); assert.equal(result.bytes, 4);
  assert.equal(result.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(await readdir(path.dirname(outputPath)), ['音视频.bin']);
}));

test('truncated, mismatched-project and failed downloads never publish a finished file', async () => fixture(async directory => {
  const prepared = await prepareDownload('download_asset', { projectId: 'p', assetId: 'a', outputPath: path.join(directory, 'out.bin') });
  await assert.rejects(savePreparedDownload(prepared, { ...manifest(), projectId: 'other' }, '.', { transport: transport(Buffer.alloc(4)) }), /项目/);
  await assert.rejects(savePreparedDownload(prepared, manifest(), '.', { transport: transport(Buffer.alloc(3)) }), /不完整/);
  await assert.rejects(savePreparedDownload(prepared, manifest(), '.', { transport: () => ({ stream: Readable.from([Buffer.alloc(4)]), done: Promise.reject(new Error('gateway disconnected')), cancel() {} }) }), /disconnected/);
  assert.deepEqual(await readdir(directory), []);
}));

test('concurrent Agents cannot overwrite the same destination', async () => fixture(async directory => {
  const input = { projectId: 'p', assetId: 'a', outputPath: path.join(directory, 'same.bin') };
  const [a, b] = await Promise.all([prepareDownload('download_asset', input), prepareDownload('download_asset', input)]);
  const results = await Promise.allSettled([savePreparedDownload(a, manifest(), '.', { transport: transport(Buffer.alloc(4, 1)) }), savePreparedDownload(b, manifest(), '.', { transport: transport(Buffer.alloc(4, 2)) })]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const saved = await readFile(input.outputPath); assert(saved.equals(Buffer.alloc(4, 1)) || saved.equals(Buffer.alloc(4, 2)));
  assert.deepEqual(await readdir(directory), ['same.bin']);
}));

test('cancelled download removes partial data and closes its transport', async () => fixture(async directory => {
  const prepared = await prepareDownload('download_asset', { projectId: 'p', assetId: 'a', outputPath: path.join(directory, 'cancel.bin') });
  const controller = new AbortController(); let cancelled = false; let started;
  const ready = new Promise(resolve => { started = resolve; });
  const task = savePreparedDownload(prepared, manifest(), '.', { signal: controller.signal, transport: (_cwd, _descriptor, _timeout, signal) => {
    const stream = new PassThrough(); started(); stream.write(Buffer.from('ab'));
    const done = new Promise((_, reject) => signal.addEventListener('abort', () => { cancelled = true; stream.destroy(); reject(new Error('cancelled')); }, { once: true }));
    return { stream, done, cancel: () => { cancelled = true; stream.destroy(); } };
  } });
  const rejected = assert.rejects(task); await ready; controller.abort(); await rejected;
  assert(cancelled); assert.deepEqual(await readdir(directory), []);
}));

test('MCP relay keeps other tool responses moving while a file is downloading', async () => fixture(async directory => {
  const sent = []; let complete;
  const relay = new DownloadRelay(message => sent.push(message), async () => new Promise(resolve => { complete = resolve; }));
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'download_asset', arguments: { projectId: 'p', assetId: 'a', outputPath: path.join(directory, 'out.bin') } } };
  assert.equal((await relay.prepare(call)).params.arguments.outputPath, 'host-managed');
  relay.receive({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(manifest()) }] } });
  relay.receive({ jsonrpc: '2.0', id: 2, result: { ok: true } }); assert.equal(sent[0].id, 2);
  complete({ saved: true, outputPath: call.params.arguments.outputPath }); await relay.settle();
  assert.equal(sent[1].id, 1); assert.equal(JSON.parse(sent[1].result.content[0].text).saved, true); assert.equal(relay.contexts.size, 0);
}));

test('backend asset download uses the existing MinIO copy and rejects hostless or cross-project responses', async () => {
  const calls = []; const service = { ensureArchived: async (projectId, assetId) => { calls.push([projectId, assetId]); return { projectId, id: assetId, objectKey: 'private-object', mimeType: 'video/mp4' }; }, storage: { bucket: 'media', client: { statObject: async () => ({ size: 4 }) } } };
  const input = { projectId: 'p', assetId: 'a', outputPath: 'host-managed' };
  const result = await prepareMediaDownload(service, 'download_asset', input); assert.equal(result.saved, false); assert.equal(result.download.expectedBytes, 4); assert.deepEqual(calls, [['p', 'a']]);
  await assert.rejects(prepareMediaDownload(service, 'download_asset', { ...input, outputPath: 'C:/fake/file.mp4' }), /启动器/);
  service.ensureArchived = async () => ({ projectId: 'other', id: 'a' }); await assert.rejects(prepareMediaDownload(service, 'download_asset', input), /归属/);
});

test('ZIP from a group uses its real members and own outputs, excludes unselected references, and refuses stale/unfinished results', async () => {
  const canvas = { projectId: 'p', nodes: [
    { id: 'g', position: { x: 0, y: 0 }, data: { kind: 'group', title: 'group', projectId: 'p' } },
    { id: 'v', parentId: 'g', position: { x: 0, y: 0 }, data: { kind: 'videoGen', title: '镜头01', projectId: 'p', status: 'succeeded', outputAssetId: 'video1' } },
    { id: 't', parentId: 'g', position: { x: 0, y: 0 }, data: { kind: 'prompt', title: 'text', projectId: 'p' } },
    { id: 'ref', position: { x: 0, y: 0 }, data: { kind: 'assets', title: 'ref', projectId: 'p', assets: [{ id: 'ref1', projectId: 'p', name: '参考' }] } },
  ], edges: [{ id: 'input', source: 'ref', target: 'v' }] };
  let selected;
  const service = { getCanvas: async () => ({ revision: 'r1', canvas }), exports: { create: (projectId, items) => { selected = items; return { id: 'export1' }; } } };
  const input = { projectId: 'p', canvasId: 'c', nodeIds: ['g'], expectedRevision: 'r1', outputPath: 'host-managed' };
  const result = await prepareMediaDownload(service, 'download_zip', input); assert.deepEqual(selected, [{ id: 'video1', name: '镜头01' }]); assert.equal(result.canvasRevision, 'r1');
  await assert.rejects(prepareMediaDownload(service, 'download_zip', { ...input, expectedRevision: 'old' }), /画布已改变/);
  await assert.rejects(prepareMediaDownload(service, 'download_zip', { ...input, assetIds: ['a'] }), /不能混用/);
  canvas.nodes[1].data.status = 'failed'; await assert.rejects(prepareMediaDownload(service, 'download_zip', input), /未完成/);
});

test('ZIP deduplicates asset IDs and retains actual media names when none were provided', async () => {
  const jobs = new ExportJobs(async (projectId, id) => ({ projectId, id, name: '原视频.mp4', mimeType: 'video/mp4' }), () => Readable.from(['data']));
  const result = await prepareMediaDownload({ exports: jobs }, 'download_zip', { projectId: 'p', assetIds: ['a', 'a'], outputPath: 'host-managed' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(result.assetCount, 1); assert.equal(jobs.get('p', result.download.exportId).entries[0].name, '原视频.mp4');
});
