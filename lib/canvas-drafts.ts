import { canvasDocument } from '../agent/canvas-document.mjs';
import type { AgentCanvas } from './agent-canvas';

export type DraftCanvas = AgentCanvas & { version?: number };
export type CanvasPatch = { collection: 'nodes' | 'edges'; id: string; path: string[]; beforePresent: boolean; afterPresent: boolean; before?: unknown; after?: unknown; beforeId?: string };
export type RemoteDocument = { revision: string; sequence: number; title: string; savedAt: string; canvas: DraftCanvas; storage?: string };
export type DraftRecord = { canvas: DraftCanvas; base?: RemoteDocument; pending?: { requestId: string; baseRevision: string; changes: CanvasPatch[]; submitted: DraftCanvas }; legacy?: boolean; savedAt?: string };
let opening: Promise<IDBDatabase> | undefined;
function database() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('mf-canvas-drafts', 1);
    request.onupgradeneeded = () => { request.result.createObjectStore('drafts'); request.result.createObjectStore('backups', { autoIncrement: true }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { opening = undefined; reject(request.error); };
    request.onblocked = () => { opening = undefined; reject(new Error('草稿数据库升级被旧页面阻止，请关闭旧画布标签页后重试')); };
  });
  return opening;
}
async function operation<T>(store: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode, { durability: 'strict' }); const request = run(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error('本机草稿未保存，请保留页面并导出备份'));
  });
}
export const putDraft = (projectId: string, canvasId: string, record: DraftRecord) => operation('drafts', 'readwrite', s => s.put({ ...record, savedAt: new Date().toISOString() }, `${projectId}/${canvasId}`));
export const backupDraft = (projectId: string, canvasId: string, canvas: DraftCanvas, reason: string) => operation('backups', 'readwrite', s => s.add({ projectId, canvasId, canvas: canvasDocument(canvas), reason, savedAt: new Date().toISOString() }));
export async function readDraft(projectId: string, canvasId: string): Promise<DraftRecord | undefined> {
  const key = `${projectId}/${canvasId}`;
  const existing = await operation<DraftRecord | undefined>('drafts', 'readonly', s => s.get(key));
  if (existing) return existing;
  // Import once, with a committed IndexedDB backup. Original legacy entries remain recoverable.
  const legacyKey = canvasId === 'default' ? `mf-maker-flow/v3/${projectId}` : `mf-maker-flow/v4/${projectId}/${canvasId}`;
  const raw = localStorage.getItem(legacyKey) || (canvasId === 'default' ? localStorage.getItem(`mf-maker-flow/v2/${projectId}`) : null);
  if (!raw) return undefined;
  const canvas = JSON.parse(raw) as DraftCanvas;
  if (canvas.projectId !== projectId || !Array.isArray(canvas.nodes) || !Array.isArray(canvas.edges)) throw new Error('旧草稿的项目或内容无效，请先导出备份');
  const baseline = localStorage.getItem(`mf-minio-baseline/v3/${projectId}/${canvasId}`);
  const revision = localStorage.getItem(`mf-minio-sync/v2/${projectId}/${canvasId}`);
  const record: DraftRecord = { canvas: canvasDocument(canvas), legacy: true, ...(baseline && revision ? { base: { revision, sequence: 0, title: '', savedAt: '', canvas: JSON.parse(baseline) } } : {}) };
  await backupDraft(projectId, canvasId, canvas, 'legacy-migration');
  await putDraft(projectId, canvasId, record);
  return record;
}

type Session = { flush: () => Promise<void> };
const sessions = new Map<string, Session>();
export function registerCanvasSession(projectId: string, canvasId: string, session: Session) {
  const key = `${projectId}/${canvasId}`; sessions.set(key, session);
  return () => { if (sessions.get(key) === session) sessions.delete(key); };
}
export async function flushCanvasSession(projectId: string, canvasId: string) { await sessions.get(`${projectId}/${canvasId}`)?.flush(); }
