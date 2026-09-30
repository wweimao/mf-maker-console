import { readFileSync } from 'node:fs';

export async function callTool(name, input = {}) {
  const response = await fetch(`http://127.0.0.1:3000/local-api/tools/${name}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readFileSync('/secrets/agent-token', 'utf8').trim()}` },
    body: JSON.stringify(input), signal: AbortSignal.timeout(180000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}
