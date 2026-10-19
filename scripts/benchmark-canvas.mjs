// Synthetic, read-only benchmark. Does not access a real canvas or generation API.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createNodeInputReader } from '../lib/canvas-graph.ts';
import { createDisplayNodeProjector, createCanvasHistory, historyDocument } from '../lib/canvas-performance.ts';
import { serializeCanvas } from '../agent/canvas-document.mjs';

const count = 2000;
const canvas = { projectId: 'benchmark', nodes: Array.from({ length: count }, (_, i) => ({ id: `n${i}`, position: { x: i * 400, y: 0 }, data: { kind: 'imageGen', title: `镜头${i}`, projectId: 'benchmark', prompt: '人物与镜头描述'.repeat(100), outputAssetId: `a${i}` } })), edges: [] };
for (let i = 1; i < count; i++) for (const source of [i - 1, Math.max(0, i - 3)]) canvas.edges.push({ id: `e${canvas.edges.length}`, source: `n${source}`, target: `n${i}` });
function naiveScan() {
  return canvas.nodes.map(node => canvas.edges.filter(e => e.target === node.id).map(e => canvas.nodes.find(n => n.id === e.source)?.data.outputAssetId));
}
function indexedScan() {
  const read = createNodeInputReader(canvas.nodes, canvas.edges, canvas.projectId);
  return canvas.nodes.map(node => read(node.id).assets.map(a => a.id));
}
const measure = fn => { const start = performance.now(); fn(); return Number((performance.now() - start).toFixed(2)); };
// First two targets have the same repeated source; the reader intentionally deduplicates it.
assert.deepEqual(naiveScan().map(ids => [...new Set(ids)]), indexedScan());
const scan = { fullGraphPerNodeMs: measure(naiveScan), indexedGraphMs: measure(indexedScan) };
const project = createDisplayNodeProjector(); const before = project(canvas.nodes, canvas.edges, canvas.projectId, () => ({}));
const changed = canvas.nodes.map((n, i) => i === 1000 ? { ...n, data: { ...n.data, progress: 40 } } : n);
const after = project(changed, canvas.edges, canvas.projectId, () => ({}));
const initial = serializeCanvas(canvas); const history = createCanvasHistory(initial);
for (let i = 0; i < 60; i++) { canvas.nodes[0].data.prompt = `修改${i}`; history.record(serializeCanvas(canvas), historyDocument(canvas)); }
console.log(JSON.stringify({ nodes: count, edges: canvas.edges.length, scan, changedDisplayNodes: after.filter((n, i) => n !== before[i]).length, previousDisplayNodesRebuilt: count, history: history.stats(), old50SnapshotSerializedBytesEstimate: initial.length * 2 * 50, note: 'Synthetic CPU/serialized-data measurements, not Chrome process memory or a real user canvas.' }, null, 2));
