// Run in an isolated container. Only synthetic HTTP canvas state is mutated; no company calls.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const directory = await mkdtemp(join(tmpdir(), 'canvas-http-smoke-'));
const headers = { Authorization: `Bearer ${(await readFile('/secrets/agent-token', 'utf8')).trim()}`, 'Content-Type': 'application/json' };
const api = (path, input, method = input ? 'POST' : 'GET') => fetch(`http://127.0.0.1:3000/local-api${path}`, { method, headers, ...(input ? { body: JSON.stringify(input) } : {}) });
let child;
async function start() {
  child = spawn(process.execPath, ['--experimental-strip-types', 'server.mjs'], { env: { ...process.env, CANVAS_DATABASE: join(directory, 'canvas.sqlite'), CANVAS_DISABLE_BACKGROUND: '1' }, stdio: ['ignore', 'ignore', 'pipe'] });
  let errors = ''; child.stderr.on('data', chunk => { errors += chunk.toString(); });
  for (let attempt = 0; attempt < 600; attempt++) {
    if (child.exitCode !== null) throw new Error(`Isolated gateway exited: ${errors}`);
    try { if ((await api('/health')).ok) return; } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('Isolated gateway did not become healthy');
}
async function stop() { if (child && child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); } }
try {
  await start();
  const base = '/projects/transaction-smoke/canvases/check';
  const canvas = { projectId: 'transaction-smoke', nodes: Array.from({ length: 24 }, (_, i) => ({ id: `n${i}`, position: { x: i * 400, y: 0 }, data: { kind: 'prompt', title: `node ${i}`, prompt: 'base', projectId: 'transaction-smoke' } })), edges: [] };
  const savedResponse = await api(base, { canvas, title: 'isolated smoke', baseRevision: null }, 'PUT'); assert.equal(savedResponse.status, 200);
  const saved = await savedResponse.json();
  const requests = Array.from({ length: 24 }, (_, i) => ({ projectId: canvas.projectId, canvasId: 'check', nodeId: `n${i}`, requestId: `request${i}`, expectedRevision: saved.revision, prompt: `agent ${i}` }));
  const results = await Promise.all(requests.map(input => api('/tools/canvas_update_node', input)));
  assert(results.every(r => r.status === 200));
  const originalReceipt = await results[0].json();
  const read = await (await api('/tools/canvas_read', { projectId: canvas.projectId, canvasId: 'check' })).json();
  assert(read.nodes.every((n, i) => n.data.prompt === `agent ${i}`)); assert.equal(read.storage, 'sqlite');
  const conflict = await api('/tools/canvas_update_node', { ...requests[0], requestId: 'conflict', prompt: 'other edit' });
  assert.equal(conflict.status, 409); assert((await conflict.json()).conflicts.length > 0);
  await stop(); await start();
  const repeated = await (await api('/tools/canvas_update_node', requests[0])).json();
  assert.equal(repeated.applied, true); assert.equal(repeated.sequence, originalReceipt.sequence);
  const receipt = await (await api('/tools/request_status', { projectId: canvas.projectId, requestId: 'request0' })).json();
  assert.equal(receipt.revision, repeated.revision);
  const persisted = await (await api(base)).json(); assert.equal(persisted.sequence, 24);
  assert.equal((await (await api('/status')).json()).browserConnected, false);
  const deleteArgs = { projectId: canvas.projectId, canvasId: 'check', requestId: 'delete-check', expectedRevision: persisted.revision, nodeIds: ['n0'] };
  const cliPreview = await promisify(execFile)(process.execPath, ['cli.mjs', 'canvas_delete_nodes', JSON.stringify(deleteArgs)]);
  const preview = JSON.parse(cliPreview.stdout);
  assert.equal(preview.preview, true); assert.equal(preview.deletedNodeCount, 1);
  assert.equal((await (await api(base)).json()).revision, persisted.revision);
  assert.equal((await api('/tools/canvas_delete_nodes', { ...deleteArgs, preview: false })).status, 400);
  const deletion = await (await api('/tools/canvas_delete_nodes', { ...deleteArgs, preview: false, confirmDelete: true })).json();
  assert.equal(deletion.applied, true); assert.equal(deletion.mediaDeleted, false);
  assert.equal((await (await api(base)).json()).canvas.nodes.length, 23);
  await stop(); await start();
  assert.deepEqual(await (await api('/tools/canvas_delete_nodes', { ...deleteArgs, preview: false, confirmDelete: true })).json(), deletion);
  const mcp = new Client({ name: 'delete-smoke', version: '1' });
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: ['mcp.mjs'], stderr: 'pipe' }));
  try {
    const args = { ...deleteArgs, nodeIds: ['n1'], requestId: 'mcp-delete-check', expectedRevision: deletion.revision };
    const previewReply = await mcp.callTool({ name: 'canvas_delete_nodes', arguments: args });
    assert(!previewReply.isError); assert.equal(JSON.parse(previewReply.content[0].text).preview, true);
    const applyReply = await mcp.callTool({ name: 'canvas_delete_nodes', arguments: { ...args, preview: false, confirmDelete: true } });
    assert(!applyReply.isError); assert.equal(JSON.parse(applyReply.content[0].text).deletedNodeCount, 1);
    assert.equal((await (await api(base)).json()).canvas.nodes.length, 22);
    const current = await (await api(base)).json();
    const changed = structuredClone(current.canvas);
    Object.assign(changed.nodes.find(n => n.id === 'n2').data, { status: 'failed', error: 'InputTextSensitiveContentDetected', prompt: '审核台词' });
    assert.equal((await api(base, { canvas: changed, baseRevision: current.revision }, 'PUT')).status, 200);
    const reply = await mcp.callTool({ name: 'canvas_read', arguments: { projectId: canvas.projectId, canvasId: 'check' } });
    assert(!reply.isError);
    const masked = JSON.parse(reply.content[0].text).nodes.find(n => n.id === 'n2');
    assert.equal(masked.data.status, 'failed'); assert.equal(masked.data.error, '文本错误'); assert.equal(masked.data.prompt, '审核台词');
    const readCli = await promisify(execFile)(process.execPath, ['cli.mjs', 'canvas_read', JSON.stringify({ projectId: canvas.projectId, canvasId: 'check' })]);
    assert.equal(JSON.parse(readCli.stdout).nodes.find(n => n.id === 'n2').data.error, '文本错误');
    console.log('PASS: real CLI/MCP outward diagnostic masking retains failed state and user prompt.');
  } finally { await mcp.close(); }
  console.log('PASS: isolated CLI/MCP delete preview + apply, explicit confirmation, persisted replay after restart. No user canvas or media deleted.');
  await import('./smoke.mjs');
  console.log('PASS: isolated HTTP gateway, 24 concurrent agents, field conflicts, no browser, restart persistence, request replay and MCP. Production gateway unchanged.');
} finally { await stop(); await rm(directory, { recursive: true, force: true }); }
