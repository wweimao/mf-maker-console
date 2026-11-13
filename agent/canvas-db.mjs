import { DatabaseSync, backup } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { check, identifier, fingerprint, validateCanvas } from './core.mjs';
import { canvasDocument, stableJson } from './canvas-document.mjs';
import { applyCanvasPatches, diffCanvas, reversePatches, validateStructure, conflict } from './canvas-patches.mjs';
import { editAgentCanvas, canvasNodePayload, summarizeCanvas, planNodeDeletion } from '../lib/agent-canvas.ts';

const same = (a, b) => stableJson(a) === stableJson(b);
const geometry = n => n && ({ id: n.id, parentId: n.parentId, position: n.position, width: n.width, height: n.height, style: n.style, kind: n.data.kind });
const busy = n => ({ status: n?.data.status, pending: n?.data.agentPending, request: n?.data.agentRequestId, kind: n?.data.kind });

/** One owner process, short FULL-synchronous WAL transactions; no network inside transactions. */
export class CanvasDatabase {
  constructor(filename = ':memory:') {
    if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS canvases(project TEXT NOT NULL, id TEXT NOT NULL, epoch TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0, title TEXT NOT NULL, saved_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, backed_seq INTEGER NOT NULL DEFAULT -1, PRIMARY KEY(project,id));
      CREATE TABLE IF NOT EXISTS entities(project TEXT NOT NULL, canvas TEXT NOT NULL, collection TEXT NOT NULL, id TEXT NOT NULL, ordinal INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY(project,canvas,collection,id));
      CREATE TABLE IF NOT EXISTS changes(project TEXT NOT NULL, canvas TEXT NOT NULL, seq INTEGER NOT NULL, patch TEXT NOT NULL, title_before TEXT NOT NULL, title_after TEXT NOT NULL, saved_at TEXT NOT NULL, PRIMARY KEY(project,canvas,seq));
      CREATE TABLE IF NOT EXISTS receipts(project TEXT NOT NULL, request TEXT NOT NULL, phase TEXT NOT NULL, canvas TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(project,request,phase));
      CREATE TABLE IF NOT EXISTS task_records(key TEXT PRIMARY KEY, json TEXT NOT NULL);
      PRAGMA user_version=1;`);
  }
  transaction(fn) {
    if (this.inTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
    finally { this.inTransaction = false; }
  }
  row(projectId, canvasId) { identifier(projectId); identifier(canvasId); return this.db.prepare('SELECT * FROM canvases WHERE project=? AND id=?').get(projectId, canvasId); }
  get(projectId, canvasId) {
    const row = this.row(projectId, canvasId); if (!row || row.deleted) return null;
    const entities = this.db.prepare('SELECT collection,json FROM entities WHERE project=? AND canvas=? ORDER BY ordinal,id').all(projectId, canvasId);
    const canvas = { version: 3, projectId, nodes: [], edges: [] };
    for (const entity of entities) canvas[entity.collection].push(JSON.parse(entity.json));
    return { revision: `${String(row.epoch)}.${Number(row.seq)}`, sequence: Number(row.seq), savedAt: row.saved_at, title: row.title, canvas, storage: 'sqlite' };
  }
  list(projectId) {
    identifier(projectId);
    return this.db.prepare('SELECT id,title,saved_at AS savedAt FROM canvases WHERE project=? AND deleted=0 ORDER BY saved_at,id').all(projectId);
  }
  import(projectId, canvasId, saved) {
    return this.transaction(() => {
      if (this.row(projectId, canvasId)) return this.get(projectId, canvasId);
      const canvas = canvasDocument(validateCanvas(projectId, saved.canvas)); validateStructure(canvas, { baseline: canvas });
      this.db.prepare('INSERT INTO canvases(project,id,epoch,title,saved_at) VALUES(?,?,?,?,?)').run(projectId, canvasId, randomUUID(), saved.title || '未命名画布', saved.savedAt || new Date().toISOString());
      this.writeEntities(projectId, canvasId, null, canvas);
      return this.get(projectId, canvasId);
    });
  }
  writeEntities(projectId, canvasId, before, after) {
    const upsert = this.db.prepare('INSERT INTO entities VALUES(?,?,?,?,?,?) ON CONFLICT(project,canvas,collection,id) DO UPDATE SET ordinal=excluded.ordinal,json=excluded.json');
    const move = this.db.prepare('UPDATE entities SET ordinal=? WHERE project=? AND canvas=? AND collection=? AND id=?');
    const remove = this.db.prepare('DELETE FROM entities WHERE project=? AND canvas=? AND collection=? AND id=?');
    for (const collection of ['nodes', 'edges']) {
      const old = new Map((before?.[collection] || []).map((n, i) => [n.id, { n, i }])); const ids = new Set();
      after[collection].forEach((n, i) => {
        ids.add(n.id); const prior = old.get(n.id);
        if (!prior || !same(prior.n, n)) upsert.run(projectId, canvasId, collection, n.id, i, JSON.stringify(n));
        else if (prior.i !== i) move.run(i, projectId, canvasId, collection, n.id);
      });
      for (const id of old.keys()) if (!ids.has(id)) remove.run(projectId, canvasId, collection, id);
    }
  }
  base(projectId, canvasId, revision, current) {
    if (revision === current.revision) return current.canvas;
    const row = this.row(projectId, canvasId); const prefix = `${String(row.epoch)}.`;
    check(typeof revision === 'string' && revision.startsWith(prefix) && /^\d+$/.test(revision.slice(prefix.length)), '画布版本不属于目标画布，请先 canvas_read', 409);
    const seq = Number(revision.slice(prefix.length));
    check(seq >= 0 && seq < row.seq, '画布版本无效，请先 canvas_read', 409);
    const events = this.db.prepare('SELECT seq,patch FROM changes WHERE project=? AND canvas=? AND seq>? ORDER BY seq DESC').all(projectId, canvasId, seq);
    check(events.length === row.seq - seq && events.length <= 4096, '操作基于过旧版本，请先 canvas_read', 409);
    return applyCanvasPatches(current.canvas, events.flatMap(event => reversePatches(JSON.parse(event.patch))), { verify: false });
  }
  checkScope(command, base, current, planned) {
    const old = new Map(base.nodes.map(n => [n.id, n])); const now = new Map(current.nodes.map(n => [n.id, n]));
    const assert = (a, b, field) => { if (!same(a, b)) throw conflict('本次操作依赖的数据已改变，请重新读取后规划', [{ field }]); };
    if (command.operation === 'update') {
      assert(busy(old.get(command.nodeId)), busy(now.get(command.nodeId)), `nodes.${command.nodeId}.task`);
      if (command.size) assert(base.nodes.filter(n => n.parentId === command.nodeId).map(geometry), current.nodes.filter(n => n.parentId === command.nodeId).map(geometry), 'group.children');
    }
    if (command.operation === 'connect') {
      assert(base.edges.filter(e => e.target === command.target), current.edges.filter(e => e.target === command.target), 'references');
      assert(busy(old.get(command.target)), busy(now.get(command.target)), 'target.task');
      assert(old.get(command.source)?.data.kind, now.get(command.source)?.data.kind, 'source.kind');
    }
    if (['group', 'ungroup', 'arrange'].includes(command.operation)) {
      const touched = new Set(diffCanvas(base, planned).filter(p => p.collection === 'nodes').map(p => p.id));
      const arranged = command.operation === 'arrange' ? command.arrange?.nodeIds || base.nodes.filter(n => n.parentId === command.arrange?.parentId).map(n => n.id) : [];
      for (const id of [...touched, ...(command.nodeIds || []), ...(command.groupIds || []), ...arranged]) {
        assert(geometry(old.get(id)), geometry(now.get(id)), `nodes.${id}.geometry`);
        let parent = old.get(id)?.parentId;
        while (parent) { assert(geometry(old.get(parent)), geometry(now.get(parent)), `nodes.${parent}.geometry`); touched.add(parent); parent = old.get(parent)?.parentId; }
      }
      const relevant = n => touched.has(n.id) || touched.has(n.parentId);
      assert(base.nodes.filter(relevant).map(geometry), current.nodes.filter(relevant).map(geometry), 'group.membership');
      if (command.operation === 'arrange' && !command.arrange?.nodeIds) assert(base.nodes.filter(n => n.parentId === command.arrange?.parentId).map(n => n.id), current.nodes.filter(n => n.parentId === command.arrange?.parentId).map(n => n.id), 'arrange.membership');
      if (command.operation === 'arrange' && command.arrange?.layout === 'flow') assert(base.edges, current.edges, 'arrange.dependencies');
    }
  }
  receipt(projectId, requestId, phase = 'edit') {
    if (!requestId) return null;
    const row = this.db.prepare('SELECT * FROM receipts WHERE project=? AND request=? AND phase=?').get(projectId, requestId, phase);
    return row ? { ...row, result: JSON.parse(row.result) } : null;
  }
  commit(projectId, canvasId, before, next, title, requestId, phase, digest, extra = {}) {
    validateCanvas(projectId, next); validateStructure(next, { baseline: before.canvas });
    const patch = diffCanvas(before.canvas, next); const changed = patch.length || before.title !== title;
    const sequence = before.sequence + (changed ? 1 : 0); const revision = `${String(this.row(projectId, canvasId).epoch)}.${sequence}`;
    const savedAt = changed ? new Date().toISOString() : before.savedAt;
    if (changed) {
      this.writeEntities(projectId, canvasId, before.canvas, next);
      this.db.prepare('UPDATE canvases SET seq=?,title=?,saved_at=? WHERE project=? AND id=?').run(sequence, title, savedAt, projectId, canvasId);
      this.db.prepare('INSERT INTO changes VALUES(?,?,?,?,?,?,?)').run(projectId, canvasId, sequence, JSON.stringify(patch), before.title, title, savedAt);
      this.db.prepare('DELETE FROM changes WHERE project=? AND canvas=? AND seq<=?').run(projectId, canvasId, sequence - 4096);
    }
    const result = { applied: true, projectId, canvasId, requestId, revision, sequence, ...extra };
    if (requestId) this.db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?,?)').run(projectId, requestId, phase, canvasId, digest, JSON.stringify(result));
    return result;
  }
  execute(command) {
    const { projectId, canvasId, operation } = command; identifier(projectId); identifier(canvasId);
    return this.transaction(() => {
      const saved = this.get(projectId, canvasId); check(saved, '指定画布不存在', 404);
      const hydrate = canvas => ({ ...canvas, canvasId, nodes: canvas.nodes.map(n => n.id === command.nodeId && command.runtimeMetadata ? { ...n, data: { ...n.data, upscaleSourceMetadata: command.runtimeMetadata } } : n) });
      const current = hydrate(saved.canvas);
      if (operation === 'read') return { ...summarizeCanvas(current), canvasId, revision: saved.revision, sequence: saved.sequence, storage: 'sqlite' };
      if (operation === 'prepare') {
        const payload = canvasNodePayload(current, command.nodeId);
        if (command.expectedRevision) check(same(canvasNodePayload(hydrate(this.base(projectId, canvasId, command.expectedRevision, saved)), command.nodeId), payload), '生成提示词、参数或引用已改变，请重新读取', 409);
        return { payload, claimToken: JSON.stringify(payload), canvasId, revision: saved.revision };
      }
      const phase = operation === 'result' ? `result:${fingerprint({ state: command.state, job: command.job, error: command.error })}` : operation === 'claim' ? 'claim' : 'edit';
      const digest = fingerprint(command); const prior = this.receipt(projectId, command.requestId, phase);
      if (prior) { check(prior.canvas === canvasId && prior.fingerprint === digest, 'requestId 已被用于其他操作或画布', 409); return prior.result; }
      if (!['claim', 'result'].includes(operation)) identifier(command.requestId);
      let deletion;
      if (operation === 'delete_nodes') {
        // Destructive selection must match the exact reviewed document, not a field-level rebase.
        check(command.expectedRevision === saved.revision, '删除前画布已改变，请重新读取并预览，不自动合并删除', 409);
        deletion = planNodeDeletion(current, command);
        if (command.preview !== false) return { preview: true, projectId, canvasId, revision: saved.revision, ...deletion };
        check(command.confirmDelete === true, '删除节点需要确认预览后显式confirmDelete:true');
      }
      let next;
      if (['claim', 'result'].includes(operation)) next = editAgentCanvas(current, command);
      else {
        const base = { ...this.base(projectId, canvasId, command.expectedRevision, saved), canvasId };
        const planned = editAgentCanvas(base, command);
        this.checkScope(command, base, current, planned);
        next = applyCanvasPatches(current, diffCanvas(base, planned));
        // Recheck business constraints against the latest task state and graph.
        editAgentCanvas(current, command);
      }
      if (command.preview) return { preview: true, projectId, canvasId, revision: saved.revision, nodes: next.nodes.map(n => ({ id: n.id, parentId: n.parentId, position: n.position })) };
      if (operation === 'rename_canvas') check(saved.revision === command.expectedStorageRevision, '名称或存储版本已改变，请先 canvas_get', 409);
      return this.commit(projectId, canvasId, saved, canvasDocument(next), operation === 'rename_canvas' ? command.title.trim() : saved.title, command.requestId, phase, digest, deletion || { nodeId: command.nodeId });
    });
  }
  patch(projectId, canvasId, input) {
    identifier(input.requestId);
    return this.transaction(() => {
      const digest = fingerprint({ projectId, canvasId, ...input }); const prior = this.receipt(projectId, input.requestId);
      if (prior) { check(prior.canvas === canvasId && prior.fingerprint === digest, 'requestId 已被用于其他操作', 409); return prior.result; }
      const saved = this.get(projectId, canvasId); check(saved, '画布不存在', 404);
      const base = this.base(projectId, canvasId, input.baseRevision, saved);
      // Validate the client's intent against its declared base before rebasing on current state.
      applyCanvasPatches(base, input.changes);
      const next = applyCanvasPatches(saved.canvas, input.changes);
      return this.commit(projectId, canvasId, saved, next, saved.title, input.requestId, 'edit', digest);
    });
  }
  batch(projectId, canvasId, input, requestFingerprint) {
    identifier(input.requestId);
    check(Array.isArray(input.operations) && input.operations.length > 0 && input.operations.length <= 200, '每批支持1–200项编辑');
    return this.transaction(() => {
      const digest = requestFingerprint || fingerprint({ projectId, canvasId, ...input }); const prior = this.receipt(projectId, input.requestId);
      if (prior) { check(prior.canvas === canvasId && prior.fingerprint === digest, 'requestId 已用于其他操作', 409); return prior.result; }
      const saved = this.get(projectId, canvasId); check(saved, '画布不存在', 404);
      let base = { ...this.base(projectId, canvasId, input.expectedRevision, saved), canvasId }; let current = { ...saved.canvas, canvasId };
      for (const item of input.operations) {
        check(['create', 'update', 'connect', 'group', 'ungroup', 'arrange'].includes(item.operation), '批量编辑只支持创建、更新、连线、分组和整理');
        const command = { ...item, projectId, canvasId }; const planned = editAgentCanvas(base, command);
        this.checkScope(command, base, current, planned);
        editAgentCanvas(current, command);
        current = { ...applyCanvasPatches(current, diffCanvas(base, planned)), canvasId }; base = planned;
      }
      return this.commit(projectId, canvasId, saved, canvasDocument(current), saved.title, input.requestId, 'edit', digest, { operationCount: input.operations.length });
    });
  }
  save(projectId, canvasId, input) {
    return this.transaction(() => {
      const saved = this.get(projectId, canvasId);
      if (input.createOnly) check(!this.row(projectId, canvasId), '目标画布已存在或已删除', 409);
      if (!saved) {
        check(!this.row(projectId, canvasId), '画布已删除，不能重新创建', 409);
        check((input.baseRevision ?? null) === null, '新画布版本无效', 409);
        const canvas = canvasDocument(validateCanvas(projectId, input.canvas)); validateStructure(canvas);
        this.db.prepare('INSERT INTO canvases(project,id,epoch,title,saved_at) VALUES(?,?,?,?,?)').run(projectId, canvasId, randomUUID(), input.title || '未命名画布', new Date().toISOString());
        this.writeEntities(projectId, canvasId, null, canvas); return this.get(projectId, canvasId);
      }
      const next = canvasDocument(validateCanvas(projectId, input.canvas));
      if (same(next, saved.canvas) && (!input.title || input.title === saved.title)) return saved;
      check(input.baseRevision === saved.revision, '画布已更新，旧版整画布保存已被阻止，请刷新后合并', 409);
      this.commit(projectId, canvasId, saved, next, input.title || saved.title);
      return this.get(projectId, canvasId);
    });
  }
  changes(projectId, canvasId, revision) {
    const row = this.row(projectId, canvasId); check(row && !row.deleted, '画布不存在', 404);
    const prefix = `${String(row.epoch)}.`; const seq = typeof revision === 'string' && revision.startsWith(prefix) ? Number(revision.slice(prefix.length)) : NaN;
    if (!Number.isSafeInteger(seq) || seq < 0 || seq > row.seq || row.seq - seq > 100) return { reset: this.get(projectId, canvasId) };
    const events = this.db.prepare('SELECT seq,patch,title_after,saved_at FROM changes WHERE project=? AND canvas=? AND seq>? ORDER BY seq').all(projectId, canvasId, seq);
    if (events.length !== row.seq - seq) return { reset: this.get(projectId, canvasId) };
    return { revision: `${String(row.epoch)}.${Number(row.seq)}`, events: events.map(e => ({ sequence: e.seq, changes: JSON.parse(e.patch), title: e.title_after, savedAt: e.saved_at })) };
  }
  pendingSnapshots() { return this.db.prepare('SELECT project,id FROM canvases WHERE deleted=0 AND backed_seq<seq').all(); }
  markSnapshot(projectId, canvasId, sequence) { this.db.prepare('UPDATE canvases SET backed_seq=MAX(backed_seq,?) WHERE project=? AND id=?').run(sequence, projectId, canvasId); }
  deleted(projectId) { return this.db.prepare('SELECT id FROM canvases WHERE project=? AND deleted=1').all(projectId).map(r => r.id); }
  deleteEmpty(projectId, canvasId, revision) {
    return this.transaction(() => {
      const saved = this.get(projectId, canvasId); check(saved && saved.revision === revision && !saved.canvas.nodes.length && !saved.canvas.edges.length, '画布版本已改变或非空', 409);
      this.db.prepare('UPDATE canvases SET deleted=1 WHERE project=? AND id=?').run(projectId, canvasId); return saved;
    });
  }
  putRecord(key, record) { this.db.prepare('INSERT INTO task_records VALUES(?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json').run(key, JSON.stringify(record)); return record; }
  async backup(filename) { await backup(this.db, filename); }
  getRecord(key) { const row = this.db.prepare('SELECT json FROM task_records WHERE key=?').get(key); return row ? JSON.parse(row.json) : null; }
  records(prefix) { return this.db.prepare('SELECT key,json FROM task_records WHERE substr(key,1,?)=?').all(prefix.length, prefix).map(r => [r.key, JSON.parse(r.json)]); }
  close() { this.db.close(); }
}
