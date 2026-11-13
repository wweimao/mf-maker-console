// Integration checks use only isolated synthetic objects, never company APIs or paid generation.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Storage } from './storage.mjs';
import sharp from 'sharp';

const storage = new Storage();
const projectId = `smoke-${randomUUID()}`;
const prefix = `projects/${projectId}/`;
const headers = { Authorization: `Bearer ${readFileSync('/secrets/agent-token', 'utf8').trim()}`, 'Content-Type': 'application/json' };
const api = (path, init = {}) => fetch(`http://127.0.0.1:3000/local-api${path}`, { ...init, headers: { ...headers, ...init.headers } });
try {
  const versioning = await storage.client.getBucketVersioning(storage.bucket);
  assert.equal(versioning.Status, 'Enabled');
  assert.equal((await fetch('http://127.0.0.1:3000/local-api/status')).status, 401);
  assert.equal((await fetch('http://127.0.0.1:3000/local-api/status', { headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' } })).status, 401);
  const canvas = { version: 3, projectId, nodes: [], edges: [] };
  const savedResponse = await api(`/projects/${projectId}/canvas`, { method: 'PUT', body: JSON.stringify({ canvas }) });
  assert.equal(savedResponse.status, 200); const saved = await savedResponse.json();
  assert.deepEqual((await (await api(`/projects/${projectId}/canvas`)).json()).canvas, canvas);
  const repeated = await (await api(`/projects/${projectId}/canvas`, { method: 'PUT', body: JSON.stringify({ canvas }) })).json();
  assert.equal(repeated.revision, saved.revision);
  assert.equal((await api(`/projects/${projectId}/canvas`, { method: 'PUT', body: JSON.stringify({ canvas, title: 'different' }) })).status, 409);
  assert.equal((await api(`/projects/${projectId}/canvas`, { method: 'PUT', body: JSON.stringify({ canvas, baseRevision: saved.revision }) })).status, 200);
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#408080' } }).png().toBuffer();
  const objectKey = `${prefix}media/testimage/original`;
  await storage.client.putObject(storage.bucket, objectKey, bytes, bytes.length, { 'Content-Type': 'image/png' });
  await storage.put(`${prefix}media/testimage/metadata.json`, { projectId, id: 'testimage', objectKey, mimeType: 'image/png' });
  const image = await api(`/projects/${projectId}/media/testimage/file`);
  assert.equal(image.status, 200); assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);
  const previewResponse = await api(`/projects/${projectId}/media/testimage/preview?size=192`);
  assert.equal(previewResponse.status, 200); assert.equal(previewResponse.headers.get('content-type'), 'image/webp');
  assert((await previewResponse.arrayBuffer()).byteLength > 0);
  assert.equal((await api(`/projects/${projectId}/media/testimage/preview?size=4096`)).status, 400);
  const range = await api(`/projects/${projectId}/media/testimage/file`, { headers: { Range: 'bytes=2-9' } });
  assert.equal(range.status, 206); assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(2, 10));
  const prepared = await (await api(`/projects/${projectId}/exports`, { method: 'POST', body: JSON.stringify({ assets: [{ id: 'testimage', name: '测试图片' }] }) })).json();
  let exportStatus;
  for (let i = 0; i < 100; i++) {
    exportStatus = await (await api(`/projects/${projectId}/exports/${prepared.id}`)).json();
    if (exportStatus.state !== 'preparing') break;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(exportStatus.state, 'ready');
  const zipped = await api(`/projects/${projectId}/exports/${prepared.id}/file?name=${encodeURIComponent('测试画布-素材.zip')}`);
  assert.equal(zipped.headers.get('content-type'), 'application/zip');
  assert.match(zipped.headers.get('content-disposition'), /filename\*=UTF-8''%E6%B5%8B%E8%AF%95%E7%94%BB%E5%B8%83-%E7%B4%A0%E6%9D%90\.zip/);
  const zip = Buffer.from(await zipped.arrayBuffer());
  assert.equal(zip.readUInt32LE(), 0x04034b50); assert.equal(zip.readUInt16LE(zip.length - 22 + 10), 1);
  assert.ok(zip.includes(bytes));
  assert.equal((await api(`/projects/other/exports/${prepared.id}`)).status, 404);
  const source = createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': bytes.length }); res.end(bytes); });
  await new Promise((resolve) => source.listen(0, '127.0.0.1', resolve));
  try {
    const origin = `http://127.0.0.1:${source.address().port}`;
    process.env.MEDIA_ORIGINS = origin;
    const archived = await storage.archive(projectId, { id: 'downloaded', projectId, type: 'image', mimeType: 'image/png', name: 'synthetic.png' }, `${origin}/test.png`);
    assert.equal(archived.sizeBytes, bytes.length);
    assert.deepEqual(Buffer.from(await (await api(`/projects/${projectId}/media/downloaded/file`)).arrayBuffer()), bytes);
    await assert.rejects(storage.archive(projectId, { id: 'bad', projectId, type: 'image' }, 'http://169.254.169.254/latest/meta-data/'), /允许/);
  } finally { await new Promise((resolve) => source.close(resolve)); }
  const client = new Client({ name: 'smoke-test', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: ['/app/agent/mcp.mjs'], stderr: 'pipe' });
  await client.connect(transport);
  try {
    const tools = await client.listTools();
    assert.equal(tools.tools.length, 30);
    assert(tools.tools.some((tool) => tool.name === 'canvas_generate'));
    assert(tools.tools.some((tool) => tool.name === 'generate_video'));
    assert(tools.tools.find((tool) => tool.name === 'canvas_create_node').inputSchema.properties.kind.enum.includes('videoUpscale'));
    assert(tools.tools.find((tool) => tool.name === 'jobs').inputSchema.properties.type.enum.includes('video_super_resolution'));
    const status = await client.callTool({ name: 'status', arguments: {} });
    assert.equal(status.isError, undefined); assert.match(status.content[0].text, /ready/);
  } finally { await client.close(); }
  console.log('PASS: versioned JSON, meaningful canvas conflicts, idempotent saves, ZIP export, media download/archive/readback, byte ranges, blocked unknown media hosts, authentication, MCP handshake, 30 tools and status. No paid tasks.');
} finally {
  // Remove only versions created in this random diagnostic namespace.
  for await (const object of storage.client.listObjects(storage.bucket, prefix, true, { IncludeVersion: true })) {
    if (object.name?.startsWith(prefix)) await storage.client.removeObject(storage.bucket, object.name, { versionId: object.versionId });
  }
}
