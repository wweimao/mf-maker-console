import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { makeServer } from './mcp.mjs';

void test('MCP publishes and accepts upscale nodes/parameters/jobs while rejecting unsupported values', async () => {
  const calls = []; const server = makeServer(async (name, input) => { calls.push({ name, input }); return { ok: true }; });
  const client = new Client({ name: 'upscale-schema-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b);
  try {
    const { tools } = await client.listTools(); assert.equal(tools.length, 30);
    assert(tools.find(t => t.name === 'canvas_create_node').inputSchema.properties.kind.enum.includes('videoUpscale'));
    assert(tools.find(t => t.name === 'jobs').inputSchema.properties.type.enum.includes('video_super_resolution'));
    for (const name of ['canvas_get', 'canvas_read', 'canvas_create_node', 'canvas_update_node', 'canvas_connect', 'canvas_generate']) assert(tools.find(t => t.name === name).inputSchema.required.includes('canvasId'));
    const args = { projectId: 'p1', canvasId: 'canvas2', nodeId: 'upscale', requestId: 'create1', expectedRevision: 'rev', kind: 'videoUpscale', parameters: { outputResolution: '1080p', outputFps: 60, cropX: 50, cropY: 50, upscaleZoom: 0, scene: 'aigc', bitDepth: 10 } };
    assert(!(await client.callTool({ name: 'canvas_create_node', arguments: args })).isError);
    assert.deepEqual(calls[0], { name: 'canvas_create_node', input: args });
    const bad = await client.callTool({ name: 'canvas_create_node', arguments: { ...args, parameters: { outputFps: 120 } } });
    assert(bad.isError); assert.equal(calls.length, 1);
    assert(!(await client.callTool({ name: 'jobs', arguments: { projectId: 'p1', type: 'video_super_resolution' } })).isError);
    assert.equal(calls.at(-1).input.type, 'video_super_resolution');
  } finally { await client.close(); await server.close(); }
});

void test('node deletion is marked destructive, defaults to preview and validates explicit scope', async () => {
  const calls = []; const server = makeServer(async (name, input) => { calls.push({ name, input }); return { preview: true }; });
  const client = new Client({ name: 'delete-schema-test', version: '1' }); const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b);
  try {
    const tool = (await client.listTools()).tools.find(t => t.name === 'canvas_delete_nodes');
    assert.equal(tool.annotations.destructiveHint, true); assert.equal(tool.annotations.readOnlyHint, false);
    const args = { projectId: 'p', canvasId: 'c', requestId: 'delete', expectedRevision: 'r', nodeIds: ['a'] };
    assert(!(await client.callTool({ name: tool.name, arguments: args })).isError);
    assert.equal(calls[0].input.preview, true); assert.equal(calls[0].input.includeChildren, false);
    assert((await client.callTool({ name: tool.name, arguments: { ...args, nodeIds: [] } })).isError);
    assert((await client.callTool({ name: tool.name, arguments: { ...args, confirmDelete: false } })).isError);
    assert.equal(calls.length, 1);
  } finally { await client.close(); await server.close(); }
});

void test('management tools advertise validated schemas and forward explicit targets without hidden generation', async () => {
  const calls = []; const server = makeServer(async (name, input) => { calls.push({ name, input }); return { ok: true }; });
  const client = new Client({ name: 'management-schema-test', version: '1' }); const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b);
  try {
    const base = { projectId: 'p', canvasId: 'c', requestId: 'r1', expectedRevision: 'hash' };
    const examples = [
      ['upload_asset', { projectId: 'p', requestId: 'upload1', filePath: 'E:/素材/参考.png', tags: ['角色'] }],
      ['canvas_create', { projectId: 'p', canvasId: 'new', requestId: 'create1', title: '新画布' }],
      ['canvas_duplicate', { projectId: 'p', canvasId: 'c', targetCanvasId: 'new', requestId: 'dup1', title: '副本', expectedStorageRevision: 'storage' }],
      ['canvas_rename', { ...base, title: '新名', expectedStorageRevision: 'storage' }],
      ['canvas_delete_empty', { projectId: 'p', canvasId: 'empty', requestId: 'del1', expectedStorageRevision: 'storage', confirmDelete: true }],
      ['canvas_group', { ...base, nodeId: 'g', nodeIds: ['a', 'b'] }],
      ['canvas_ungroup', { ...base, groupIds: ['g'] }],
      ['canvas_arrange', { ...base, arrange: { layout: 'flow' } }],
    ];
    for (const [name, input] of examples) { const result = await client.callTool({ name, arguments: input }); assert(!result.isError, name); }
    assert.equal(calls.length, 8); assert.equal(calls.at(-1).input.preview, true);
    const bad = await client.callTool({ name: 'canvas_delete_empty', arguments: { ...examples[4][1], confirmDelete: false } }); assert(bad.isError);
    const single = await client.callTool({ name: 'canvas_group', arguments: { ...base, nodeId: 'g', nodeIds: ['a'] } }); assert(single.isError);
    const missing = await client.callTool({ name: 'canvas_arrange', arguments: { projectId: 'p' } }); assert(missing.isError);
    assert.equal(calls.length, 8);
  } finally { await client.close(); await server.close(); }
});
