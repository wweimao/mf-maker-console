// Exercises the actual Windows CLI + MCP + Docker binary channel using tiny synthetic media.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
const cwd = fileURLToPath(new URL('../', import.meta.url));
const launcher = fileURLToPath(new URL('./agent.mjs', import.meta.url));
function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
    child.once('error', reject); child.once('close', code => code === 0 ? resolve(JSON.parse(stdout)) : reject(new Error(stderr || `exit ${code}`)));
  });
}
const directory = await mkdtemp(join(tmpdir(), 'mf-host-download-'));
let fixture; let child; let lines;
try {
  fixture = await run('docker', ['compose', 'exec', '-T', 'gateway', 'node', 'download-fixture.mjs', 'create']);
  const { projectId, assets } = fixture;
  const input = { projectId, assetId: assets[0].id, outputPath: join(directory, '命令行图片.png') };
  const single = await run(process.execPath, [launcher, 'download_asset', '--json', JSON.stringify(input)]);
  assert.equal(single.saved, true); assert.equal(single.sha256, assets[0].sha256);
  assert.deepEqual(await readFile(input.outputPath), Buffer.from(assets[0].bytes, 'base64'));
  await assert.rejects(run(process.execPath, [launcher, 'download_asset', '--json', JSON.stringify(input)]), /已存在/);
  child = spawn(process.execPath, [launcher, 'mcp'], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  lines = createInterface({ input: child.stdout });
  const pending = new Map(); let id = 0;
  lines.on('line', line => {
    const response = JSON.parse(line); const settle = pending.get(response.id);
    if (settle) { pending.delete(response.id); settle(response); }
  });
  function request(method, params) {
    const requestId = ++id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`MCP timeout: ${method}`)); }, 45000);
      pending.set(requestId, response => { clearTimeout(timer); if (response.error) reject(new Error(response.error.message)); else resolve(response.result); });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }) + '\n');
    });
  }
  await request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'download-smoke', version: '1' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  assert.equal((await request('tools/list', {})).tools.length, 30);
  const call = async (name, args) => {
    const result = await request('tools/call', { name, arguments: args });
    if (result.isError) throw new Error(result.content.map(c => c.text || '').join('\n'));
    return JSON.parse(result.content[0].text);
  };
  const mcpSingle = await call('download_asset', { projectId, assetId: assets[1].id, outputPath: join(directory, 'MCP图片.png') });
  assert.equal(mcpSingle.saved, true); assert.equal(mcpSingle.sha256, assets[1].sha256);
  const [zipResult, status] = await Promise.all([
    call('download_zip', { projectId, assetIds: assets.map(a => a.id), outputPath: join(directory, '批量结果.zip') }),
    call('status', {}),
  ]);
  assert.equal(zipResult.saved, true); assert.equal(zipResult.assetCount, 2); assert.equal(status.storage, 'ready');
  const zip = await readFile(zipResult.outputPath);
  assert.equal(zip.readUInt32LE(), 0x04034b50); assert.equal(zip.readUInt16LE(zip.length - 12), 2);
  for (const asset of assets) assert(zip.includes(Buffer.from(asset.bytes, 'base64')));
  // Invalid project rejected locally, before a company API could be contacted.
  await assert.rejects(call('download_asset', { projectId: '../other', assetId: assets[0].id, outputPath: join(directory, 'wrong-project.png') }));
  assert(!(await readdir(directory)).some(name => name.endsWith('.part') || name === 'wrong-project.png'));
  console.log('PASS: real host CLI single download, no-overwrite, MCP 30 tools, MCP single + two-file ZIP, bytes/SHA256, concurrent status, project isolation and partial cleanup. No company calls or paid generation.');
} finally {
  if (child && child.exitCode === null) {
    await new Promise(resolve => { child.once('close', resolve); child.stdin.end(); });
  }
  lines?.close();
  if (fixture) await run('docker', ['compose', 'exec', '-T', 'gateway', 'node', 'download-fixture.mjs', 'cleanup', fixture.projectId]);
  // Verify this exact test directory is still inside the intended temporary root.
  const target = resolve(directory); const inside = relative(resolve(tmpdir()), target);
  assert(inside && !inside.startsWith('..') && !isAbsolute(inside) && inside.startsWith('mf-host-download-'));
  await rm(target, { recursive: true, force: true });
}
