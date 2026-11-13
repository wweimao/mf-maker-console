import { randomUUID } from 'node:crypto';
import { check, fingerprint, identifier, validateCanvas, validateGeneration } from './core.mjs';
import { canvasDocument, serializeCanvas } from './canvas-document.mjs';
import { validateUpload } from './uploads.mjs';
import { hydrateAgentUpscale } from '../lib/agent-upscale.ts';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareMediaDownload } from './downloads.mjs';

export class LocalService {
  locks = new Map();
  watches = new Map();
  nodeUpdates = new Map();
  nodeSyncBusy = false;
  archiveQueue = new Map();
  archived = new Set();
  archiveBusy = false;
  tickBusy = false;
  constructor(storage, bridge, database = null) {
    this.remoteStorage = storage; this.database = database; this.bridge = bridge;
    // Durable task ledgers share the database with canvas state. Media remains in MinIO.
    const ledger = key => /^projects\/[\w-]+\/(requests|uploads|management)\/[\w-]+\.json$/.test(key);
    this.storage = database ? new Proxy(storage, { get(target, name) {
      if (name === 'get') return async key => ledger(key) ? database.getRecord(key) ?? target.get(key) : target.get(key);
      if (name === 'put') return async (key, value) => ledger(key) ? database.putRecord(key, value) : target.put(key, value);
      if (name === 'list') return async prefix => [...new Set([...(await target.list(prefix)), ...database.records(prefix).map(([key]) => key)])];
      return typeof target[name] === 'function' ? target[name].bind(target) : target[name];
    } }) : storage;
  }
  async init() {
    await this.storage.init();
    for (const key of await this.storage.list('projects/')) {
      if (this.database && /^projects\/[\w-]+\/(requests|uploads|management)\/[\w-]+\.json$/.test(key) && !this.database.getRecord(key)) this.database.putRecord(key, await this.remoteStorage.get(key));
      const canvasPath = key.match(/^projects\/([\w-]+)\/(?:canvas\.json|canvases\/([\w-]+)\.json)$/);
      if (this.database && canvasPath) {
        const projectId = canvasPath[1]; const canvasId = canvasPath[2] || 'default';
        if (!this.database.row(projectId, canvasId)) this.database.import(projectId, canvasId, await this.remoteStorage.get(key));
      }
      if (key.endsWith('/metadata.json') && key.includes('/media/')) this.archived.add(key);
      if (key.includes('/requests/')) {
        let record = await this.storage.get(key);
        if (record.state === 'submitting') { record = { ...record, state: 'unknown', error: '服务重启前提交结果未确认；不会自动重新生成，请核对后台任务' }; await this.storage.put(key, record); }
        if (record.nodeId) this.nodeUpdates.set(key, record);
        if (record.state === 'submitted' && ['pending', 'running'].includes(record.job?.status)) this.watches.set(key, record);
      }
      if (key.includes('/uploads/')) {
        const record = await this.storage.get(key);
        if (record?.state === 'uploading') await this.storage.put(key, { ...record, state: 'unknown', error: '网关重启前上传结果未确认，请核对素材库；不会自动再次上传' });
      }
      if (key.includes('/management/')) {
        const record = await this.storage.get(key);
        if (record?.state === 'pending') await this.storage.put(key, { ...record, state: 'unknown', error: '管理操作在重启前未确认，请核对画布列表和原请求；不会自动重复执行' });
      }
      if (key.includes('/archive-queue/')) {
        const entry = await this.storage.get(key);
        if (entry.state !== 'done' && !this.database?.getRecord(`projects/${entry.projectId}/archive-dismissed/${entry.assetId}.json`)) this.archiveQueue.set(key, entry);
      }
    }
  }
  async locked(key, operation) {
    const previous = this.locks.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation); this.locks.set(key, current);
    try { return await current; } finally { if (this.locks.get(key) === current) this.locks.delete(key); }
  }
  read = (path) => this.bridge.request(path);
  async checkRequestNamespace(projectId, requestId, kind) {
    if (this.database) check(!this.database.receipt(projectId, requestId), 'requestId 已被画布编辑使用', 409);
    for (const other of ['requests', 'uploads', 'management']) if (other !== kind) check(!(await this.storage.get(`projects/${projectId}/${other}/${requestId}.json`)), 'requestId 已被本项目的另一类操作使用', 409);
  }
  async uploadAsset(input) {
    const projectId = identifier(input.projectId); const requestId = identifier(input.requestId);
    const metadata = validateUpload(input); const digest = fingerprint({ projectId, ...metadata });
    const key = `projects/${projectId}/uploads/${requestId}.json`;
    return this.locked(`request:${projectId}:${requestId}`, async () => {
      await this.checkRequestNamespace(projectId, requestId, 'uploads');
      const old = await this.storage.get(key);
      if (old) { check(old.fingerprint === digest, '上传 requestId 已被其他文件或标签使用', 409); return old; }
      const projects = await this.read('/projects');
      check(Array.isArray(projects) && projects.some(p => p.id === projectId), '无权访问上传目标项目', 403);
      check(!this.bridge.hasUpload || this.bridge.hasUpload(), '请刷新本地画布，以启用 Agent 上传接口', 409);
      let record = { projectId, requestId, fingerprint: digest, ...metadata, state: 'uploading', createdAt: new Date().toISOString() };
      if (this.database) check(!this.database.receipt(projectId, requestId), 'requestId 已被画布编辑使用', 409);
      await this.storage.put(key, record);
      try {
        const asset = await this.bridge.request(`/local-upload/${projectId}`, { method: 'POST', body: JSON.stringify({ projectId, name: metadata.name, type: metadata.mimeType, tags: metadata.tags.join(','), base64: input.base64 }) });
        check(asset?.id && asset.projectId === projectId && ['image', 'video', 'audio'].includes(asset.type) && asset.type === metadata.mimeType.split('/')[0], '上传返回的项目或素材类型不匹配，请核对素材库');
        record = { ...record, state: 'completed', asset: { ...asset, url: undefined }, assetId: asset.id };
        await this.storage.put(key, record);
        await this.queueArchive(projectId, asset.id).catch(() => {});
      } catch (error) {
        record = { ...record, state: 'unknown', error: error.message };
        await this.storage.put(key, record);
      }
      return record;
    });
  }
  async manageCanvas(name, input) {
    const projectId = identifier(input.projectId); const canvasId = identifier(input.canvasId); const requestId = identifier(input.requestId);
    const key = `projects/${projectId}/management/${requestId}.json`; const digest = fingerprint({ name, ...input });
    return this.locked(`request:${projectId}:${requestId}`, async () => {
      await this.checkRequestNamespace(projectId, requestId, 'management');
      const old = await this.storage.get(key);
      if (old) { check(old.fingerprint === digest, '画布管理 requestId 已被其他操作使用', 409); return old; }
      if (!this.database || !this.database.list(projectId).length) {
        const projects = await this.read('/projects');
        check(Array.isArray(projects) && projects.some(p => p.id === projectId), '无权访问画布项目', 403);
      }
      if (name === 'canvas_delete_empty') {
        check(input.confirmDelete === true, '删除空画布需要明确 confirmDelete:true');
        check(![...(this.bridge.clients?.values() || [])].some(c => c.projectId === projectId && c.canvasId === canvasId && Date.now() - c.seen < 15000), '不能删除正在浏览的画布，请先切换到其他画布', 409);
        const live = await this.canvasCommand(projectId, 'read', { canvasId });
        check(live?.projectId === projectId && live.canvasId === canvasId && live.nodes?.length === 0 && live.edges?.length === 0, '画布存在本机内容，不能删除', 409);
        // The existing deletion helper performs revision, emptiness, target and recoverable-backup checks.
        const result = await this.deleteEmptyCanvas(projectId, canvasId, input.expectedStorageRevision, true, this.database ? { key, fingerprint: digest, requestId } : null);
        return this.storage.put(key, { fingerprint: digest, state: 'completed', ...result });
      }
      check(typeof input.title === 'string' && input.title.trim() && input.title.length <= 100, '画布名称无效');
      let canvas = { version: 3, projectId, nodes: [], edges: [] }; let targetId = canvasId;
      if (name === 'canvas_duplicate') {
        targetId = identifier(input.targetCanvasId);
        check(targetId !== canvasId && targetId !== 'default', '复制必须指定不同的新画布编号');
        const source = await this.getCanvas(projectId, canvasId);
        check(source && source.revision === input.expectedStorageRevision, '来源画布版本已改变，请先 canvas_get', 409);
        canvas = structuredClone(source.canvas);
        check(!canvas.nodes.some(n => n.data?.agentPending || n.data?.status === 'running'), '请等待来源画布任务完成后再复制', 409);
      } else check(name === 'canvas_create' && canvasId !== 'default', '新建请使用非 default 的新画布编号');
      check(!(await this.getCanvas(projectId, targetId)), '目标画布已存在，禁止覆盖', 409);
      if (this.database) return this.database.transaction(() => {
        check(!this.database.receipt(projectId, requestId), 'requestId 已被画布编辑使用', 409);
        if (name === 'canvas_duplicate') check(this.database.get(projectId, canvasId)?.revision === input.expectedStorageRevision, '来源画布版本已改变，请重新读取', 409);
        const saved = this.database.save(projectId, targetId, { title: input.title, canvas, baseRevision: null, createOnly: true });
        return this.database.putRecord(key, { projectId, canvasId: targetId, requestId, fingerprint: digest, state: 'completed', revision: saved.revision, title: saved.title });
      });
      let record = { projectId, canvasId: targetId, requestId, fingerprint: digest, state: 'pending' };
      await this.storage.put(key, record);
      try {
        const saved = await this.saveCanvas(projectId, { title: input.title, canvas, baseRevision: null, createOnly: true }, targetId);
        record = { ...record, state: 'completed', revision: saved.revision, title: saved.title };
        await this.storage.put(key, record);
      } catch (error) { record = { ...record, state: 'unknown', error: error.message }; await this.storage.put(key, record); }
      return record;
    });
  }
  canvasCommand(projectId, operation, data = {}) {
    identifier(projectId);
    const canvasId = identifier(data.canvasId);
    if (this.database) return this.executeCanvas({ ...data, projectId, canvasId, operation });
    return this.locked(`canvas-command:${projectId}:${canvasId}`, () => this.bridge.request(`/local-canvas/${projectId}`, { method: 'POST', body: JSON.stringify({ ...data, projectId, canvasId, operation }) }));
  }
  async executeCanvas(command) {
    if (command.requestId && !['claim', 'result'].includes(command.operation)) {
      for (const kind of ['requests', 'uploads', 'management']) check(!this.database.getRecord(`projects/${command.projectId}/${kind}/${command.requestId}.json`), 'requestId 已用于其他类型操作', 409);
    }
    if (['prepare', 'claim'].includes(command.operation)) {
      const stored = await this.getCanvas(command.projectId, command.canvasId);
      check(stored, '指定画布不存在', 404);
      const hydrated = await hydrateAgentUpscale({ ...stored.canvas, canvasId: command.canvasId }, command.nodeId, async (projectId, assetId) => this.bridge.request(`/local-metadata/${projectId}`, { method: 'POST', body: JSON.stringify({ projectId, assetId }) }));
      const metadata = hydrated.nodes.find(n => n.id === command.nodeId)?.data.upscaleSourceMetadata;
      command = { ...command, runtimeMetadata: metadata };
    }
    const result = this.database.execute(command);
    if (command.operation !== 'read' && command.operation !== 'prepare' && !command.preview) this.queueCanvasMedia(command.projectId, this.database.get(command.projectId, command.canvasId)?.canvas);
    return result;
  }
  async getCanvas(projectId, canvasId = 'default') {
    if (!this.database) return this.storage.get(this.canvasKey(projectId, canvasId));
    const row = this.database.row(projectId, canvasId);
    if (row) return this.database.get(projectId, canvasId);
    const saved = await this.remoteStorage.get(this.canvasKey(projectId, canvasId));
    return saved ? this.database.import(projectId, canvasId, saved) : null;
  }
  queueCanvasMedia(projectId, canvas) {
    if (!canvas) return;
    const ids = new Set();
    for (const node of canvas.nodes) if (!node.data.mediaDeleted) {
      if (node.data.outputAssetId) ids.add(node.data.outputAssetId);
      for (const asset of node.data.assets || []) if (['image', 'video', 'audio'].includes(asset.type)) ids.add(asset.id);
    }
    void (async () => { for (const id of ids) await this.queueArchive(projectId, id); })().catch(() => {});
  }
  async snapshotTick() {
    if (!this.database || this.snapshotBusy) return;
    this.snapshotBusy = true;
    try {
      for (const { project: projectId, id: canvasId } of this.database.pendingSnapshots()) {
        const saved = this.database.get(projectId, canvasId); if (!saved) continue;
        await this.remoteStorage.put(this.canvasKey(projectId, canvasId), saved);
        this.database.markSnapshot(projectId, canvasId, saved.sequence);
      }
      this.snapshotError = undefined;
    } catch (error) { this.snapshotError = error.message; }
    finally { this.snapshotBusy = false; }
  }
  async databaseBackupTick() {
    if (!this.database || this.databaseBackupBusy) return;
    this.databaseBackupBusy = true; let directory;
    try {
      directory = await mkdtemp(join(tmpdir(), 'canvas-db-backup-'));
      const filename = join(directory, 'canvas.sqlite'); await this.database.backup(filename);
      const key = `system/database-backups/${new Date().toISOString().replaceAll(':', '-')}-${randomUUID()}.sqlite`;
      const info = await stat(filename);
      await this.remoteStorage.client.putObject(this.remoteStorage.bucket, key, createReadStream(filename), info.size, { 'Content-Type': 'application/vnd.sqlite3' });
      this.databaseBackupAt = new Date().toISOString(); this.databaseBackupError = undefined;
    } catch (error) { this.databaseBackupError = error.message; }
    finally { if (directory) await rm(directory, { recursive: true, force: true }); this.databaseBackupBusy = false; }
  }
  async targetCanvasId(projectId, requestedId) {
    identifier(projectId);
    const selected = requestedId || (await this.storage.get(`projects/${projectId}/agent-target.json`))?.canvasId || 'default';
    identifier(selected);
    if (selected !== 'default') check(await this.getCanvas(projectId, selected), '指定画布不存在，请先读取 canvases', 404);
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
      const entries = [...this.nodeUpdates].filter(([, record]) => this.database || this.bridge.hasCanvas?.(record.projectId));
      let cursor = 0;
      const deliver = async () => { while (cursor < entries.length) {
        const [key, record] = entries[cursor++];
        try {
          await this.canvasCommand(record.projectId, 'result', { canvasId: record.canvasId || 'default', nodeId: record.nodeId, requestId: record.requestId, state: record.state, job: record.job, error: record.error });
          if (this.nodeUpdates.get(key) === record) this.nodeUpdates.delete(key);
        } catch (error) {
          // Deleted/replaced nodes are never recreated by a late task result.
          if (/旧结果不覆盖/.test(error.message)) this.nodeUpdates.delete(key);
        }
      } };
      await Promise.all(Array.from({ length: Math.min(4, entries.length) }, deliver));
    } finally { this.nodeSyncBusy = false; }
  }
  async generateNode(input) {
    const projectId = identifier(input.projectId); const nodeId = identifier(input.nodeId); const requestId = identifier(input.requestId);
    check(input.canvasId, '多 Agent 操作请明确提供 canvasId，不使用共享预设目标');
    const canvasId = await this.targetCanvasId(projectId, input.canvasId);
    check(input.confirmPaid === true, '节点生成会计费，请先获得用户授权');
    const key = `projects/${projectId}/requests/${requestId}.json`;
    return this.locked(`node:${projectId}:${canvasId}:${nodeId}`, async () => {
      const old = await this.storage.get(key);
      const nodeRequestFingerprint = fingerprint(input);
      if (old) { check(old.nodeRequestFingerprint === nodeRequestFingerprint, 'requestId 已被其他参数或节点使用', 409); if (old.nodeId) this.nodeUpdates.set(key, old); return old; }
      const prepared = await this.canvasCommand(projectId, 'prepare', { canvasId, nodeId, ...(this.database ? { expectedRevision: input.expectedRevision } : {}) });
      if (!this.database) check(input.expectedRevision === prepared.revision, '画布已改变，请先 canvas_read 再生成', 409);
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
    if (this.database) {
      const entries = this.database.list(projectId);
      return entries.some(e => e.id === 'default') ? entries : [{ id: 'default', title: '原画布', savedAt: null }, ...entries];
    }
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
    const legacy = keys.map((key) => key.match(/^projects\/[^/]+\/deleted-canvases\/([\w-]+)\/[^/]+\.json$/)?.[1]).filter(Boolean);
    return [...new Set([...(this.database?.deleted(projectId) || []), ...legacy.filter(id => !this.database?.row(projectId, id) || this.database.row(projectId, id).deleted)])];
  }
  async deleteEmptyCanvas(projectId, canvasId, expectedRevision, confirmDelete, receipt = null) {
    identifier(projectId); identifier(canvasId);
    check(canvasId !== 'default' && confirmDelete === true, '仅能明确确认后删除非原画布的空画布');
    const key = this.canvasKey(projectId, canvasId);
    return this.locked(key, async () => {
      const current = await this.getCanvas(projectId, canvasId);
      check(current, '画布不存在', 404);
      check(current.revision === expectedRevision, '画布已改变，请重新读取后再删除', 409);
      check(current.canvas?.projectId === projectId && current.canvas.nodes?.length === 0 && current.canvas.edges?.length === 0, '画布并非空画布，不能自动删除', 409);
      const target = await this.storage.get(`projects/${projectId}/agent-target.json`);
      check(target?.canvasId !== canvasId, '不能删除 Agent 当前目标画布', 409);
      const backupKey = `projects/${projectId}/deleted-canvases/${canvasId}/${randomUUID()}.json`;
      await this.storage.put(backupKey, { ...current, deletedAt: new Date().toISOString(), originalKey: key });
      const result = { projectId, canvasId, deleted: true, backupKey };
      if (this.database) {
        this.database.transaction(() => {
          this.database.deleteEmpty(projectId, canvasId, expectedRevision);
          if (receipt) this.database.putRecord(receipt.key, { fingerprint: receipt.fingerprint, state: 'completed', requestId: receipt.requestId, ...result });
        });
        // A failed cleanup cannot turn a committed tombstone/receipt into an uncertain delete.
        await this.remoteStorage.remove(key).catch(() => {}); return result;
      }
      await this.storage.remove(key);
      return result;
    });
  }
  async saveCanvas(projectId, body, canvasId = 'default') {
    const canvas = canvasDocument(validateCanvas(projectId, body.canvas));
    const key = this.canvasKey(projectId, canvasId);
    check(body.title === undefined || (typeof body.title === 'string' && body.title.trim().length > 0 && body.title.length <= 100), '画布名称无效');
    if (this.database) {
      if (!this.database.row(projectId, canvasId) && canvasId !== 'default') check(!(await this.deletedCanvasIds(projectId)).includes(canvasId), '此画布已删除，不能重新创建同一 ID', 409);
      const saved = this.database.save(projectId, canvasId, { ...body, canvas });
      this.queueCanvasMedia(projectId, canvas); return saved;
    }
    return this.locked(key, async () => {
      const current = await this.storage.get(key);
      if (body.createOnly) check(!current, '目标画布已存在，禁止覆盖', 409);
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
    const dismissed = this.database?.getRecord(`projects/${projectId}/archive-dismissed/${assetId}.json`);
    if (dismissed) return { state: 'dismissed', dismissedAt: dismissed.dismissedAt };
    const metadataKey = `projects/${projectId}/media/${assetId}/metadata.json`;
    if (this.archived.has(metadataKey)) return { state: 'done' };
    const existing = await this.storage.get(metadataKey);
    if (existing) { this.archived.add(metadataKey); return { state: 'done', media: existing }; }
    const key = `projects/${projectId}/archive-queue/${assetId}.json`;
    if (this.database?.getRecord(`projects/${projectId}/archive-dismissed/${assetId}.json`)) return { state: 'dismissed' };
    if (this.archiveQueue.has(key)) return this.archiveQueue.get(key);
    const entry = { projectId, assetId, state: 'pending', queuedAt: new Date().toISOString() };
    await this.storage.put(key, entry); this.archiveQueue.set(key, entry); return entry;
  }
  async dismissArchiveErrors(projectId, input) {
    identifier(projectId); check(this.database, '需要事务存储版本');
    const failures = [...this.archiveQueue.values()].filter(e => e.projectId === projectId && e.state === 'error');
    if (input.preview === true) return { projectId, items: failures.map(e => ({ assetId: e.assetId, error: e.error })), count: failures.length };
    const requestId = identifier(input.requestId);
    check(input.confirmDismiss === true && Array.isArray(input.assetIds) && input.assetIds.length > 0 && input.assetIds.length <= 1000 && new Set(input.assetIds).size === input.assetIds.length, '请明确确认待移出的失败素材编号');
    input.assetIds.forEach(identifier);
    const key = `projects/${projectId}/management/${requestId}.json`; const digest = fingerprint({ operation: 'dismiss_archive_errors', projectId, assetIds: input.assetIds });
    return this.locked(`request:${projectId}:${requestId}`, async () => {
      await this.checkRequestNamespace(projectId, requestId, 'management');
      const old = this.database.getRecord(key);
      if (old) { check(old.fingerprint === digest, 'requestId 已被其他操作使用', 409); return old; }
      const entries = input.assetIds.map(assetId => {
        const entry = this.archiveQueue.get(`projects/${projectId}/archive-queue/${assetId}.json`);
        check(entry?.projectId === projectId && entry.state === 'error', '素材归档状态已变化，请重新预览', 409); return entry;
      });
      const dismissedAt = new Date().toISOString();
      const result = { projectId, requestId, fingerprint: digest, state: 'completed', dismissed: entries.length, dismissedAt };
      this.database.transaction(() => {
        for (const entry of entries) this.database.putRecord(`projects/${projectId}/archive-dismissed/${entry.assetId}.json`, { ...entry, state: 'dismissed', dismissedAt, requestId });
        this.database.putRecord(key, result);
      });
      for (const entry of entries) this.archiveQueue.delete(`projects/${projectId}/archive-queue/${entry.assetId}.json`);
      return result;
    });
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
      if (this.archiveQueue.get(key) !== entry) return;
      this.archived.add(`projects/${projectId}/media/${assetId}/metadata.json`);
      await this.storage.put(key, { ...entry, state: 'done', error: undefined, retryAt: undefined });
      this.archiveQueue.delete(key);
    } catch (error) {
      if (this.archiveQueue.get(key) !== entry) return;
      const unavailable = /expired or is unavailable|素材不存在|已删除|not found/i.test(error.message);
      const failed = { ...entry, state: 'error', error: error.message, retryAt: Date.now() + (unavailable ? 86400000 : 60000) };
      this.archiveQueue.set(key, failed); await this.storage.put(key, failed).catch(() => {});
    } finally { this.archiveBusy = false; }
  }
  async generate(type, input, binding) {
    const projectId = identifier(input.projectId); const requestId = identifier(input.requestId);
    const key = `projects/${projectId}/requests/${requestId}.json`;
    const digest = fingerprint({ type, ...input });
    return this.locked(`request:${projectId}:${requestId}`, async () => {
      await this.checkRequestNamespace(projectId, requestId, 'requests');
      const existing = await this.storage.get(key);
      if (existing) { check(existing.fingerprint === digest, '相同 requestId 不能用于不同参数', 409); return existing; }
      // Validation is read-only and happens before reserving a paid submission.
      const payload = await validateGeneration(type, input, this.read);
      let record = { projectId, requestId, fingerprint: digest, type, payload, ...(binding ? { nodeId: binding.nodeId, canvasId: binding.canvasId, nodeRequestFingerprint: binding.nodeRequestFingerprint } : {}), state: 'submitting', createdAt: new Date().toISOString() };
      if (!this.database || !binding) await this.storage.put(key, record);
      let dispatched = false;
      try {
        if (binding && this.database) {
          // Probe outside the transaction, then claim and reserve the paid ledger atomically.
          const stored = await this.getCanvas(projectId, binding.canvasId);
          const hydrated = await hydrateAgentUpscale({ ...stored.canvas, canvasId: binding.canvasId }, binding.nodeId, async (p, a) => this.bridge.request(`/local-metadata/${p}`, { method: 'POST', body: JSON.stringify({ projectId: p, assetId: a }) }));
          const runtimeMetadata = hydrated.nodes.find(n => n.id === binding.nodeId)?.data.upscaleSourceMetadata;
          this.database.transaction(() => {
            check(!this.database.receipt(projectId, requestId), 'requestId 已被画布编辑使用', 409);
            this.database.execute({ operation: 'claim', projectId, canvasId: binding.canvasId, nodeId: binding.nodeId, requestId, claimToken: binding.claimToken, payload, runtimeMetadata });
            this.database.putRecord(key, record);
          });
        } else if (binding) await this.canvasCommand(projectId, 'claim', { canvasId: binding.canvasId, nodeId: binding.nodeId, requestId, claimToken: binding.claimToken, payload });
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
    if (name === 'download_asset' || name === 'download_zip') return prepareMediaDownload(this, name, input);
    if (name === 'status') return { storage: 'ready', canvasStorage: this.database ? 'sqlite' : 'legacy', pendingSnapshots: this.database?.pendingSnapshots().length || 0, snapshotError: this.snapshotError, databaseBackupAt: this.databaseBackupAt, databaseBackupError: this.databaseBackupError, browserConnected: this.bridge.connected,
      connectedCanvases: [...(this.bridge.clients?.values() || [])].filter(c => Date.now() - c.seen < 15000).map(c => ({ projectId: c.projectId, canvasId: c.canvasId || 'default', backgroundCanvases: c.backgroundCanvases === true })),
      activeCanvasCommands: [...(this.bridge.commands?.values() || [])].filter(c => c.canvasProject).length,
      pendingArchives: this.archiveQueue.size, archiveErrors: [...this.archiveQueue.values()].filter((e) => e.state === 'error').length, archiveErrorMessages: [...new Set([...this.archiveQueue.values()].filter((e) => e.state === 'error').map((e) => e.error))].slice(0, 5), watchingJobs: this.watches.size };
    if (name === 'projects') return this.read('/projects');
    if (name === 'models') return this.read('/generation/models');
    if (name === 'upload_asset') return this.uploadAsset(input);
    if (['canvas_create', 'canvas_duplicate', 'canvas_delete_empty'].includes(name)) return this.manageCanvas(name, input);
    if (name === 'canvas_generate') return this.generateNode(input);
    if (name === 'canvas_delete_nodes') {
      check(this.database, '删除节点需要事务画布版本，不通过旧浏览器桥接执行');
      const projectId = identifier(input.projectId); const canvasId = identifier(input.canvasId);
      identifier(input.requestId); check(typeof input.expectedRevision === 'string', '删除前请读取画布版本');
      check(input.preview === undefined || typeof input.preview === 'boolean', 'preview必须是布尔值');
      return this.canvasCommand(projectId, 'delete_nodes', { canvasId, requestId: input.requestId, expectedRevision: input.expectedRevision, nodeIds: input.nodeIds, includeChildren: input.includeChildren, preview: input.preview !== false, confirmDelete: input.confirmDelete });
    }
    if (name === 'canvas_batch') {
      check(this.database, '请先切换事务存储版本');
      const projectId = identifier(input.projectId); const canvasId = identifier(input.canvasId);
      const requestId = identifier(input.requestId); const digest = fingerprint({ projectId, canvasId, ...input });
      check(Array.isArray(input.operations) && input.operations.length > 0 && input.operations.length <= 200, '每批支持1–200项编辑');
      return this.locked(`request:${projectId}:${requestId}`, async () => {
        for (const kind of ['requests', 'uploads', 'management']) check(!this.database.getRecord(`projects/${projectId}/${kind}/${requestId}.json`), 'requestId 已用于其他类型操作', 409);
        const prior = this.database.receipt(projectId, requestId);
        if (prior) { check(prior.canvas === canvasId && prior.fingerprint === digest, 'requestId 已用于其他操作', 409); return prior.result; }
        const hydrated = structuredClone(input);
        for (const operation of hydrated.operations || []) if (operation.operation === 'create' && operation.kind === 'assets') {
          const asset = await this.read(`/projects/${projectId}/assets/${identifier(operation.assetId)}`);
          check(asset?.projectId === projectId, '素材项目不一致'); operation.asset = asset;
        }
        const result = this.database.batch(projectId, canvasId, hydrated, digest);
        this.queueCanvasMedia(projectId, this.database.get(projectId, canvasId)?.canvas); return result;
      });
    }
    if (name === 'generate_image' || name === 'generate_video') return this.generate(name === 'generate_image' ? 'image' : 'video', input);
    const projectId = identifier(input.projectId);
    if (name === 'canvases') {
      const target = await this.targetCanvasId(projectId);
      return { projectId, targetCanvasId: target, items: await this.listCanvases(projectId) };
    }
    if (name === 'canvas_set_target') return this.setTargetCanvas(projectId, input.canvasId);
    if (name === 'canvas_read') {
      check(input.canvasId, '多 Agent 操作请明确提供 canvasId，不使用共享预设目标');
      return this.canvasCommand(projectId, 'read', { canvasId: await this.targetCanvasId(projectId, input.canvasId) });
    }
    if (['canvas_create_node', 'canvas_update_node', 'canvas_connect', 'canvas_group', 'canvas_ungroup', 'canvas_arrange', 'canvas_rename'].includes(name)) {
      check(input.canvasId, '多 Agent 操作请明确提供 canvasId，不使用共享预设目标');
      identifier(input.requestId); check(typeof input.expectedRevision === 'string', '修改节点前请读取画布版本');
      const data = { requestId: input.requestId, expectedRevision: input.expectedRevision, canvasId: await this.targetCanvasId(projectId, input.canvasId) };
      if (['canvas_group', 'canvas_ungroup', 'canvas_arrange', 'canvas_rename'].includes(name)) {
        const operation = { canvas_group: 'group', canvas_ungroup: 'ungroup', canvas_arrange: 'arrange', canvas_rename: 'rename_canvas' }[name];
        for (const field of ['nodeId', 'nodeIds', 'groupIds', 'arrange', 'preview', 'title', 'expectedStorageRevision']) if (input[field] !== undefined) data[field] = input[field];
        if (name === 'canvas_arrange') data.preview = input.preview !== false;
        return this.canvasCommand(projectId, operation, data);
      }
      if (name === 'canvas_connect') {
        data.source = identifier(input.source); data.target = identifier(input.target); data.disconnect = input.disconnect === true;
      } else {
        data.nodeId = identifier(input.nodeId);
        for (const field of ['kind', 'title', 'prompt', 'position', 'parameters', 'size']) if (input[field] !== undefined) data[field] = input[field];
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
      const id = identifier(input.requestId);
      const result = await this.storage.get(`projects/${projectId}/requests/${id}.json`) || await this.storage.get(`projects/${projectId}/uploads/${id}.json`) || await this.storage.get(`projects/${projectId}/management/${id}.json`) || this.database?.receipt(projectId, id)?.result;
      check(result, '未找到该请求', 404); return result;
    }
    if (name === 'archive_asset') return this.queueArchive(projectId, input.assetId);
    if (name === 'archives') {
      const results = []; for (const key of await this.storage.list(`projects/${projectId}/media/`)) results.push(await this.storage.get(key));
      return { items: results, pending: [...this.archiveQueue.values()].filter((e) => e.projectId === projectId) };
    }
    if (name === 'canvas_get') {
      check(input.canvasId, '多 Agent 操作请明确提供 canvasId，不使用共享预设目标');
      return this.getCanvas(projectId, await this.targetCanvasId(projectId, input.canvasId));
    }
    check(false, '未知操作', 404);
  }
}
