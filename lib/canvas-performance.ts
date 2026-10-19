import { createNodeInputReader } from './canvas-graph.ts';
import type { AgentCanvas, AgentNode, AgentEdge } from './agent-canvas';
import { canvasDocument } from '../agent/canvas-document.mjs';

export const shallowEqual = (a: Record<string, unknown>, b: Record<string, unknown>) => a === b || Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => Object.is(a[key], b[key]));
const equalItems = (a: Record<string, unknown>[], b: Record<string, unknown>[]) => a.length === b.length && a.every((item, i) => shallowEqual(item, b[i]));

/** Cache only the current canvas; retain data identity for unaffected nodes and input chains. */
export function createDisplayNodeProjector() {
  const cache = new Map<string, { input: AgentNode; extra: Record<string, unknown>; output: AgentNode }>();
  return <N extends AgentNode, E extends AgentEdge>(nodes: N[], edges: E[], projectId: string, decorate: (node: N) => Record<string, unknown>) => {
    const read = createNodeInputReader(nodes, edges, projectId);
    const live = new Set(nodes.map(n => n.id));
    for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
    return nodes.map(node => {
      if (node.data.kind === 'group') { cache.delete(node.id); return node; }
      const prior = cache.get(node.id);
      const extra = decorate(node);
      if (node.data.kind !== 'assets') {
        const input = read(node.id);
        extra.assets = prior && Array.isArray(prior.extra.assets) && equalItems(prior.extra.assets, input.assets as unknown as Record<string, unknown>[]) ? prior.extra.assets : input.assets;
        extra.inputTexts = prior && Array.isArray(prior.extra.inputTexts) && equalItems(prior.extra.inputTexts, input.texts) ? prior.extra.inputTexts : input.texts;
      }
      const reuseData = prior && node.data === prior.input.data && shallowEqual(extra, prior.extra);
      const output = reuseData && node === prior.input ? prior.output : { ...node, data: reuseData ? prior.output.data : { ...node.data, ...extra } };
      cache.set(node.id, { input: node, extra, output });
      return output as N;
    });
  };
}

type Snapshot = { nodes: AgentNode[]; edges: AgentEdge[] };
export function compactHistorySnapshot(canvas: AgentCanvas) {
  const doc = canvasDocument(canvas);
  const sources = new Map(canvas.nodes.map(node => [node.id, node.data]));
  for (const node of doc.nodes) {
    const source = sources.get(node.id)!;
    if (source.outputUrl) node.data.outputUrl = source.outputUrl;
    if (source.subtitle) node.data.subtitle = source.subtitle;
    if (source.kind === 'assets') node.data.assets = source.assets;
  }
  return JSON.stringify({ nodes: doc.nodes, edges: doc.edges });
}
/** Undo layout/edits, not an already-submitted paid job or its newer result. */
export function restoreHistoryNodes(snapshot: AgentNode[], current: AgentNode[]) {
  const live = new Map(current.map(node => [node.id, node]));
  return snapshot.map(node => {
    const data = live.get(node.id)?.data;
    if (!data || !data.jobId && !data.agentPending) return node;
    const next = { ...node, data: { ...node.data } };
    for (const key of ['jobId', 'agentRequestId', 'agentPending', 'status', 'progress', 'subtitle', 'error', 'cost', 'outputAssetId', 'outputAssetType', 'outputUrl']) {
      if (data[key] === undefined) delete next.data[key]; else next.data[key] = data[key];
    }
    return next;
  });
}
/** Serialized compact documents, never 50 deeply-cloned live graphs. Budget counts UTF-16 bytes. */
export function createCanvasHistory(initial: string, maxBytes = 16 * 1024 * 1024, maxEntries = 50, initialKey = initial) {
  let last = initial; let lastKey = initialKey; const past: string[] = []; const future: string[] = [];
  const bytes = () => [...past, ...future].reduce((n, s) => n + s.length * 2, 0);
  const trim = () => { while (past.length + future.length > maxEntries || bytes() > maxBytes) { if (past.length) past.shift(); else future.shift(); } };
  return {
    record(next: string, key = next) { if (key === lastKey) { last = next; return; } past.push(last); future.length = 0; last = next; lastKey = key; trim(); },
    undo(current: string): Snapshot | undefined { const next = past.pop(); if (!next) return; future.push(current); last = next; lastKey = next; trim(); return JSON.parse(next); },
    redo(current: string): Snapshot | undefined { const next = future.pop(); if (!next) return; past.push(current); last = next; lastKey = next; trim(); return JSON.parse(next); },
    replace(next: string, key = next) { last = next; lastKey = key; },
    stats: () => ({ past: past.length, future: future.length, retainedBytes: bytes(), currentBytes: last.length * 2 }),
  };
}

/** Flush edits newer than the debounce, then synchronously establish the restored baseline. */
export function stepCanvasHistory(history: ReturnType<typeof createCanvasHistory>, canvas: AgentCanvas, direction: 'undo' | 'redo') {
  const current = compactHistorySnapshot(canvas);
  history.record(current, historyDocument(canvas));
  const next = history[direction](current);
  if (!next) return;
  const restored = { ...canvas, nodes: restoreHistoryNodes(next.nodes, canvas.nodes), edges: next.edges };
  history.replace(compactHistorySnapshot(restored), historyDocument(restored));
  return restored;
}

/** Ignore selection/measurement, job progress and temporary URLs when deciding to add an undo step. */
export function historyDocument(canvas: AgentCanvas) {
  const doc = canvasDocument(canvas);
  for (const node of doc.nodes) {
    for (const key of ['progress', 'status', 'error', 'cost', 'jobId', 'agentRequestId', 'agentPending', 'outputUrl']) delete node.data[key];
  }
  return JSON.stringify({ nodes: doc.nodes, edges: doc.edges });
}
