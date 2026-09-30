import test from 'node:test';
import assert from 'node:assert/strict';
import { localApi } from '../lib/local-agent.ts';

test('gateway cookie renewal retries only an unauthorized local request once', async (t) => {
  const calls = [];
  const replies = [new Response('{}', { status: 401 }), new Response('canvas'), Response.json({ ok: true })];
  t.mock.method(globalThis, 'fetch', async (url, init) => { calls.push({ url, init }); return replies.shift(); });
  assert.deepEqual(await localApi('/status'), { ok: true });
  assert.deepEqual(calls.map(c => c.url), ['/local-api/status', '/', '/local-api/status']);
  assert.equal(calls[1].init.cache, 'no-store');
});

test('gateway renewal does not loop when a fresh session is still unauthorized', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => { calls.push(url); return url === '/' ? new Response('canvas') : Response.json({ error: 'unauthorized' }, { status: 401 }); });
  await assert.rejects(localApi('/status'), { status: 401 });
  assert.equal(calls.length, 3);
});

test('failed local command is not replayed after a network or server failure', async (t) => {
  let count = 0;
  t.mock.method(globalThis, 'fetch', async () => { count++; return Response.json({ error: 'failed' }, { status: 500 }); });
  await assert.rejects(localApi('/command', { method: 'POST', body: '{}' }), { status: 500 });
  assert.equal(count, 1);
});
