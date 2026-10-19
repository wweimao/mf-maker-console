'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Database, X } from 'lucide-react';
import { requestMakerBridge } from '@/lib/mf-maker-canvas-bridge';
import { localApi } from '@/lib/local-agent';
import type { CanvasCommand } from '@/lib/agent-canvas';
import { serializeCanvas, canvasSyncDecision, describeCanvasDifference } from '@/agent/canvas-document.mjs';
import { readCanvasForReconcile } from '@/lib/canvas-reconcile';

export function LocalAgentBridge({ connected, projectId, onCanvasCommand }: { connected: boolean; projectId: string; onCanvasCommand: (command: CanvasCommand) => Promise<unknown> }) {
  const handler = useRef(onCanvasCommand);
  useEffect(() => { handler.current = onCanvasCommand; }, [onCanvasCommand]);
  const sequence = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (!connected) return;
    const clientId = crypto.randomUUID();
    let stopped = false; let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await localApi<{ commands: { id: string; path: string; init?: { method?: string; body?: string } }[] }>('/bridge/poll', { method: 'POST', body: JSON.stringify({ clientId, projectId }) });
        if (stopped) return;
        void Promise.all(result.commands.map(async (command) => {
          let response: { ok: boolean; data?: unknown; error?: string; uncertain?: boolean };
          try {
            if (command.path === `/local-canvas/${projectId}`) {
              const action = JSON.parse(command.init?.body || '{}') as CanvasCommand;
              if (action.projectId !== projectId) throw new Error('画布项目不一致');
              const pending = sequence.current.catch(() => {}).then(() => handler.current(action));
              sequence.current = pending;
              response = { ok: true, data: await pending };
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
  }, [connected, projectId]);
  return null;
}

export type StoredCanvas = { version: number; projectId: string; nodes: unknown[]; edges: unknown[] };
type RemoteCanvas = { revision: string; savedAt: string; title?: string; canvas: StoredCanvas };
const serialize = (canvas: StoredCanvas) => serializeCanvas(canvas);

export function LocalStoragePanel({ projectId, canvasId, title, canvas, onRestore }: { projectId: string; canvasId: string; title: string; canvas: StoredCanvas; onRestore: (canvas: StoredCanvas) => void }) {
  const latest = useRef('');
  const source = useRef(canvas);
  const serializedSource = useRef<StoredCanvas | undefined>(undefined);
  const refreshLatest = () => {
    const prior = serializedSource.current;
    if (!prior || prior.nodes !== source.current.nodes || prior.edges !== source.current.edges || prior.projectId !== source.current.projectId) {
      latest.current = serialize(source.current); serializedSource.current = source.current;
    }
  };
  const latestTitle = useRef(title);
  const restoreHandler = useRef(onRestore);
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('连接存储…');
  const [notice, setNotice] = useState('');
  const [remote, setRemote] = useState<RemoteCanvas | null>(null);
  const [conflict, setConflict] = useState(false);
  const [differences, setDifferences] = useState<string[]>([]);
  const [archiveStatus, setArchiveStatus] = useState('');
  const control = useRef({ ready: false, revision: null as string | null, saved: '', savedTitle: '', conflict: false, busy: false });
  useLayoutEffect(() => { source.current = canvas; latestTitle.current = title; restoreHandler.current = onRestore; }, [canvas, title, onRestore]);
  useEffect(() => {
    let stopped = false; let timer: ReturnType<typeof setTimeout>;
    const metaKey = `mf-minio-sync/v2/${projectId}/${canvasId}`;
    const state = { ready: false, revision: null as string | null, saved: '', savedTitle: '', conflict: false, busy: false };
    control.current = state;
    const baseKey = `mf-minio-baseline/v3/${projectId}/${canvasId}`;
    const endpoint = canvasId === 'default' ? `/projects/${projectId}/canvas` : `/projects/${projectId}/canvases/${canvasId}`;
    async function tick() {
      if (state.busy) return;
      state.busy = true;
      try {
        refreshLatest();
        if (!state.ready && !state.conflict) {
          const initial = await readCanvasForReconcile(() => localApi<RemoteCanvas | null>(endpoint), () => { refreshLatest(); return latest.current; }, () => stopped);
          if (!initial) return;
          const stored = initial.remote;
          const localCanvas = JSON.parse(initial.localSnapshot);
          setRemote(stored);
          state.revision = stored?.revision ?? null;
          state.savedTitle = stored?.title || '';
          const decision = canvasSyncDecision(localCanvas, stored?.canvas, stored?.revision, window.localStorage.getItem(metaKey), window.localStorage.getItem(baseKey));
          if (stored && decision === 'conflict') {
            state.conflict = true; setConflict(true); setLabel('画布版本待选择');
            setDifferences(describeCanvasDifference(localCanvas, stored.canvas));
            setNotice('发现实际画布内容差异，请查看下方节点明细后选择版本。');
          } else {
            state.ready = true; state.saved = stored ? serialize(stored.canvas) : '';
            setConflict(false); setDifferences([]);
            if (stored && decision === 'restore') {
              window.localStorage.setItem(`mf-canvas-before-restore/${projectId}/${canvasId}/${Date.now()}`, latest.current);
              latest.current = state.saved; restoreHandler.current(stored.canvas);
            }
            if (stored && ['equal', 'restore'].includes(decision)) {
              window.localStorage.setItem(metaKey, stored.revision);
              window.localStorage.setItem(baseKey, state.saved);
            }
          }
        }
        if (state.ready && !state.conflict && (state.saved !== latest.current || state.savedTitle !== latestTitle.current)) {
          const saving = latest.current;
          const savingTitle = latestTitle.current;
          setLabel('正在保存…');
          const stored = await localApi<RemoteCanvas>(endpoint, { method: 'PUT', body: JSON.stringify({ baseRevision: state.revision, title: savingTitle, canvas: JSON.parse(saving) }) });
          state.revision = stored.revision; state.saved = saving; state.savedTitle = savingTitle;
          window.localStorage.setItem(metaKey, stored.revision);
          window.localStorage.setItem(baseKey, saving);
          if (stopped) return;
          setRemote(stored); setLabel('MinIO 已保存'); setNotice('画布保留版本历史；媒体在后台排队归档。');
        } else if (state.ready && !state.conflict) { setLabel('MinIO 已保存'); setNotice('画布内容已同步，媒体归档状态单独显示。'); }
        const status = await localApi<{ browserConnected: boolean; pendingArchives: number; archiveErrors: number; archiveErrorMessages?: string[] }>('/status');
        if (!stopped) setArchiveStatus(`${status.browserConnected ? 'Agent 已连接' : 'Agent 等待 Chrome'} · 待归档 ${status.pendingArchives} 项${status.archiveErrors ? `，其中 ${status.archiveErrors} 项未成功。${status.archiveErrorMessages?.join('；') || ''}` : ''}`);
      } catch (error) {
        if (stopped) return;
        if ((error as { status?: number }).status === 409) { state.ready = false; state.conflict = false; }
        setLabel('MinIO 待同步'); setNotice(error instanceof Error ? error.message : '存储连接失败；本机画布仍保留');
      } finally { state.busy = false; if (!stopped) timer = setTimeout(() => void tick(), 3000); }
    }
    void tick(); return () => { stopped = true; clearTimeout(timer); };
  }, [projectId, canvasId]);

  function restore() {
    if (!remote || !window.confirm('将用 MinIO 版本恢复当前项目画布。本机当前版本会先保留恢复备份。')) return;
    refreshLatest();
    window.localStorage.setItem(`mf-canvas-before-restore/${projectId}/${canvasId}/${Date.now()}`, latest.current);
    control.current.ready = false; control.current.conflict = false;
    latest.current = serialize(remote.canvas);
    window.localStorage.removeItem(`mf-minio-sync/v2/${projectId}/${canvasId}`);
    setConflict(false); onRestore(remote.canvas);
  }
  function keepLocal() {
    if (!window.confirm('将当前本机画布保存为 MinIO 最新版本？旧版本仍保留在存储历史中。')) return;
    control.current.conflict = false; control.current.ready = true; control.current.saved = '';
    setConflict(false); setLabel('等待保存…');
  }
  return <div className="local-storage-control">
    <button type="button" onClick={() => setOpen(!open)} title={notice}><Database size={14} />{label}</button>
    {open && <section className="local-storage-panel"><header><strong>本机存储与 Agent</strong><button onClick={() => setOpen(false)} aria-label="关闭存储面板"><X size={16} /></button></header>
      <p>{notice}</p><p>{archiveStatus}</p><p>图片、视频、音频按项目保留独立副本。公司原素材不会被移动或删除。</p>
      {conflict && <div className="max-h-48 overflow-auto"><p>本机 {canvas.nodes.length} 个节点 / 存储 {remote?.canvas.nodes.length || 0} 个节点</p><ul>{differences.slice(0, 30).map((detail, i) => <li key={i}>{detail}</li>)}</ul>{differences.length > 30 && <p>另有 {differences.length - 30} 处差异</p>}</div>}
      {remote && <p>最近保存：{new Date(remote.savedAt).toLocaleString()}</p>}
      <div><button disabled={!remote || label === '正在保存…'} onClick={restore}>恢复 MinIO 画布</button>{conflict && <button onClick={keepLocal}>保留本机画布</button>}</div>
      <p>CLI / MCP 使用方式见项目中的 LOCAL-AGENT.md。生成会计费；需保持公司网页和本画布打开。</p>
    </section>}
  </div>;
}
