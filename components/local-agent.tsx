'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Database, X } from 'lucide-react';
import { requestMakerBridge } from '@/lib/mf-maker-canvas-bridge';
import { localApi } from '@/lib/local-agent';
import type { CanvasCommand } from '@/lib/agent-canvas';
import { createCanvasCommandQueue } from '@/lib/canvas-reconcile';
import { backupDraft, putDraft, readDraft, registerCanvasSession, type RemoteDocument, type DraftCanvas } from '@/lib/canvas-drafts';
import { CanvasSyncSession } from '@/lib/canvas-sync-session';
import { probeVideoMetadata } from '@/lib/video-metadata';

export function LocalAgentBridge({ connected, projectId, canvasId, onCanvasCommand }: { connected: boolean; projectId: string; canvasId: string; onCanvasCommand: (command: CanvasCommand) => Promise<unknown> }) {
  const handler = useRef(onCanvasCommand);
  useEffect(() => { handler.current = onCanvasCommand; }, [onCanvasCommand]);
  const enqueue = useRef(createCanvasCommandQueue());
  useEffect(() => {
    if (!connected) return;
    const clientId = crypto.randomUUID();
    let stopped = false; let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await localApi<{ commands: { id: string; path: string; init?: { method?: string; body?: string } }[] }>('/bridge/poll', { method: 'POST', body: JSON.stringify({ clientId, projectId, canvasId, backgroundCanvases: false, uploads: true, metadata: true }) });
        if (stopped) return;
        void Promise.all(result.commands.map(async (command) => {
          let response: { ok: boolean; data?: unknown; error?: string; uncertain?: boolean };
          try {
            if (/^\/local-canvas\/[\w-]+$/.test(command.path)) {
              const action = JSON.parse(command.init?.body || '{}') as CanvasCommand;
              if (command.path !== `/local-canvas/${action.projectId}` || !action.canvasId) throw new Error('画布项目或目标画布不一致');
              const pending = enqueue.current(action.projectId, action.canvasId, () => handler.current(action));
              response = { ok: true, data: await pending };
            } else if (/^\/local-metadata\/[\w-]+$/.test(command.path)) {
              const payload = JSON.parse(command.init?.body || '{}');
              if (command.path !== `/local-metadata/${payload.projectId}` || !/^[\w-]+$/.test(payload.assetId)) throw new Error('视频元数据项目不一致');
              response = { ok: true, data: await probeVideoMetadata(payload.projectId, payload.assetId) };
            } else if (/^\/local-upload\/[\w-]+$/.test(command.path)) {
              const payload = JSON.parse(command.init?.body || '{}');
              if (command.path !== `/local-upload/${payload.projectId}`) throw new Error('上传项目不一致');
              const data = await requestMakerBridge({ action: 'upload', payload }, 110000);
              response = { ok: true, data };
            } else {
            const method = command.init?.method || 'GET';
            if (!/^\/(projects(?:\/[\w-]+(?:\/assets(?:\/[\w-]+(?:\/url)?)?|\/assets\/browse|\/generation-jobs|\/resources)?)?|generation\/models)(\?[^#]*)?$/.test(command.path)
              || !['GET', 'POST'].includes(method) || (method === 'POST' && !/^\/projects\/[\w-]+\/generation-jobs$/.test(command.path))) throw new Error('本地 Agent 请求超出允许范围');
            const data = await requestMakerBridge({ action: 'api', path: command.path, init: command.init }, method === 'POST' ? 110000 : 30000);
            response = { ok: true, data };
            }
          } catch (error) { response = { ok: false, error: error instanceof Error ? error.message : '浏览器调用失败', uncertain: true }; }
          // Never replay the company request if acknowledgement delivery fails.
          for (let attempt = 0; attempt < 3; attempt++) {
            try { await localApi('/bridge/result', { method: 'POST', body: JSON.stringify({ clientId, id: command.id, ...response }) }); break; }
            catch { if (attempt === 2) break; }
          }
        }));
      } catch { /* Storage badge reports connectivity; paid commands are never replayed. */ }
      if (!stopped) timer = setTimeout(() => void poll(), 1000);
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [connected, projectId, canvasId]);
  return null;
}

export type StoredCanvas = { version: number; projectId: string; nodes: unknown[]; edges: unknown[] };

export function LocalStoragePanel({ projectId, canvasId, title, canvas, onRestore, onTitle, onRead }: { projectId: string; canvasId: string; title: string; canvas: StoredCanvas; onRestore: (canvas: StoredCanvas, discardDrafts?: boolean) => void; onTitle: (title: string) => void; onRead: () => StoredCanvas }) {
  const handlers = useRef({ onRestore, onTitle, onRead, title, canvas });
  useLayoutEffect(() => { handlers.current = { onRestore, onTitle, onRead, title, canvas }; }, [onRestore, onTitle, onRead, title, canvas]);
  const sessionRef = useRef<CanvasSyncSession | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('连接画布服务…');
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const [archiveStatus, setArchiveStatus] = useState('');
  const [savedAt, setSavedAt] = useState('');
  useEffect(() => {
    let stopped = false; let timer: ReturnType<typeof setTimeout>; let count = 0;
    const session = new CanvasSyncSession({
      projectId, canvasId, title: () => handlers.current.title,
      read: () => handlers.current.onRead() as DraftCanvas,
      apply: next => handlers.current.onRestore({ ...next, version: 3 }),
      onTitle: value => handlers.current.onTitle(value),
      api: localApi,
      load: () => readDraft(projectId, canvasId),
      persist: record => putDraft(projectId, canvasId, record),
      editingNodeId: () => document.activeElement instanceof HTMLTextAreaElement ? document.activeElement.dataset.nodeId : undefined,
    });
    sessionRef.current = session;
    const unregister = registerCanvasSession(projectId, canvasId, { flush: () => session.flushAll() });
    async function tick() {
      try {
        await session.flush();
        if (stopped) return;
        setLabel(session.deferred ? '编辑中，更新待显示' : '画布已保存'); setNotice(session.deferred ? '该文本收到其他修改，结束输入后再核对更新；当前草稿已保留。' : '编辑已提交到本机画布服务；MinIO 在后台保存快照和媒体副本。');
        setConflict(false); setSavedAt(session.base?.savedAt || '');
        if (count++ % 8 === 0) {
          const status = await localApi<{ browserConnected: boolean; pendingArchives: number; archiveErrors: number; pendingSnapshots: number; snapshotError?: string }>('/status');
          if (!stopped) setArchiveStatus(`MinIO 待备份画布 ${status.pendingSnapshots} 张 · 待归档素材 ${status.pendingArchives} 项${status.archiveErrors ? `，其中 ${status.archiveErrors} 项未成功` : ''}${status.snapshotError ? ` · 备份异常：${status.snapshotError}` : ''} · ${status.browserConnected ? '公司接口已连接' : '公司接口等待 Chrome'}`);
        }
      } catch (error) {
        if (stopped) return;
        setConflict(session.conflict);
        setLabel(session.conflict ? '部分修改待处理' : '草稿待同步');
        setNotice(error instanceof Error ? error.message : '保存失败，请保留页面并导出备份');
      } finally { if (!stopped) timer = setTimeout(() => void tick(), 750); }
    }
    const persistOnHide = () => { void session.persist().catch(() => {}); };
    // Keep typing recoverable even while an unrelated network request is stalled.
    const draftTimer = setInterval(() => { void session.persist().catch(error => {
      if (!stopped) { setLabel('草稿保存失败'); setNotice(error instanceof Error ? error.message : '请保留页面并导出备份'); }
    }); }, 500);
    window.addEventListener('pagehide', persistOnHide);
    void tick();
    return () => {
      stopped = true; session.stopped = true; clearTimeout(timer); clearInterval(draftTimer); unregister();
      window.removeEventListener('pagehide', persistOnHide);
      void session.persist().catch(() => {});
    };
  }, [projectId, canvasId]);

  async function adoptServer() {
    const session = sessionRef.current; if (!session) return;
    try {
      await backupDraft(projectId, canvasId, handlers.current.onRead() as DraftCanvas, 'before-adopt-server');
      const remote = await localApi<RemoteDocument>(`/projects/${projectId}/canvases/${canvasId}`);
      session.pending = undefined; session.base = remote; session.ready = true;
      handlers.current.onRestore({ ...remote.canvas, version: 3 }, true); handlers.current.onTitle(remote.title);
      await session.persist(); session.error = undefined; session.conflict = false; setConflict(false);
    } catch (error) { setNotice(error instanceof Error ? error.message : '草稿备份失败'); }
  }
  async function saveDraftAsCanvas() {
    try {
      const draft = handlers.current.onRead(); await backupDraft(projectId, canvasId, draft as DraftCanvas, 'conflict-copy');
      const id = `canvas_${crypto.randomUUID().replaceAll('-', '')}`;
      await localApi(`/projects/${projectId}/canvases/${id}`, { method: 'PUT', body: JSON.stringify({ canvas: draft, title: `${handlers.current.title}-草稿副本`, baseRevision: null, createOnly: true }) });
      setNotice('草稿已另存为独立画布，可在画布列表中选择。当前冲突仍保留，确认后可采用服务端版本。');
    } catch (error) { setNotice(error instanceof Error ? error.message : '另存失败'); }
  }
  return <div className="local-storage-control">
    <button type="button" onClick={() => setOpen(!open)} title={notice}><Database size={14} />{label}</button>
    {open && <section className="local-storage-panel">
      <header><strong>画布保存与 Agent</strong><button onClick={() => setOpen(false)} aria-label="关闭存储面板"><X size={16} /></button></header>
      <p>{notice}</p><p>{archiveStatus}</p>
      {savedAt && <p>最近保存：{new Date(savedAt).toLocaleString()}</p>}
      {conflict && <div><p>双方修改均已保留。采用服务端版本前，会先保存本机草稿备份。</p><button onClick={() => void saveDraftAsCanvas()}>将草稿另存为画布</button><button onClick={() => void adoptServer()}>采用服务端版本</button></div>}
      <p>CLI / MCP 可直接编辑已保存画布，无需打开本页面。公司生成和上传仍需 Chrome 登录连接。</p>
    </section>}
  </div>;
}
