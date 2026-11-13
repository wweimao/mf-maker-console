import { canvasSyncDecision } from '../agent/canvas-document.mjs';

type CanvasDocument = { projectId: string; nodes: unknown[]; edges: unknown[] };

/** Use the same three-way decision as the visible canvas, without changing the UI or writing on reads. */
export function backgroundCanvasSnapshot<T extends CanvasDocument>(remote: { canvas: T; revision: string }, localRaw: string | null, acknowledgedRevision: string | null, baseline: string | null): T {
  if (!localRaw) return remote.canvas;
  let local: T;
  try { local = JSON.parse(localRaw) as T; } catch { throw new Error('目标画布的本机数据无法读取，请先在网页中处理'); }
  if (!local || local.projectId !== remote.canvas.projectId || !Array.isArray(local.nodes) || !Array.isArray(local.edges)) throw new Error('目标画布的本机数据归属或格式无效，请先在网页中处理');
  const decision = canvasSyncDecision(local, remote.canvas, remote.revision, acknowledgedRevision, baseline);
  if (decision === 'conflict') throw new Error('目标画布的本机和 MinIO 均有未合并修改，请先在网页中选择保留版本');
  // Local-only edits remain part of the next revision-checked write; never discard them.
  return decision === 'save' ? local : remote.canvas;
}

/** Serialize only commands for the same project/canvas; other agents need not wait. */
export function createCanvasCommandQueue() {
  const pending = new Map<string, Promise<unknown>>();
  return function enqueue<T>(projectId: string, canvasId: string, run: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([projectId, canvasId]);
    const result = (pending.get(key) || Promise.resolve()).catch(() => {}).then(run);
    pending.set(key, result);
    void result.finally(() => { if (pending.get(key) === result) pending.delete(key); }).catch(() => {});
    return result;
  };
}

/** A network read must not freeze the local version used to decide whether to restore. */
export async function readCanvasForReconcile<T>(read: () => Promise<T>, currentSnapshot: () => string, cancelled: () => boolean) {
  const remote = await read();
  if (cancelled()) return null;
  return { remote, localSnapshot: currentSnapshot() };
}
