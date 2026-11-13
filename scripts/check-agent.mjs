// Verifies the exact host-side MCP launch command, using read-only tools only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const child = spawn(process.execPath, [fileURLToPath(new URL('./agent.mjs', import.meta.url)), 'mcp'], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
const pending = new Map();
let nextId = 1; let buffer = '';
child.stdout.on('data', (chunk) => {
  buffer += chunk.toString();
  while (buffer.includes('\n')) {
    const index = buffer.indexOf('\n'); const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    try { const response = JSON.parse(line); const settle = pending.get(response.id); if (settle) { pending.delete(response.id); settle(response); } }
    catch { console.error('Non-JSON output received from MCP'); process.exitCode = 1; }
  }
});
function request(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP timed out: ${method}`)); }, 15000);
    pending.set(id, (message) => { clearTimeout(timer); message.error ? reject(new Error(message.error.message)) : resolve(message.result); });
    send({ jsonrpc: '2.0', id, method, params });
  });
}
try {
  const handshake = await request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'local-host-check', version: '1.0.0' } });
  assert.equal(handshake.serverInfo.name, 'mf-canvas-local');
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const listed = await request('tools/list', {}); assert.equal(listed.tools.length, 30);
  assert.equal(listed.tools.find(t => t.name === 'canvas_delete_nodes').annotations.destructiveHint, true);
  for (const name of ['upload_asset', 'canvas_group', 'canvas_ungroup', 'canvas_arrange', 'canvas_create', 'canvas_duplicate', 'canvas_rename', 'canvas_delete_empty']) assert(listed.tools.some(t => t.name === name));
  assert(listed.tools.some((tool) => tool.name === 'canvas_generate'));
  assert(listed.tools.find((tool) => tool.name === 'canvas_create_node').inputSchema.properties.kind.enum.includes('videoUpscale'));
  assert(listed.tools.find((tool) => tool.name === 'jobs').inputSchema.properties.type.enum.includes('video_super_resolution'));
  const result = await request('tools/call', { name: 'status', arguments: {} }); assert(!result.isError);
  console.log('PASS: host MCP launcher, initialize, tools/list (30), tools/call status.');
} finally { child.stdin.end(); }
