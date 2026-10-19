import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { makeServer } from './mcp.mjs';

test('MCP publishes and accepts upscale nodes/parameters/jobs while rejecting unsupported values', async () => {
  const calls = []; const server = makeServer(async (name, input) => { calls.push({ name, input }); return { ok: true }; });
  const client = new Client({ name: 'upscale-schema-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b);
  try {
    const { tools } = await client.listTools(); assert.equal(tools.length, 18);
    assert(tools.find(t => t.name === 'canvas_create_node').inputSchema.properties.kind.enum.includes('videoUpscale'));
    assert(tools.find(t => t.name === 'jobs').inputSchema.properties.type.enum.includes('video_super_resolution'));
    const args = { projectId: 'p1', canvasId: 'canvas2', nodeId: 'upscale', requestId: 'create1', expectedRevision: 'rev', kind: 'videoUpscale', parameters: { outputResolution: '1080p', outputFps: 60, cropX: 50, cropY: 50, upscaleZoom: 0, scene: 'aigc', bitDepth: 10 } };
    assert(!(await client.callTool({ name: 'canvas_create_node', arguments: args })).isError);
    assert.deepEqual(calls[0], { name: 'canvas_create_node', input: args });
    const bad = await client.callTool({ name: 'canvas_create_node', arguments: { ...args, parameters: { outputFps: 120 } } });
    assert(bad.isError); assert.equal(calls.length, 1);
    assert(!(await client.callTool({ name: 'jobs', arguments: { projectId: 'p1', type: 'video_super_resolution' } })).isError);
    assert.equal(calls.at(-1).input.type, 'video_super_resolution');
  } finally { await client.close(); await server.close(); }
});
