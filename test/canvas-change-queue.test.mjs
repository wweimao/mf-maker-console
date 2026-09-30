import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasChangeQueue } from '../lib/canvas-change-queue.ts';

function setup() {
  let id = 0;
  const frames = new Map();
  const applied = [];
  const queue = createCanvasChangeQueue(
    (changes) => applied.push(changes),
    (callback) => { frames.set(++id, callback); return id; },
    (handle) => frames.delete(handle),
  );
  return { queue, frames, applied, tick: () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach((callback) => callback()); } };
}

test('size notifications do not synchronously change the observed layout', () => {
  const { queue, frames, applied, tick } = setup();
  const measurement = { id: 'image', type: 'dimensions', dimensions: { width: 310, height: 480 } };
  queue.push([measurement]);
  assert.equal(applied.length, 0);
  assert.equal(frames.size, 1);
  tick();
  assert.deepEqual(applied, [[measurement]]);
  assert.equal(frames.size, 0);
});

test('coalesces notifications while preserving parent expansion and child-position ordering', () => {
  const { queue, frames, applied, tick } = setup();
  const batch = [
    { id: 'child', type: 'dimensions', dimensions: { width: 310, height: 560 } },
    { id: 'group', type: 'position', position: { x: 10, y: 20 } },
    { id: 'group', type: 'dimensions', dimensions: { width: 700, height: 650 }, setAttributes: true },
  ];
  const next = { id: 'child2', type: 'dimensions', dimensions: { width: 310, height: 400 } };
  queue.push(batch);
  queue.push([next]);
  assert.equal(frames.size, 1);
  assert.equal(applied.length, 0);
  tick();
  assert.deepEqual(applied, [[...batch, next]]);
});

test('newer interactions win over pending measurements and do not wait a frame', () => {
  const { queue, frames, applied, tick } = setup();
  const old = [{ type: 'dimensions', id: 'group' }, { type: 'position', id: 'group', position: { x: 1, y: 1 } }];
  const drag = [{ type: 'position', id: 'group', position: { x: 20, y: 30 } }];
  queue.push(old);
  queue.push(drag);
  assert.deepEqual(applied, [old, drag]);
  assert.equal(frames.size, 0);
  tick();
  assert.equal(applied.length, 2);
});

test('switching projects or unmounting discards queued updates and allows later reuse', () => {
  const { queue, frames, applied, tick } = setup();
  queue.push([{ type: 'dimensions', id: 'old-project' }]);
  queue.cancel();
  tick();
  assert.equal(frames.size, 0);
  assert.equal(applied.length, 0);
  queue.push([{ type: 'dimensions', id: 'new-project' }]);
  tick();
  assert.deepEqual(applied, [[{ type: 'dimensions', id: 'new-project' }]]);
});

test('empty notifications do not schedule work', () => {
  const { queue, frames, applied } = setup();
  queue.push([]);
  assert.equal(frames.size, 0);
  assert.equal(applied.length, 0);
});
