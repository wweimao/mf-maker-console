import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridgeConnection } from '../lib/bridge-connection.ts';
import { pingMakerBridge, requestMakerBridge } from '../lib/mf-maker-canvas-bridge.ts';

function session(read) {
  const states = [];
  const timers = new Map();
  let index = 0;
  const connection = createBridgeConnection({ read,
    onChecking: () => states.push('checking'), onConnected: (value) => states.push(value), onError: (message) => states.push(message),
    schedule: (callback, delay) => { timers.set(++index, { callback, delay }); return index; }, cancel: (timer) => timers.delete(timer),
  });
  return { connection, states, timers };
}

test('failed first handshake schedules a read-only retry and later connects', async () => {
  let calls = 0;
  const s = session(async () => { if (++calls === 1) throw new Error('extension waking up'); return ['project']; });
  await s.connection.check();
  assert.deepEqual(s.states, ['checking', 'extension waking up']);
  assert.equal([...s.timers.values()][0].delay, 10000);
  await s.connection.check();
  assert.deepEqual(s.states, ['checking', 'extension waking up', 'checking', ['project']]);
  assert.equal(s.timers.size, 0);
  await s.connection.check();
  assert.equal(calls, 2);
});

test('focus events cannot duplicate a pending handshake; unmount discards its result', async () => {
  let resolve;
  let calls = 0;
  const s = session(() => { calls++; return new Promise((done) => { resolve = done; }); });
  const pending = s.connection.check();
  await s.connection.check();
  assert.equal(calls, 1);
  s.connection.stop();
  resolve(['late project']);
  await pending;
  assert.deepEqual(s.states, ['checking']);
});

test('manual reconnect works after success; stopping cancels scheduled retries', async () => {
  let calls = 0;
  const s = session(async () => { if (++calls === 1) return 'connected'; throw new Error('login expired'); });
  await s.connection.check();
  s.connection.reconnect();
  await Promise.resolve();
  assert.equal(calls, 2);
  assert.equal(s.timers.size, 1);
  s.connection.stop();
  assert.equal(s.timers.size, 0);
});

function mockWindow(t, origin = 'http://localhost:3000') {
  const original = globalThis.window;
  const timers = new Map();
  const listeners = new Set();
  const requests = [];
  let id = 0;
  const window = { origin, location: { origin },
    setTimeout: (callback, delay) => { timers.set(++id, { callback, delay }); return id; }, clearTimeout: (key) => timers.delete(key),
    addEventListener: (_, listener) => listeners.add(listener), removeEventListener: (_, listener) => listeners.delete(listener),
    postMessage: (request) => requests.push(request),
  };
  globalThis.window = window;
  t.after(() => { if (original === undefined) delete globalThis.window; else globalThis.window = original; });
  return { timers, listeners, requests, respond: (messageOrigin = origin) => {
    for (const listener of listeners) listener({ source: window, origin: messageOrigin, data: { source: 'mf-maker-canvas', direction: 'response', requestId: requests[0].requestId, ok: true, data: { connected: true } } });
  } };
}

test('handshake gives the extension six seconds; foreign-origin responses cannot connect it', async (t) => {
  const w = mockWindow(t);
  const ping = pingMakerBridge();
  assert.equal([...w.timers.values()][0].delay, 6000);
  w.respond('https://unrelated.example');
  assert.equal(w.listeners.size, 1);
  w.respond();
  assert.deepEqual(await ping, { connected: true });
  assert.equal(w.timers.size, 0);
  assert.equal(w.listeners.size, 0);
});

test('unsupported canvas origin explains which address the installed extension accepts', async (t) => {
  const w = mockWindow(t, 'http://127.0.0.1:3000');
  await assert.rejects(pingMakerBridge(), /localhost:3000/);
  assert.equal(w.requests.length, 0);
});

test('no extension response reports a canvas bridge issue, without retrying writes', async (t) => {
  const w = mockWindow(t);
  const result = requestMakerBridge({ action: 'ping' });
  const rejection = assert.rejects(result, /画布未收到 Chrome 扩展响应/);
  [...w.timers.values()][0].callback();
  await rejection;
  assert.equal(w.requests.length, 1);
  assert.equal(w.listeners.size, 0);
});
