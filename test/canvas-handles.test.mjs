import test from 'node:test';
import assert from 'node:assert/strict';
import { connectionUiForZoom } from '../lib/canvas-handles.ts';

test('handle and connection hit areas retain usable screen size when zoomed out', () => {
  for (const zoom of [0.18, 0.35, 0.6, 1, 2.4]) {
    const metrics = connectionUiForZoom(zoom);
    assert.ok(metrics.handleSize * zoom >= 20);
    assert.ok(metrics.dotSize * zoom >= 8);
    assert.ok(metrics.connectionRadius * zoom >= 28);
    assert.ok(metrics.addOffset * zoom >= 30);
  }
});
