import { randomUUID } from 'node:crypto';
import { check, fingerprint, identifier, validateCanvas, validateGeneration } from './core.mjs';
import { canvasDocument, serializeCanvas } from './canvas-document.mjs';

export class LocalService {
  locks = new Map();
  watches = new Map();
  nodeUpdates = new Map();
  nodeSyncBusy = false;
  archiveQueue = new Map();
  archived = new Set();
  archiveBusy = false;
  tickBusy = false;
  constructor(storage, bridge) { this.storage = storage; this.bridge = bridge; }
  async init() {
    await this.storage.init();
    for (const key of await this.storage.list('projects/')) {
      if (key.endsWith('/metadata.json') && key.includes('/media/')) this.archived.add(key);
      if (key.includes('/requests/')) {
        let record = await this.storage.get(key);
        if (record.state === 'submitting') { record = { ...record, state: 'unknown', error: '服务重启前提交结果未确认；不会自动重新生成，请核对后台任务' }; await this.storage.put(key, record); }
        if (record.nodeId) this.nodeUpdates.set(key, record);
        if (record.state === 'submitted' && ['pending', 'running'].includes(record.job?.status)) this.watches.set(key, record);
      }
      if (key.includes('/archive-queue/')) { const entry = await this.storage.get(key); if (entry.state !== 'done') this.archiveQueue.set(key, entry); }
    }
  }
  async locked(key, operation) {
    const previous = this.locks.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation); this.locks.set(key, current);
    try { return await current; } finally { if (this.locks.get(key) === current) this.locks.delete(key); }
  }
  read = (path) => this.bridge.request(path);
  canvasCommand(projectId, operation, data = {}) {
    identifier(projectId);
    return this.bridge.request(`/local-canvas/${projectId}`, { method: 'POST', body: JSON.stringify({ ...data, projectId, operation }) });
  }
  async targetCanvasId(projectId, requestedId) {
    identifier(projectId);
    const selected = requestedId || (await this.storage.get(`projects/${projectId}/agent-target.json`))?.canvasId || 'default';
    identifier(selected);
    if (selected !== 'default') check(await this.storage.get(this.canvasKey(projectId, selected)), '指定画布不存在，请先读取 canvases', 404);
    return selected;
  }
  async setTargetCanvas(projectId, canvasId) {
    identifier(projectId); identifier(canvasId);
    const canvases = await this.listCanvases(projectId);
    const chosen = canvases.find((item) => item.id === canvasId);
    check(chosen && (canvasId === 'default' || chosen.savedAt), '指定画布不存在，请先读取 canvases', 404);
    return this.storage.put(`projects/${projectId}/agent-target.json`, { projectId, canvasId, title: chosen.title, selectedAt: new Date().toISOString() });
  }
  async syncNodes() {
    if (this.nodeSyncBusy) return;
    this.nodeSyncBusy = true;
    try {
      for (const [key, record] of this.nodeUpdates) {
        if (!this.bridge.hasCanvas?.(record.projectId)) continue;
        try {
          await this.canvasCommand(record.projectId, 'result', { canvasId: record.canvasId || 'default', nodeId: record.nodeId, requestId: record.requestId, state: record.state, job: record.job, error: record.error });
          if (this.nodeUpdates.get(key) === record) this.nodeUpdates.delete(key);
        } catch (error) {
          // Deleted/replaced nodes are never recreated by a late task result.
          if (/旧结果不覆盖/.test(error.message)) this.nodeUpdates.delete(key);
        }
      }
    } finally { this.nodeSyncBusy = false; }
  }
  async generateNode(input) {
    const projectId = identifier(input.projectId); const nodeId = identifier(input.nodeId); const requestId = identifier(input.requestId);
    check(input.confirmPaid === true, '节点生成会计费，请先获得用户授权');
    const key = `projects/${projectId}/requests/${requestId}.json`;
    return this.locked(`node:${projectId}:${nodeId}`, async () => {
      const old = await this.storage.get(key);
      const nodeRequestFingerprint = fingerprint(input);
      if (old) { check(old.nodeRequestFingerprint === nodeRequestFingerprint, 'requestId 已被其他参数或节点使用', 409); if (old.nodeId) this.nodeUpdates.set(key, old); return old; }
      const canvasId = await this.targetCanvasId(projectId, input.canvasId);
      const prepared = await this.canvasCommand(projectId, 'prepare', { canvasId, nodeId });
      check(input.expectedRevision === prepared.revision, '画布已改变，请先 canvas_read 再生成', 409);
      check(canvasId === prepared.canvasId, '画布目标已改变，请先 canvas_read', 409);
      return this.generate(prepared.payload.type, { projectId, requestId, confirmPaid: true, ...prepared.payload }, { nodeId, canvasId: prepared.canvasId || 'default', nodeRequestFingerprint, claimToken: prepared.claimToken });
    });
  }
  canvasKey(projectId, canvasId = 'default') {
    identifier(projectId); identifier(canvasId);
    return canvasId === 'default' ? `projects/${projectId}/canvas.json` : `projects/${projectId}/canvases/${canvasId}.json`;
  }
  async listCanvases(projectId) {
    identifier(projectId);
    const legacy = await this.storage.get(this.canvasKey(projectId));
    const keys = await this.storage.list(`projects/${projectId}/canvases/`);
    const entries = await Promise.all(keys.filter((key) => /^projects\/[\w-]+\/canvases\/[\w-]+\.json$/.test(key)).map(async (key) => {
      const stored = await this.storage.get(key);
      return stored ? { id: key.split('/').at(-1).slice(0, -5), title: stored.title || '未命名画布', savedAt: stored.savedAt } : null;
    }));
    return [{ id: 'default', title: legacy?.title || '原画布', savedAt: legacy?.savedAt || null }, ...entries.filter(Boolean)];
  }
  async deletedCanvasIds(projectId) {
    identifier(projectId);
    const keys = await this.storage.list(`projects/${projectId}/deleted-canvases/`);
    return [...new Set(keys.map((key) => key.match(/^projects\/[^/]+\/deleted-canvases\/([\w-]+)\/[^/]+\.json$/)?.[1]).filter(Boolean))];
  }
  async deleteEmptyCanvas(projectId, canvasId, expectedRevision, confirmDelete) {
    identifier(projectId); identifier(canvasId);
    check(canvasId !== 'default' && confirmDelete === true, '仅能明确确认后删除非原画布的空画布');
    const key = this.canvasKey(projectId, canvasId);
    return this.locked(key, async () => {
      const current = await this.storage.get(key);
      check(current, '画布不存在', 404);
      check(current.revision === expectedRevision, '画布已改变，请重新读取后再删除', 409);
      check(current.canvas?.projectId === projectId && current.canvas.nodes?.length === 0 && current.canvas.edges?.length === 0, '画布并非空画布，不能自动删除', 409);
      const target = await this.storage.get(`projects/${projectId}/agent-target.json`);
      check(target?.canvasId !== canvasId, '不能删除 Agent 当前目标画布', 409);
      const backupKey = `projects/${projectId}/deleted-canvases/${canvasId}/${randomUUID()}.json`;
      await this.storage.put(backupKey, { ...current, deletedAt: new Date().toISOString(), originalKey: key });
      await this.storage.remove(key);
      return { projectId, canvasId, deleted: true, backupKey };
    });
  }
  async saveCanvas(projectId, body, canvasId = 'default') {
    const canvas = canvasDocument(validateCanvas(projectId, body.canvas));
    const key = this.canvasKey(projectId, canvasId);
    check(body.title === undefined || (typeof body.title === 'string' && body.title.trim().length > 0 && body.title.length <= 100), '画布名称无效');
    return this.locked(key, async () => {
      const current = await this.storage.get(key);
      if (!current && canvasId !== 'default') check(!(await this.deletedCanvasIds(projectId)).includes(canvasId), '此画布已删除，不能重新创建同一 ID', 409);
      const title = body.title?.trim() || current?.title || (canvasId === 'default' ? '原画布' : '未命名画布');
      if (current && title === current.title && serializeCanvas(current.canvas) === serializeCanvas(canvas)) return current;
      check((body.baseRevision ?? null) === (current?.revision ?? null), 'MinIO 有另一份更新的画布，已阻止覆盖；请下载备份后选择恢复或覆盖', 409);
      const saved = await this.storage.put(key, { revision: randomUUID(), savedAt: new Date().toISOString(), title, canvas });
      // Reference IDs only. URLs and media bytes are obtained from the authenticated company API.
      const ids = new Set();
      for (const node of canvas.nodes) if (!node.data.mediaDeleted) {
        if (node.data.outputAssetId) ids.add(node.data.outputAssetId);
        for (const asset of node.data.assets || []) if (['image', 'video', 'audio'].includes(asset.type)) ids.add(asset.id);
      }
      // Media archival must not delay or turn an already-committed canvas save into a timeout.
      void (async () => { for (const id of ids) await this.queueArchive(projectId, id); })().catch(() => {});
      return saved;
    });
  }
  async queueArchive(projectId, assetId) {
    identifier(projectId); identifier(assetId);
    const metadataKey = `projects/${projectId}/media/${assetId}/metadata.json`;
    if (this.archived.has(metadataKey)) return { state: 'done' };
    const existing = await this.storage.get(metadataKey);
    if (existing) { this.archived.add(metadataKey); return { state: 'done', media: existing }; }
    const key = `projects/${projectId}/archive-queue/${assetId}.json`;
    if (this.archiveQueue.has(key)) return this.archiveQueue.get(key);
    const entry = { projectId, assetId, state: 'pending', queuedAt: new Date().toISOString() };
    await this.storage.put(key, entry); this.archiveQueue.set(key, entry); return entry;
  }
  async ensureArchived(projectId, assetId) {
    identifier(projectId); identifier(assetId);
    return this.locked(`archive:${projectId}:${assetId}`, async () => {
      const metadataKey = `projects/${projectId}/media/${assetId}/metadata.json`;
      const existing = await this.storage.get(metadataKey);
      if (existing) {
        check(existing.projectId === projectId && existing.id === assetId && existing.objectKey === `projects/${projectId}/media/${assetId}/original`, '归档素材归属不一致');
        return existing;
      }
      const asset = await this.read(`/projects/${projectId}/assets/${assetId}`);
      check(asset?.id === assetId && asset.projectId === projectId, '素材归属校验失败');
      const link = await this.read(`/projects/${projectId}/assets/${assetId}/url`);
      const saved = await this.storage.archive(projectId, asset, link.url);
      this.archived.add(metadataKey);
      return saved;
    });
  }
  async archiveTick() {
    if (this.archiveBusy || !this.bridge.connected) return;
    const next = [...this.archiveQueue].find(([, value]) => !value.retryAt || value.retryAt < Date.now());
    if (!next) return;
    this.archiveBusy = true;
    const [key, entry] = next;
    try {
      const { projectId, assetId } = entry;
      await this.ensureArchived(projectId, assetId);
      this.archived.add(`projects/${projectId}/media/${assetId}/metadata.json`);
      await this.storage.put(key, { ...entry, state: 'done', error: undefined, retryAt: undefined });
      this.archiveQueue.delete(key);
    } catch (error) {
      const unavailable = /expired or is unavailable|素材不存在|已删除|not found/i.test(error.message);
      const failed = { ...entry, state: 'error', error: error.message, retryAt: Date.now() + (unavailable ? 86400000 : 60000) };
      this.archiveQueue.set(key, failed); await this.storage.put(key, failed).catch(() => {});
    } finally { this.archiveBusy = false; }
  }
  async generate(type, input, binding) {
    const projectId = identifier(input.projectId); const requestId = identifier(input.requestId);
    const key = `projects/${projectId}/requests/${requestId}.json`;
    const digest = fingerprint({ type, ...input });
    return this.locked(key, async () => {
      const existing = await this.storage.get(key);
      if (existing) { check(existing.fingerprint === digest, '相同 requestId 不能用于不同参数', 409); return existing; }
      // Validation is read-only and happens before reserving a paid submission.
      const payload = await validateGeneration(type, input, this.read);
      let record = { projectId, requestId, fingerprint: digest, type, payload, ...(binding ? { nodeId: binding.nodeId, canvasId: binding.canvasId, nodeRequestFingerprint: binding.nodeRequestFingerprint } : {}), state: 'submitting', createdAt: new Date().toISOString() };
      await this.storage.put(key, record);
      let dispatched = false;
      try {
        if (binding) await this.canvasCommand(projectId, 'claim', { canvasId: binding.canvasId, nodeId: binding.nodeId, requestId, claimToken: binding.claimToken, payload });
        dispatched = true;
        const job = await this.bridge.request(`/projects/${projectId}/generation-jobs`, { method: 'POST', body: JSON.stringify(payload) });
        check(job?.id && job.projectId === projectId && job.type === type, '提交返回格式异常，请核对后台任务');
        record = { ...record, state: 'submitted', job };
        await this.storage.put(key, record);
        if (binding) this.nodeUpdates.set(key, record);
        if (['pending', 'running'].includes(job.status)) this.watches.set(key, record);
        if (job.status === 'succeeded' && job.outputAssetId) await this.queueArchive(projectId, job.outputAssetId).catch(() => {});
        return record;
      } catch (error) {
        // Conservatively unknown: an HTTP/network/storage error is not proof that no job was created.
        record = { ...record, state: dispatched ? 'unknown' : 'rejected', error: error.message };
        await this.storage.put(key, record);
        if (binding) this.nodeUpdates.set(key, record);
        return record;
      }
    });
  }
  async jobs(projectId, type, cursor = '') {
    identifier(projectId); check(['image', 'video', 'video_super_resolution'].includes(type), '任务类型错误');
    const params = new URLSearchParams({ type }); if (cursor) params.set('cursor', cursor);
    const result = await this.read(`/projects/${projectId}/generation-jobs?${params}`);
    const items = Array.isArray(result) ? result : result?.items;
    check(Array.isArray(items), '后台任务格式错误');
    check(items.every((j) => j.projectId === projectId && j.type === type), '后台返回了其他项目任务');
    return { items, nextCursor: Array.isArray(result) ? null : result.nextCursor || null };
  }
  async tick() {
    if (this.tickBusy || !this.bridge.connected) return;
    this.tickBusy = true;
    try {
      const groups = new Map();
      for (const [key, record] of this.watches) {
        const id = `${record.projectId}/${record.type}`; if (!groups.has(id)) groups.set(id, []); groups.get(id).push([key, record]);
      }
      for (const entries of groups.values()) {
        const wanted = new Map(entries.map(([key, record]) => [record.job.id, { key, record }]));
        let cursor = ''; const seen = new Set();
        do {
          const result = await this.jobs(entries[0][1].projectId, entries[0][1].type, cursor);
          for (const job of result.items) {
            const target = wanted.get(job.id); if (!target) continue;
            const record = { ...target.record, job, checkedAt: new Date().toISOString() };
            await this.storage.put(target.key, record);
            if (record.nodeId) this.nodeUpdates.set(target.key, record);
            if (['pending', 'running'].includes(job.status)) this.watches.set(target.key, record);
            else this.watches.delete(target.key);
            if (job.status === 'succeeded' && job.outputAssetId) await this.queueArchive(job.projectId, job.outputAssetId);
            wanted.delete(job.id);
          }
          cursor = result.nextCursor; if (!cursor || seen.has(cursor) || !wanted.size) break; seen.add(cursor);
        } while (cursor);
      }
    } finally { this.tickBusy = false; }
  }
  async tool(name, input = {}) {
    if (name === 'status') return { storage: 'ready', browserConnected: this.bridge.connected, pendingArchives: this.archiveQueue.size, archiveErrors: [...this.archiveQueue.values()].filter((e) => e.state === 'error').length, archiveErrorMessages: [...new Set([...this.archiveQueue.values()].filter((e) => e.state === 'error').map((e) => e.error))].slice(0, 5), watchingJobs: this.watches.size };
    if (name === 'projects') return this.read('/projects');
    if (name === 'models') return this.read('/generation/models');
    if (name === 'canvas_generate') return this.generateNode(input);
    if (name === 'generate_image' || name === 'generate_video') return this.generate(name === 'generate_image' ? 'image' : 'video', input);
    const projectId = identifier(input.projectId);
    if (name === 'canvases') {
      const target = await this.targetCanvasId(projectId);
      return { projectId, targetCanvasId: target, items: await this.listCanvases(projectId) };
    }
    if (name === 'canvas_set_target') return this.setTargetCanvas(projectId, input.canvasId);
    if (name === 'canvas_read') return this.canvasCommand(projectId, 'read', { canvasId: await this.targetCanvasId(projectId, input.canvasId) });
    if (['canvas_create_node', 'canvas_update_node', 'canvas_connect'].includes(name)) {
      identifier(input.requestId); check(typeof input.expectedRevision === 'string', '修改节点前请读取画布版本');
      const data = { requestId: input.requestId, expectedRevision: input.expectedRevision, canvasId: await this.targetCanvasId(projectId, input.canvasId) };
      if (name === 'canvas_connect') {
        data.source = identifier(input.source); data.target = identifier(input.target); data.disconnect = input.disconnect === true;
      } else {
        data.nodeId = identifier(input.nodeId);
        for (const field of ['kind', 'title', 'prompt', 'position', 'parameters']) if (input[field] !== undefined) data[field] = input[field];
        if (name === 'canvas_create_node' && input.kind === 'assets') {
          const id = identifier(input.assetId); const asset = await this.read(`/projects/${projectId}/assets/${id}`);
          check(asset?.id === id && asset.projectId === projectId, '素材项目不一致'); data.asset = asset;
        }
      }
      return this.canvasCommand(projectId, name === 'canvas_connect' ? 'connect' : name === 'canvas_create_node' ? 'create' : 'update', data);
    }
    if (name === 'assets') {
      const params = new URLSearchParams({ limit: '60', libraryOnly: 'true' });
      for (const key of ['type', 'q', 'tag', 'cursor']) if (input[key]) params.set(key, String(input[key]));
      const data = await this.read(`/projects/${projectId}/assets/browse?${params}`);
      check(Array.isArray(data?.items) && data.items.every((a) => a.projectId === projectId), '素材项目归属不正确');
      return { ...data, items: data.items.filter((asset) => (!input.type || asset.type === input.type) && (!input.tag || Array.isArray(asset.tags) && asset.tags.includes(input.tag))) };
    }
    if (name === 'resources') {
      const page = Number(input.page ?? 1); const pageSize = Number(input.pageSize ?? 20);
      check(Number.isInteger(page) && page >= 1 && page <= 1000 && Number.isInteger(pageSize) && pageSize >= 1 && pageSize <= 100, '资源分页范围无效');
      return this.read(`/projects/${projectId}/resources?${new URLSearchParams({ page: String(page), pageSize: String(pageSize) })}`);
    }
    if (name === 'video_upscale_jobs') return this.read(`/projects/${projectId}/generation-jobs?type=video_super_resolution`);
    if (name === 'jobs') return this.jobs(projectId, input.type, input.cursor);
    if (name === 'request_status') {
      const result = await this.storage.get(`projects/${projectId}/requests/${identifier(input.requestId)}.json`);
      check(result, '未找到该请求', 404); return result;
    }
    if (name === 'archive_asset') return this.queueArchive(projectId, input.assetId);
    if (name === 'archives') {
      const results = []; for (const key of await this.storage.list(`projects/${projectId}/media/`)) results.push(await this.storage.get(key));
      return { items: results, pending: [...this.archiveQueue.values()].filter((e) => e.projectId === projectId) };
    }
    if (name === 'canvas_get') return this.storage.get(this.canvasKey(projectId, await this.targetCanvasId(projectId, input.canvasId)));
    check(false, '未知操作', 404);
  }
}
