#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { prepareUpload, transformMcpMessage } from './agent-upload.mjs';
import { prepareDownload, savePreparedDownload } from './agent-download.mjs';
import { DownloadRelay } from './agent-download-relay.mjs';

// Credentials stay in Docker. File paths and file writes stay on this host.
const args = process.argv.slice(2);
const cwd = fileURLToPath(new URL('../', import.meta.url));
const command = script => ['compose', 'exec', '-T', 'gateway', 'node', script];

async function cli(name, input) {
  const prepared = await prepareDownload(name, input);
  const body = await prepareUpload(name, prepared?.backendInput || input);
  if (!prepared) {
    const child = spawn('docker', [...command('cli.mjs'), name || 'help', '--stdin'], { cwd, windowsHide: true, stdio: ['pipe', 'inherit', 'inherit'] });
    child.stdin.on('error', () => {}); child.stdin.end(JSON.stringify(body));
    process.exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', code => resolve(code ?? 1)); });
    return;
  }
  const child = spawn('docker', [...command('cli.mjs'), name, '--stdin'], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', data => { stdout += data.toString(); if (stdout.length > 1024 * 1024) child.kill(); });
  child.stderr.on('data', data => { stderr = (stderr + data.toString()).slice(-4000); });
  child.stdin.on('error', () => {}); child.stdin.end(JSON.stringify(body));
  await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', code => code === 0 ? resolve() : reject(new Error(stderr.trim() || '准备下载失败'))); });
  const result = await savePreparedDownload(prepared, JSON.parse(stdout), cwd);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

async function mcp() {
  const child = spawn('docker', command('mcp.mjs'), { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const send = message => { process.stdout.write(JSON.stringify(message) + '\n'); };
  const relay = new DownloadRelay(send, (prepared, manifest, signal) => savePreparedDownload(prepared, manifest, cwd, { signal }));
  const incoming = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const outgoing = createInterface({ input: child.stdout, crlfDelay: Infinity });
  child.stdin.on('error', () => {});
  const completed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => { incoming.close(); process.exitCode = code ?? 1; resolve(); });
  });
  const replies = (async () => {
    for await (const line of outgoing) {
      if (!line.trim()) continue;
      try { relay.receive(JSON.parse(line)); }
      catch (error) { console.error(`MCP响应解析失败：${error.message}`); }
    }
  })();
  try {
    for await (const line of incoming) {
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
        if (message.method === 'notifications/cancelled') relay.cancel(message.params?.requestId);
        const prepared = await transformMcpMessage(await relay.prepare(message));
        if (!child.stdin.write(JSON.stringify(prepared) + '\n')) await new Promise(resolve => child.stdin.once('drain', resolve));
      } catch (error) { if (message?.id !== undefined) send({ jsonrpc: '2.0', id: message.id, result: { isError: true, content: [{ type: 'text', text: error.message }] } }); }
    }
  } finally {
    relay.abortAll(); child.stdin.end();
    await Promise.all([completed, replies, relay.settle()]);
  }
}
try {
  if (args[0] === 'mcp') await mcp();
  else {
    let raw = '{}';
    if (args[1] === '--file') raw = readFileSync(args[2], 'utf8');
    else if (args[1] === '--json') raw = args[2];
    else if (args.length > 1) throw new Error('使用 --json JSON 或 --file 路径');
    await cli(args[0], JSON.parse(raw));
  }
} catch (error) { console.error(JSON.stringify({ error: error.message })); process.exitCode = 1; }
