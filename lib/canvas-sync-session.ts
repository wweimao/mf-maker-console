import { canvasDocument, serializeCanvas } from '../agent/canvas-document.mjs';
import { diffCanvas, applyCanvasPatches } from '../agent/canvas-patches.mjs';
import type { DraftCanvas, DraftRecord, RemoteDocument, CanvasPatch } from './canvas-drafts';

type Options = {
  projectId: string; canvasId: string; title: () => string;
  read: () => DraftCanvas; apply: (canvas: DraftCanvas) => void; onTitle: (title: string) => void;
  api: <T>(path: string, init?: RequestInit) => Promise<T>;
  load: () => Promise<DraftRecord | undefined>; persist: (record: DraftRecord) => Promise<unknown>;
  editingNodeId?: () => string | undefined;
};
const same = (a: DraftCanvas, b: DraftCanvas) => serializeCanvas(a) === serializeCanvas(b);

/** One in-flight request per browser view. All acknowledged state lives on the gateway. */
export class CanvasSyncSession {
  base?: RemoteDocument;
  pending?: DraftRecord['pending'];
  ready = false;
  busy?: Promise<void>;
  stopped = false;
  error?: Error;
  conflict = false;
  deferred = false;
  endpoint: string;
  options: Options;
  lastPersisted = '';
  constructor(options: Options) { this.options = options; this.endpoint = `/projects/${options.projectId}/canvases/${options.canvasId}`; }
  read() { return canvasDocument(this.options.read()) as DraftCanvas; }
  async persist(canvas = this.read()) {
    const key = `${serializeCanvas(canvas)}\n${this.base?.revision || ''}\n${this.pending?.requestId || ''}`;
    if (key === this.lastPersisted) return;
    await this.options.persist({ canvas, base: this.base, pending: this.pending }); this.lastPersisted = key;
  }
  async open() {
    const opening = this.read(); const draft = await this.options.load();
    if (this.stopped) return;
    this.base = draft?.base; this.pending = draft?.pending;
    // Save all known local work before any attempt to reconcile with the server.
    await this.persist();
    const remote = await this.options.api<RemoteDocument | null>(this.endpoint);
    if (this.stopped) return;
    if (remote && remote.storage !== 'sqlite') throw new Error('网关仍是旧版，请完成切换后使用新的事务同步');
    if (remote) {
      let merged: DraftCanvas;
      if (this.pending) {
        // The exact original request is replayed before consuming server updates.
        this.ready = true; return;
      }
      if (this.base) merged = applyCanvasPatches(remote.canvas, diffCanvas(this.base.canvas, this.read())) as DraftCanvas;
      else if (draft || !same(opening, { projectId: opening.projectId, nodes: [], edges: [] })) {
        if (!same(this.read(), remote.canvas)) throw Object.assign(new Error('旧草稿与服务端均有内容，已保留草稿，请选择采用服务端或另存草稿'), { status: 409 });
        merged = remote.canvas;
      } else merged = applyCanvasPatches(remote.canvas, diffCanvas(opening, this.read())) as DraftCanvas;
      this.base = remote;
      if (!same(merged, this.read())) this.options.apply(merged);
      this.options.onTitle(remote.title);
    } else {
      if (this.base) throw new Error('原服务端画布已不存在，草稿保留在本机；请另存为新画布');
      this.base = await this.options.api<RemoteDocument>(this.endpoint, { method: 'PUT', body: JSON.stringify({ canvas: this.read(), title: this.options.title(), baseRevision: null, createOnly: true }) });
    }
    this.ready = true; await this.persist();
  }
  async settlePending() {
    const pending = this.pending; if (!pending) return;
    await this.persist();
    const { submitted, ...request } = pending;
    await this.options.api(`${this.endpoint}/patch`, { method: 'POST', body: JSON.stringify(request) });
    const remote = await this.options.api<RemoteDocument>(this.endpoint);
    const latest = this.read();
    // Edits made during the request are compared to the submitted snapshot, not its old base.
    const merged = applyCanvasPatches(remote.canvas, diffCanvas(submitted, latest)) as DraftCanvas;
    this.base = remote; this.pending = undefined;
    if (!this.stopped && !same(latest, merged)) this.options.apply(merged);
    if (!this.stopped) this.options.onTitle(remote.title);
    await this.persist(merged);
  }
  async step() {
    if (!this.ready) await this.open();
    if (this.stopped) return;
    if (this.pending) await this.settlePending();
    const baseline = this.base!;
    const updates = await this.options.api<{ reset?: RemoteDocument; revision: string; events?: { changes: CanvasPatch[]; title: string; savedAt: string; sequence: number }[] }>(`${this.endpoint}/changes?after=${encodeURIComponent(baseline.revision)}`);
    if (this.stopped) return;
    let remote = updates.reset;
    if (!remote && updates.events?.length) {
      let canvas = baseline.canvas;
      for (const event of updates.events) canvas = applyCanvasPatches(canvas, event.changes, { verify: false }) as DraftCanvas;
      const last = updates.events.at(-1)!;
      remote = { ...baseline, canvas, revision: updates.revision, title: last.title, savedAt: last.savedAt, sequence: last.sequence };
    }
    if (remote) {
      const latest = this.read(); const merged = applyCanvasPatches(remote.canvas, diffCanvas(baseline.canvas, latest)) as DraftCanvas;
      const editing = this.options.editingNodeId?.();
      if (editing && latest.nodes.find(n => n.id === editing)?.data.prompt !== merged.nodes.find(n => n.id === editing)?.data.prompt) {
        this.deferred = true; await this.persist(); return;
      }
      this.deferred = false;
      this.base = remote;
      if (!same(latest, merged)) this.options.apply(merged);
      this.options.onTitle(remote.title);
    }
    const latest = this.read(); const changes = diffCanvas(this.base!.canvas, latest);
    if (changes.length) {
      this.pending = { requestId: `ui_${crypto.randomUUID().replaceAll('-', '')}`, baseRevision: this.base!.revision, changes, submitted: latest };
      // Quota failure blocks transmission; a response timeout retains this exact request for retry.
      await this.persist(latest); await this.settlePending();
    } else await this.persist(latest);
    this.error = undefined; this.conflict = false;
  }
  flush() {
    if (this.busy) return this.busy;
    if (this.conflict) return Promise.reject(this.error || new Error('请先处理画布冲突，草稿已保留'));
    this.busy = this.step().catch(async (error: Error & { status?: number }) => {
      this.error = error; this.conflict = error.status === 409;
      // Never clear the original error if the independent draft backup also fails.
      await this.persist().catch(() => {}); throw error;
    }).finally(() => { this.busy = undefined; });
    return this.busy;
  }
  async flushAll() {
    for (let attempt = 0; attempt < 8; attempt++) {
      await this.flush();
      if (!this.pending && this.base && !diffCanvas(this.base.canvas, this.read()).length) return;
    }
    throw new Error('画布持续变化，草稿已保留，请停止输入后再切换或生成');
  }
}
