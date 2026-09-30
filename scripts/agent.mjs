#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

// Credentials stay in Docker. Host needs only Node and Docker, no npm install or copied tokens.
const args = process.argv.slice(2);
const cwd = fileURLToPath(new URL('../', import.meta.url));
const mcp = args[0] === 'mcp';
let input = '{}';
if (!mcp) {
  if (args[1] === '--file') input = readFileSync(args[2], 'utf8');
  else if (args[1] === '--json') input = args[2];
  else if (args.length > 1) throw new Error('使用 --json JSON 或 --file 路径');
  JSON.parse(input);
}
const child = spawn('docker', ['compose', 'exec', '-T', 'gateway', 'node', mcp ? 'mcp.mjs' : 'cli.mjs', ...(mcp ? [] : [args[0] || 'help', '--stdin'])], { cwd, windowsHide: true, stdio: mcp ? 'inherit' : ['pipe', 'inherit', 'inherit'] });
if (!mcp) child.stdin.end(input);
child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code) => { process.exitCode = code ?? 1; });
