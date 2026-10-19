'use client';
/* eslint-disable @next/next/no-img-element */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  NodeToolbar,
  NodeResizer,
  Position,
  ReactFlow,
  addEdge,
  useEdgesState,
  useNodesState,
  useKeyPress,
  useUpdateNodeInternals,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react';
import {
  AudioWaveform,
  Check,
  ChevronDown,
  CircleDollarSign,
  Clapperboard,
  Copy,
  Clock3,
  Download,
  FolderOpen,
  ImageIcon,
  Images,
  Layers3,
  Link2,
  MousePointer2,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  Type,
  Redo2,
  Undo2,
  Upload,
  Video,
  WandSparkles,
  Workflow,
} from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { MakerImage, LibraryVideo, MediaConnectionContext, useMakerMedia } from '@/components/maker-media';
import { AssetLibraryActions } from '@/components/asset-library-actions';
import { LocalAgentBridge, LocalStoragePanel, type StoredCanvas } from '@/components/local-agent';
import { localApi, queueLocalArchive } from '@/lib/local-agent';
import { canvasNodePayload, canvasRevision, canvasSignature, editAgentCanvas, summarizeCanvas, type AgentCanvas, type CanvasCommand } from '@/lib/agent-canvas';
import { callMakerApi, pingMakerBridge, uploadMakerAsset } from '@/lib/mf-maker-canvas-bridge';
import type { Asset, BrowseAssetsResponse, GenerationJob, GenerationModel, GenerationModels, Project, ProjectConsumption } from '@/lib/mf-maker-api';
import { compilePrompt, getNodeInputs, migrateUnifiedCanvas, referenceMentions, removeInputReference } from '@/lib/canvas-graph';
import { connectionUiForZoom } from '@/lib/canvas-handles';
import { jobPatch, needsJobSync, readWatchedJobs } from '@/lib/canvas-jobs';
import { replaceNodeMedia } from '@/lib/canvas-replace';
import { filterLibraryAssets, libraryTags, loadProjectLibrary, refreshedLibraryAssets } from '@/lib/asset-library';
import { cloneCanvasSelection, generationSettings, generationSettingKeys } from '@/lib/canvas-actions';
import { absolutePosition, groupSelection, selectionWithChildren, ungroupSelection } from '@/lib/canvas-groups';
import { collectDownloadAssets } from '@/lib/canvas-downloads';
import { downloadSelectionZip } from '@/lib/zip-download';
import { planBatchGeneration, imageTaskCount, batchInputSignature } from '@/lib/canvas-batch';
import { serializeCanvas } from '@/agent/canvas-document.mjs';
import { createCanvasChangeQueue } from '@/lib/canvas-change-queue';
import { createBridgeConnection } from '@/lib/bridge-connection';
import { buildUpscaleRequest, upscaleModels } from '@/lib/video-upscale';
import { VideoUpscaleControls, VideoUpscaleMetadata } from '@/components/video-upscale-controls';
import { hydrateAgentUpscale } from '@/lib/agent-upscale';
import { probeVideoMetadata } from '@/lib/video-metadata';
import { createCanvasHistory, createDisplayNodeProjector, historyDocument, compactHistorySnapshot, stepCanvasHistory } from '@/lib/canvas-performance';
import { useVisibleMedia } from '@/components/visible-media';

type NodeKind = 'assets' | 'prompt' | 'imageGen' | 'imageResult' | 'videoGen' | 'videoUpscale' | 'videoResult' | 'group';

type WorkflowData = {
  kind: NodeKind;
  title: string;
  subtitle: string;
  status?: 'ready' | 'running' | 'succeeded' | 'waiting' | 'failed';
  cost?: number;
  prompt?: string;
  outputAssetId?: string;
  outputAssetType?: Asset['type'];
  outputUrl?: string;
  jobId?: string;
  error?: string;
  assets?: Asset[];
  model?: string;
  resolution?: string;
  ratio?: string;
  quality?: 'low' | 'medium' | 'high';
  videoMode?: 'text_to_video' | 'first_frame' | 'first_last_frame' | 'multimodal';
  duration?: number;
  generateAudio?: boolean;
  batchCount?: number;
  inputTexts?: Array<{ id: string; title: string; text: string }>;
  projectId?: string;
  progress?: number;
  availableModels?: GenerationModel[];
  modelSyncState?: 'idle' | 'loading' | 'ready' | 'error';
  modelSyncError?: string;
  [key: string]: unknown;
};

type WorkflowNode = Node<WorkflowData, 'workflow' | 'canvasGroup'>;
type CanvasClipboard = { projectId: string; nodes: WorkflowNode[]; edges: Edge[] };
type UploadProgress = {
  status: 'running' | 'done';
  done: number;
  total: number;
  current?: string;
  failed: string[];
  projectName: string;
};

type CanvasProject = Pick<Project, 'id' | 'name'> & {
  role: string;
  cost: number;
  tasks: number;
};

const demoProjects: CanvasProject[] = [
  { id: 'cms5fandz001kvav5cvsppy1z', name: 'AI短视频', role: '创作者', cost: 0, tasks: 0 },
  { id: 'cms5fae92001cvav5t99a5gir', name: 'AI漫剧-关羽', role: '创作者', cost: 0, tasks: 0 },
  { id: 'cms5fajb7001gvav599ws958a', name: 'AI漫剧-刘禅', role: '创作者', cost: 0, tasks: 0 },
  { id: 'cms5fa7860018vav5oz1dk8lq', name: 'AI漫剧-吕布', role: '项目经理', cost: 0, tasks: 0 },
];

const edgeStyle = { stroke: '#888e94', strokeWidth: 1.2 };
const liveTextDrafts = new Map<string, string>();

const supportedMediaExtensions = /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|svg|webp|aac|flac|m4a|mp3|oga|ogg|wav|webm|avi|m4v|mkv|mov|mp4|mpeg|mpg)$/i;

function isSupportedMediaFile(file: File) {
  return /^(?:image|video|audio)\//.test(file.type) || (!file.type && supportedMediaExtensions.test(file.name));
}

function hasDraggedFiles(dataTransfer: DataTransfer) {
  return Array.from(dataTransfer.types).includes('Files');
}

function chooseOption(options: string[] | undefined, current: string | undefined, preferred: string) {
  if (!options?.length) return current || preferred;
  if (current && options.includes(current)) return current;
  if (options.includes(preferred)) return preferred;
  return options[0];
}

function modelDuration(model: GenerationModel | undefined, current?: number) {
  const range = model?.durationRange ?? { min: 4, max: 15, default: 5 };
  const min = Math.max(1, Math.round(Number(range.min) || 4));
  const max = Math.max(min, Math.round(Number(range.max) || 15));
  const fallback = Math.min(max, Math.max(min, Math.round(Number(range.default) || 5)));
  return { min, max, value: Math.min(max, Math.max(min, Math.round(Number(current) || fallback))), default: fallback };
}



export default function Home() {
  const panHeld = useKeyPress('Space');
  const [projectList, setProjectList] = useState<CanvasProject[]>(demoProjects);
  const [projectId, setProjectId] = useState(demoProjects[0].id);
  const [canvasId, setCanvasId] = useState('default');
  const [canvasList, setCanvasList] = useState<Array<{ id: string; title: string }>>([{ id: 'default', title: '原画布' }]);
  const deletedCanvasIdsRef = useRef(new Map<string, Set<string>>());
  const [nodes, setNodes, onNodesChange] = useNodesState<WorkflowNode>([]);
  const nodeChangeQueue = useMemo(() => createCanvasChangeQueue(onNodesChange,
    (callback) => window.requestAnimationFrame(callback),
    (handle) => window.cancelAnimationFrame(handle)), [onNodesChange]);
  // Never replay measurements from the previous project or an unmounted canvas.
  useLayoutEffect(() => () => nodeChangeQueue.cancel(), [nodeChangeQueue, projectId, canvasId]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectionDragging, setSelectionDragging] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadNotice, setDownloadNotice] = useState('');
  const [batchPreview, setBatchPreview] = useState<(ReturnType<typeof planBatchGeneration> & { projectId: string; canvasId: string; signature: string }) | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const batchBusyRef = useRef(false);
  const nodeSubmitLocks = useRef(new Set<string>());
  const [canvasReady, setCanvasReady] = useState(false);
  const [referenceTarget, setReferenceTarget] = useState<string | null>(null);
  const [replacementTarget, setReplacementTarget] = useState<string | null>(null);
  const [pickingReference, setPickingReference] = useState(false);
  const [bridgeState, setBridgeState] = useState<'checking' | 'connected' | 'demo'>('checking');
  const [bridgeError, setBridgeError] = useState('');
  const reconnectBridgeRef = useRef<() => void>(() => undefined);
  const [generationModels, setGenerationModels] = useState<GenerationModels>({ image: [], video: [] });
  const [modelSyncState, setModelSyncState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [modelSyncError, setModelSyncError] = useState('');
  const [assets, setAssets] = useState<Asset[]>([]);
  const [assetPickerOpen, setAssetPickerOpenState] = useState(false);
  const [assetMenu, setAssetMenu] = useState<{ asset: Asset; x: number; y: number } | null>(null);
  const setAssetPickerOpen = useCallback((open: boolean) => { setAssetMenu(null); setAssetPickerOpenState(open); }, []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [assetLoading, setAssetLoading] = useState(false);
  const [assetError, setAssetError] = useState('');
  const [assetSearch, setAssetSearch] = useState('');
  const [assetType, setAssetType] = useState<Asset['type'] | 'all'>('all');
  const [assetTag, setAssetTag] = useState('');
  const [assetUntagged, setAssetUntagged] = useState(false);
  const assetRequestRef = useRef(0);
  const assetLoadedProjectRef = useRef<string | null>(null);
  const assetRefreshStartedRef = useRef(new Map<string, number>());
  const modelRequestRef = useRef(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyJobs, setHistoryJobs] = useState<GenerationJob[]>([]);
  const [flowInstance, setFlowInstance] = useState<ReactFlowInstance<WorkflowNode, Edge> | null>(null);
  const [flowZoom, setFlowZoom] = useState(1);
  const [nodeMenu, setNodeMenu] = useState<{ x: number; y: number; position?: { x: number; y: number }; sourceNodeId?: string; contextNodeId?: string } | null>(null);
  const [canvasClipboard, setCanvasClipboard] = useState<CanvasClipboard | null>(null);
  const pointerPositionRef = useRef<{ x: number; y: number } | null>(null);
  const pasteCountRef = useRef(0);
  const parameterMemoryRef = useRef(new Map<string, Partial<WorkflowData>>());
  const altDragRef = useRef<{ projectId: string; originals: WorkflowNode[]; ids: Map<string, string> } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
  const [assetDragActive, setAssetDragActive] = useState(false);
  const [canvasFileDragActive, setCanvasFileDragActive] = useState(false);
  const canvasStore = useRef(new Map<string, { nodes: WorkflowNode[]; edges: Edge[] }>());
  const backgroundCanvasWritesRef = useRef(new Set<string>());
  const activeProjectRef = useRef(projectId);
  const activeCanvasRef = useRef(canvasId);
  const agentCanvasRef = useRef<AgentCanvas>({ projectId, canvasId, nodes, edges });
  useLayoutEffect(() => { agentCanvasRef.current = { projectId, canvasId, nodes, edges }; }, [projectId, canvasId, nodes, edges]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const canvasShellRef = useRef<HTMLElement | null>(null);
  const assetPanelRef = useRef<HTMLElement | null>(null);
  const assetDragDepthRef = useRef(0);
  const canvasDragDepthRef = useRef(0);
  const uploadLockRef = useRef(false);
  const canvasHistoryRef = useRef(createCanvasHistory(JSON.stringify({ nodes: [], edges: [] })));

  const project = projectList.find((item) => item.id === projectId) ?? projectList[0] ?? demoProjects[0];
  const canvasTitle = canvasList.find((item) => item.id === canvasId)?.title || '原画布';
  const uploading = uploadProgress?.status === 'running';
  const selectedNode = nodes.find((node) => node.id === selectedNodeId) ?? null;
  const selectedNodes = nodes.filter((node) => node.selected);
  const sharedSelection = selectedNodes.length > 1 || selectedNodes.some((node) => node.data.kind === 'group');
  const hideNodeEditor = selectionDragging || sharedSelection;
  const previewSize = flowZoom < 0.5 ? 192 : flowZoom > 1.25 ? 768 : 384;
  const visibleAssets = useMemo(() => filterLibraryAssets(assets, { query: assetSearch, type: assetType, tag: assetTag, untagged: assetUntagged }), [assets, assetSearch, assetType, assetTag, assetUntagged]);
  const availableAssetTags = useMemo(() => libraryTags(assets, assetType), [assets, assetType]);
  const closeAssetMenu = useCallback(() => setAssetMenu(null), []);
  const updateLibraryAsset = useCallback((asset: Asset) => {
    if (activeProjectRef.current !== asset.projectId) return;
    assetRequestRef.current += 1;
    setAssetLoading(false);
    setAssets((current) => current.map((item) => item.id === asset.id ? { ...item, ...asset } : item));
    setNodes((current) => current.map((node) => node.data.assets?.some((item) => item.id === asset.id) ? { ...node, data: { ...node.data, assets: node.data.assets.map((item) => item.id === asset.id ? { ...item, ...asset } : item) } } : node));
  }, [setNodes]);
  const removeLibraryAsset = useCallback((asset: Asset) => {
    if (activeProjectRef.current !== asset.projectId) return;
    assetRequestRef.current += 1;
    setAssetLoading(false);
    setAssets((current) => current.filter((item) => item.id !== asset.id));
    setNodes((current) => current.map((node) => node.data.outputAssetId === asset.id || (node.data.kind === 'assets' && node.data.assets?.some((item) => item.id === asset.id))
      ? { ...node, data: { ...node.data, mediaDeleted: true, error: '该素材已从公司素材库删除，请使用“替换素材”。' } } : node));
  }, [setNodes]);
  /* oxlint-disable react/react-compiler -- Keep graph nodes stable while the library's live search changes only its own filter. */
  const projectDisplayNodes = useMemo(() => createDisplayNodeProjector(), []);
  const displayNodes = useMemo(() => projectDisplayNodes(nodes, edges, projectId, (node) => {
    const modelType = node.data.kind === 'videoUpscale' ? 'videoSuperResolution' : node.data.kind === 'imageGen' || node.data.kind === 'imageResult' ? 'image' : node.data.kind === 'videoGen' || node.data.kind === 'videoResult' ? 'video' : null;
    return { hideNodeEditor, previewSize, ...(modelType ? { availableModels: generationModels[modelType], modelSyncState, modelSyncError } : {}) };
  }), [projectDisplayNodes, nodes, edges, projectId, hideNodeEditor, previewSize, generationModels, modelSyncState, modelSyncError]);
  /* oxlint-enable react/react-compiler */
  const connectionUi = connectionUiForZoom(flowZoom);
  const connectionStyle = {
    '--connection-handle-size': `${connectionUi.handleSize}px`,
    '--connection-dot-size': `${connectionUi.dotSize}px`,
    '--connection-add-offset': `${connectionUi.addOffset}px`,
    '--connection-add-size': `${connectionUi.addSize}px`,
    '--connection-add-icon-size': `${connectionUi.addIconSize}px`,
  } as CSSProperties;
  const handleNodeIds = useMemo(() => nodes.filter((node) => node.data.kind !== 'group').map((node) => node.id).join('\t'), [nodes]);

  useEffect(() => {
    activeProjectRef.current = projectId;
    activeCanvasRef.current = canvasId;
  }, [projectId, canvasId]);

  useEffect(() => {
    let local: Array<{ id: string; title: string }> = [];
    try { local = JSON.parse(window.localStorage.getItem(canvasListKey(projectId)) || '[]'); } catch { /* Preserve malformed local registry. */ }
    const valid = local.filter((item) => /^[\w-]{1,120}$/.test(item.id) && typeof item.title === 'string');
    let cachedDeleted: string[] = [];
    try { cachedDeleted = JSON.parse(window.localStorage.getItem(canvasDeletedKey(projectId)) || '[]'); } catch { /* Keep the remote list available. */ }
    const deleted = new Set(cachedDeleted.filter((id) => typeof id === 'string' && /^[\w-]{1,120}$/.test(id)));
    deletedCanvasIdsRef.current.set(projectId, deleted);
    let cancelled = false;
    const localTimer = window.setTimeout(() => { if (!cancelled) setCanvasList(mergeCanvasLists([{ id: 'default', title: '原画布' }], valid).filter((item) => !deleted.has(item.id))); }, 0);
    void Promise.all([
      localApi<Array<{ id: string; title: string }>>(`/projects/${projectId}/canvases`),
      localApi<string[]>(`/projects/${projectId}/canvas-deletions`),
    ]).then(([remote, removed]) => {
      if (cancelled || activeProjectRef.current !== projectId) return;
      window.clearTimeout(localTimer);
      const deleted = new Set(removed.filter((id) => typeof id === 'string' && /^[\w-]{1,120}$/.test(id)));
      deletedCanvasIdsRef.current.set(projectId, deleted);
      window.localStorage.setItem(canvasDeletedKey(projectId), JSON.stringify([...deleted]));
      const visible = mergeCanvasLists(remote, valid).filter((item) => !deleted.has(item.id));
      window.localStorage.setItem(canvasListKey(projectId), JSON.stringify(visible));
      setCanvasList(visible);
    }).catch(() => {});
    return () => { cancelled = true; window.clearTimeout(localTimer); };
  }, [projectId]);

  useEffect(() => {
    const saved = window.localStorage.getItem(canvasKey(demoProjects[0].id, 'default')) || window.localStorage.getItem(`mf-maker-flow/v2/${demoProjects[0].id}`);
    try {
      if (!saved) return;
      const parsed = JSON.parse(saved) as { nodes?: WorkflowNode[]; edges?: Edge[] };
      if (Array.isArray(parsed.nodes) && Array.isArray(parsed.edges)) {
        const migrated = migrateUnifiedCanvas(parsed.nodes, parsed.edges, demoProjects[0].id);
        const initial = { projectId: demoProjects[0].id, nodes: migrated.nodes, edges: migrated.edges };
        canvasHistoryRef.current = createCanvasHistory(compactHistorySnapshot(initial), undefined, undefined, historyDocument(initial));
        setNodes(sanitizeCanvasNodes(migrated.nodes));
        setEdges(migrated.edges);
      }
    } catch { /* Retain malformed legacy data for recovery. */ }
    finally { setCanvasReady(true); }
  }, [setEdges, setNodes]);

  useEffect(() => {
    if (!canvasReady) return;
    const timer = window.setTimeout(() => {
      if (altDragRef.current) return;
      window.localStorage.setItem(canvasKey(projectId, canvasId), JSON.stringify({ version: 3, projectId, nodes, edges }));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [canvasReady, edges, nodes, projectId, canvasId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (altDragRef.current) return;
      const next = compactHistorySnapshot({ projectId, nodes, edges });
      const key = historyDocument({ projectId, nodes, edges });
      const history = canvasHistoryRef.current;
      history.record(next, key);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [edges, nodes, projectId]);

  useEffect(() => {
    const connection = createBridgeConnection({
      read: async () => {
        await pingMakerBridge();
        const makerProjects = await callMakerApi<Project[]>('/projects');
        if (!Array.isArray(makerProjects) || makerProjects.some((item) => !item.id || !item.name)) throw new Error('公司网站返回的项目列表格式不正确，请确认登录状态');
        if (!makerProjects.length) throw new Error('当前账号没有可访问的项目');
        return makerProjects;
      },
      onChecking: () => setBridgeState('checking'),
      onConnected: (makerProjects) => {
        const normalized = makerProjects.map((item) => ({
          id: item.id,
          name: item.name,
          role: item.memberRole === 'pm' ? '项目经理' : '创作者',
          cost: 0,
          tasks: 0,
        }));
        setProjectList(normalized);
        setBridgeError('');
        setBridgeState('connected');
      },
      onError: (message) => { setBridgeError(message); setBridgeState('demo'); },
      schedule: (callback, delay) => window.setTimeout(callback, delay),
      cancel: (timer) => window.clearTimeout(timer),
    });
    reconnectBridgeRef.current = connection.reconnect;
    const focus = () => { void connection.check(); };
    const visible = () => { if (document.visibilityState === 'visible') focus(); };
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', visible);
    void connection.check();
    return () => { connection.stop(); reconnectBridgeRef.current = () => undefined; window.removeEventListener('focus', focus); document.removeEventListener('visibilitychange', visible); };
  }, []);

  const loadGenerationModels = useCallback(async () => {
    const requestId = ++modelRequestRef.current;
    setModelSyncState('loading');
    setModelSyncError('');
    try {
      const response = await callMakerApi<GenerationModels>('/generation/models');
      const normalized = {
        image: Array.isArray(response?.image) ? response.image.filter((model) => model?.id && model?.label) : [],
        video: Array.isArray(response?.video) ? response.video.filter((model) => model?.id && model?.label) : [],
        videoSuperResolution: Array.isArray(response?.videoSuperResolution) ? response.videoSuperResolution.filter((model) => model?.id && model?.label) : [],
      };
      if (modelRequestRef.current === requestId) {
        setGenerationModels(normalized);
        setModelSyncState('ready');
        if (!normalized.image.length || !normalized.video.length) setModelSyncError('平台当前没有返回完整的可用模型');
      }
      return normalized;
    } catch (error) {
      if (modelRequestRef.current === requestId) {
        setModelSyncState('error');
        setModelSyncError(error instanceof Error ? error.message : '模型同步失败');
      }
      return null;
    }
  }, []);

  useEffect(() => {
    if (bridgeState !== 'connected') return;
    const refresh = () => void loadGenerationModels();
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    refresh();
    const timer = window.setInterval(refresh, 5 * 60 * 1000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [bridgeState, loadGenerationModels]);

  useEffect(() => {
    if (bridgeState !== 'connected') return;
    let cancelled = false;
    callMakerApi<ProjectConsumption>(`/projects/${projectId}/consumption?timeMode=day&date=${todayKey()}`)
      .then((consumption) => {
        if (cancelled) return;
        setProjectList((current) => current.map((item) => item.id === projectId ? {
          ...item,
          cost: consumption.totals.totalCostYuan,
          tasks: consumption.totals.billedJobCount,
        } : item));
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [bridgeState, projectId]);

  const loadAssets = useCallback(async (targetProjectId: string) => {
    if (bridgeState !== 'connected') return;
    const requestId = ++assetRequestRef.current;
    const isCurrent = () => assetRequestRef.current === requestId && activeProjectRef.current === targetProjectId;
    const hadExisting = assetLoadedProjectRef.current === targetProjectId;
    assetRefreshStartedRef.current.set(targetProjectId, Date.now());
    setAssetLoading(true);
    setAssetError('');
    try {
      const result = await loadProjectLibrary(targetProjectId, (path) => callMakerApi<BrowseAssetsResponse>(path), {
        isCurrent,
        onProgress: (loaded) => { if (isCurrent() && !hadExisting) setAssets(loaded); },
      });
      if (isCurrent()) {
        setAssets((current) => refreshedLibraryAssets(current, result.assets, result.errors, hadExisting));
        assetLoadedProjectRef.current = targetProjectId;
        if (result.errors.length) assetRefreshStartedRef.current.set(targetProjectId, Date.now() - 45_000);
        setAssetError(result.errors.length ? `部分素材未加载完整。${result.errors.join('；')}` : '');
      }
    } catch (error) {
      if (isCurrent()) {
        assetRefreshStartedRef.current.set(targetProjectId, Date.now() - 45_000);
        setAssetError(error instanceof Error ? error.message : '素材读取失败');
      }
    } finally {
      if (isCurrent()) setAssetLoading(false);
    }
  }, [bridgeState]);

  useEffect(() => {
    if (bridgeState !== 'connected') return;
    const timer = window.setTimeout(() => void loadAssets(projectId), 0);
    return () => window.clearTimeout(timer);
  }, [bridgeState, loadAssets, projectId]);

  useEffect(() => {
    if (!assetPickerOpen || bridgeState !== 'connected') return;
    const refreshIfStale = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - (assetRefreshStartedRef.current.get(projectId) || 0) < 60_000) return;
      void loadAssets(projectId);
    };
    refreshIfStale();
    const timer = window.setInterval(refreshIfStale, 30_000);
    window.addEventListener('focus', refreshIfStale);
    document.addEventListener('visibilitychange', refreshIfStale);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshIfStale);
      document.removeEventListener('visibilitychange', refreshIfStale);
    };
  }, [assetPickerOpen, bridgeState, loadAssets, projectId]);

  const onConnect = useCallback(
    (connection: Connection) => setEdges((current) => connection.source === connection.target ? current : addEdge({ ...connection, type: 'default', style: edgeStyle }, current)),
    [setEdges],
  );

  const handleAgentCanvas = useCallback(async (command: CanvasCommand) => {
    if (!canvasReady || command.projectId !== activeProjectRef.current) throw new Error('请在 Chrome 画布中打开指定项目');
    const targetCanvasId = command.canvasId || activeCanvasRef.current;
    if (targetCanvasId !== activeCanvasRef.current) {
      const key = `${command.projectId}/${targetCanvasId}`;
      const mutating = !['read', 'prepare'].includes(command.operation);
      if (mutating) backgroundCanvasWritesRef.current.add(key);
      try {
        const endpoint = targetCanvasId === 'default' ? `/projects/${command.projectId}/canvas` : `/projects/${command.projectId}/canvases/${targetCanvasId}`;
        const remote = await localApi<{ revision: string; title: string; canvas: StoredCanvas } | null>(endpoint);
        if (!remote?.canvas || remote.canvas.projectId !== command.projectId) throw new Error('目标画布尚未保存到 MinIO，请先在网页中保存');
        if (activeCanvasRef.current === targetCanvasId || activeProjectRef.current !== command.projectId) throw new Error('画布已切换，请重新读取后重试');
        let current: AgentCanvas = { projectId: command.projectId, canvasId: targetCanvasId, nodes: remote.canvas.nodes as WorkflowNode[], edges: remote.canvas.edges as Edge[] };
        const localKey = canvasKey(command.projectId, targetCanvasId);
        const localRaw = window.localStorage.getItem(localKey);
        if (localRaw) {
          let local: StoredCanvas;
          try { local = JSON.parse(localRaw) as StoredCanvas; } catch { throw new Error('目标画布的本机数据无法读取，请先在网页中处理'); }
          if (local.projectId !== command.projectId || canvasSignature({ projectId: command.projectId, nodes: local.nodes as WorkflowNode[], edges: local.edges as Edge[] }) !== canvasSignature({ projectId: command.projectId, nodes: current.nodes, edges: current.edges })) throw new Error('目标画布的本机数据与 MinIO 不同，请先在网页中解决同步冲突');
        }
        const revision = await canvasRevision(current);
        if (command.operation === 'read') return { ...summarizeCanvas(current), canvasId: targetCanvasId, revision };
        if (['prepare', 'claim'].includes(command.operation)) {
          current = await hydrateAgentUpscale(current, command.nodeId || '', probeVideoMetadata);
          if (activeCanvasRef.current === targetCanvasId || activeProjectRef.current !== command.projectId) throw new Error('画布已切换，请重新读取后重试');
          if (window.localStorage.getItem(localKey) !== localRaw) throw new Error('目标画布的本机数据已改变，请重新读取后重试');
        }
        if (command.operation === 'prepare') {
          const payload = canvasNodePayload(current, command.nodeId || '');
          return { payload, claimToken: JSON.stringify(payload), canvasId: targetCanvasId, revision };
        }
        let journalKey = '';
        if (!['result', 'claim'].includes(command.operation)) {
          if (!command.requestId) throw new Error('画布修改需要稳定 requestId');
          journalKey = `mf-agent-edit/v2/${command.projectId}/${targetCanvasId}/${command.requestId}`;
          const existing = window.localStorage.getItem(journalKey);
          if (existing) { const saved = JSON.parse(existing); if (saved.command !== JSON.stringify(command)) throw new Error('requestId 已被用于另一项操作'); return saved.result; }
          if (command.expectedRevision !== revision) throw new Error('画布已改变，Agent 不能覆盖你的修改；请先 canvas_read');
        }
        const next = editAgentCanvas(current, command);
        if (activeCanvasRef.current === targetCanvasId || activeProjectRef.current !== command.projectId) throw new Error('画布已切换，请重新读取后重试');
        const saved = await localApi<{ revision: string }>(endpoint, { method: 'PUT', body: JSON.stringify({ baseRevision: remote.revision, title: remote.title, canvas: { version: 3, projectId: command.projectId, nodes: next.nodes, edges: next.edges } }) });
        window.localStorage.setItem(localKey, JSON.stringify({ version: 3, projectId: command.projectId, nodes: next.nodes, edges: next.edges }));
        window.localStorage.setItem(`mf-minio-sync/v2/${command.projectId}/${targetCanvasId}`, saved.revision);
        const result = { applied: true, projectId: command.projectId, canvasId: targetCanvasId, nodeId: command.nodeId, requestId: command.requestId };
        if (journalKey) window.localStorage.setItem(journalKey, JSON.stringify({ command: JSON.stringify(command), result }));
        return result;
      } finally { if (mutating) backgroundCanvasWritesRef.current.delete(key); }
    }
    if (altDragRef.current) throw new Error('正在拖动节点，请结束拖动后重试');
    const snapshot = () => ({ ...agentCanvasRef.current, nodes: agentCanvasRef.current.nodes.map((node) => liveTextDrafts.has(node.id) ? { ...node, data: { ...node.data, prompt: liveTextDrafts.get(node.id) } } : node) });
    let current = snapshot(); const signature = canvasSignature(current);
    const revision = await canvasRevision(current);
    if (signature !== canvasSignature(snapshot()) || command.projectId !== activeProjectRef.current) throw new Error('画布正在变化，请重新读取后重试');
    const currentCanvasId = activeCanvasRef.current;
    if (command.operation === 'read') return { ...summarizeCanvas(current), canvasId: currentCanvasId, revision };
    if (['prepare', 'claim'].includes(command.operation)) {
      current = await hydrateAgentUpscale(current, command.nodeId || '', probeVideoMetadata);
      if (signature !== canvasSignature(snapshot()) || command.projectId !== activeProjectRef.current || currentCanvasId !== activeCanvasRef.current) throw new Error('画布正在变化，请重新读取后重试');
    }
    if (command.operation === 'prepare') {
      const payload = canvasNodePayload(current, command.nodeId || '');
      return { payload, claimToken: JSON.stringify(payload), canvasId: currentCanvasId, revision };
    }
    if (command.operation !== 'result' && command.operation !== 'claim') {
      if (!command.requestId) throw new Error('画布修改需要稳定 requestId');
      const journalKey = `mf-agent-edit/v2/${command.projectId}/${currentCanvasId}/${command.requestId}`;
      const existing = window.localStorage.getItem(journalKey);
      if (existing) { const saved = JSON.parse(existing); if (saved.command !== JSON.stringify(command)) throw new Error('requestId 已被用于另一项操作'); return saved.result; }
      if (command.expectedRevision !== revision) throw new Error('画布已改变，Agent 不能覆盖你的修改；请先 canvas_read');
    }
    const next = editAgentCanvas(current, command);
    // Persist before acknowledgement; live UI and localStorage commit in one synchronous turn.
    if (currentCanvasId !== activeCanvasRef.current) throw new Error('画布已切换，请重新读取后重试');
    window.localStorage.setItem(canvasKey(command.projectId, currentCanvasId), JSON.stringify({ version: 3, ...next }));
    agentCanvasRef.current = next;
    if (command.prompt !== undefined && command.nodeId) liveTextDrafts.delete(command.nodeId);
    setNodes(next.nodes as WorkflowNode[]); setEdges(next.edges as Edge[]);
    const result = { applied: true, projectId: command.projectId, canvasId: currentCanvasId, nodeId: command.nodeId, requestId: command.requestId };
    if (!['result', 'claim'].includes(command.operation)) window.localStorage.setItem(`mf-agent-edit/v2/${command.projectId}/${currentCanvasId}/${command.requestId}`, JSON.stringify({ command: JSON.stringify(command), result }));
    return result;
  }, [canvasReady, setEdges, setNodes]);

  const restoreStoredCanvas = useCallback((stored: StoredCanvas) => {
    if (stored.projectId !== activeProjectRef.current) return;
    const restored = migrateUnifiedCanvas(stored.nodes as WorkflowNode[], stored.edges as Edge[], stored.projectId);
    liveTextDrafts.clear();
    setNodes(sanitizeCanvasNodes(restored.nodes)); setEdges(restored.edges); setSelectedNodeId(null);
  }, [setEdges, setNodes]);

  const switchCanvas = useCallback(
    (nextProjectId: string, nextCanvasId = 'default') => {
      if (nextProjectId === projectId && nextCanvasId === canvasId) return;
      if (nodeSubmitLocks.current.size || batchBusyRef.current) { window.alert('正在提交生成任务，请提交完成后再切换画布。'); return; }
      if (backgroundCanvasWritesRef.current.size) { window.alert('Agent 正在保存另一张画布，请稍后切换'); return; }
      const drag = altDragRef.current;
      const transientIds = new Set(drag?.ids.values());
      const savedNodes = nodes.filter((node) => !transientIds.has(node.id)).map((node) => {
        const original = drag?.originals.find((item) => item.id === node.id);
        return original ? { ...node, position: original.position, dragging: false } : node;
      });
      const savedEdges = edges.filter((edge) => !transientIds.has(edge.source) && !transientIds.has(edge.target));
      canvasStore.current.set(`${projectId}/${canvasId}`, { nodes: savedNodes, edges: savedEdges });
      while (canvasStore.current.size > 2) canvasStore.current.delete(canvasStore.current.keys().next().value!);
      window.localStorage.setItem(canvasKey(projectId, canvasId), JSON.stringify({ version: 3, projectId, nodes: savedNodes, edges: savedEdges }));
      let nextCanvas: { nodes: WorkflowNode[]; edges: Edge[] } | undefined;
      try {
        const saved = window.localStorage.getItem(canvasKey(nextProjectId, nextCanvasId)) || (nextCanvasId === 'default' ? window.localStorage.getItem(`mf-maker-flow/v2/${nextProjectId}`) : null);
        nextCanvas = saved ? JSON.parse(saved) : undefined;
      } catch { nextCanvas = undefined; }
      nextCanvas ??= canvasStore.current.get(`${nextProjectId}/${nextCanvasId}`);
      nextCanvas ??= { nodes: [], edges: [] };
      nextCanvas = migrateUnifiedCanvas(nextCanvas.nodes, nextCanvas.edges, nextProjectId);
      activeProjectRef.current = nextProjectId;
      activeCanvasRef.current = nextCanvasId;
      agentCanvasRef.current = { projectId: nextProjectId, canvasId: nextCanvasId, nodes: sanitizeCanvasNodes(nextCanvas.nodes), edges: nextCanvas.edges };
      if (nextProjectId !== projectId) {
        assetRequestRef.current += 1;
        assetLoadedProjectRef.current = null;
        setAssetLoading(false);
        setAssetError('');
        setAssets([]);
      }
      setAssetSearch('');
      setAssetType('all');
      setAssetTag('');
      setAssetUntagged(false);
      setReferenceTarget(null);
      setReplacementTarget(null);
      setPickingReference(false);
      setHistoryJobs([]);
      setHistoryOpen(false);
      setNodeMenu(null);
      altDragRef.current = null;
      liveTextDrafts.clear();
      setProjectId(nextProjectId);
      setCanvasId(nextCanvasId);
      setAssetPickerOpen(false);
      setNodes(sanitizeCanvasNodes(nextCanvas.nodes));
      setEdges(nextCanvas.edges);
      const initial = { projectId: nextProjectId, nodes: nextCanvas.nodes, edges: nextCanvas.edges };
      canvasHistoryRef.current = createCanvasHistory(compactHistorySnapshot(initial), undefined, undefined, historyDocument(initial));
      setSelectedNodeId(null);
    },
    [canvasId, edges, nodes, projectId, setAssetPickerOpen, setEdges, setNodes],
  );

  useEffect(() => {
    if (deletedCanvasIdsRef.current.get(projectId)?.has(canvasId)) switchCanvas(projectId, 'default');
  }, [canvasId, canvasList, projectId, switchCanvas]);

  const createCanvas = useCallback(() => {
    const id = `canvas_${crypto.randomUUID().replaceAll('-', '')}`;
    const title = `画布 ${canvasList.length + 1}`;
    const next = mergeCanvasLists(canvasList, [{ id, title }]);
    window.localStorage.setItem(canvasListKey(projectId), JSON.stringify(next));
    window.localStorage.setItem(canvasKey(projectId, id), JSON.stringify({ version: 3, projectId, nodes: [], edges: [] }));
    setCanvasList(next);
    switchCanvas(projectId, id);
  }, [canvasList, projectId, switchCanvas]);

  const rememberParameters = useCallback((data: WorkflowData) => {
    if (!['imageGen', 'videoGen', 'videoUpscale'].includes(data.kind)) return;
    const key = `mf-maker-settings/v1/${data.projectId}/${data.kind}`;
    const settings = generationSettings(data) as Partial<WorkflowData>;
    parameterMemoryRef.current.set(key, settings);
    try { window.localStorage.setItem(key, JSON.stringify(settings)); } catch { /* Keep session defaults when storage is unavailable. */ }
  }, []);

  const addNode = useCallback(
    (kind: NodeKind, position?: { x: number; y: number }, sourceNodeId?: string) => {
      const imageModel = generationModels.image[0];
      const videoModel = generationModels.video[0];
      const videoDuration = modelDuration(videoModel);
      const count = nodes.filter((node) => node.data.kind === kind).length + 1;
      const meta = {
        assets: ['素材', '从当前项目选择'],
        prompt: ['文本节点', '编写画面与镜头'],
        imageGen: ['图片节点', imageModel?.label || '等待同步可用模型'],
        imageResult: ['图片结果', '等待生成'],
        videoGen: ['视频节点', videoModel?.label || '等待同步可用模型'],
        videoUpscale: ['视频超分', '连接一个源视频'],
        videoResult: ['视频输出', '等待生成'],
        group: ['分组', ''],
      }[kind];
      const id = `${kind}-${crypto.randomUUID()}`;
      const settingsKey = `mf-maker-settings/v1/${projectId}/${kind}`;
      let previousSettings = parameterMemoryRef.current.get(settingsKey);
      if (!previousSettings && ['imageGen', 'videoGen', 'videoUpscale'].includes(kind)) {
        try { const saved = window.localStorage.getItem(settingsKey); if (saved) previousSettings = generationSettings(JSON.parse(saved)) as Partial<WorkflowData>; } catch { /* Fall back to the latest node. */ }
        previousSettings ??= generationSettings([...nodes].reverse().find((item) => item.data.kind === kind)?.data ?? {}) as Partial<WorkflowData>;
      }
      const source = nodes.find((item) => item.id === sourceNodeId);
      const sourcePosition = source ? absolutePosition(source, nodes) : undefined;
      const nodePosition = sourcePosition ? { x: sourcePosition.x + 430, y: sourcePosition.y } : position ?? flowInstance?.screenToFlowPosition({ x: window.innerWidth / 2 - 155, y: window.innerHeight / 2 - 200 }) ?? { x: 300, y: 140 };
      const node: WorkflowNode = {
        id,
        type: 'workflow',
        position: nodePosition,
        data: {
          kind,
          projectId,
          title: `${meta[0]} ${count}`,
          subtitle: meta[1],
          status: 'ready',
          ...(kind === 'imageGen' ? { model: imageModel?.id, resolution: imageModel?.defaultSizeOption || imageModel?.sizeOptions?.[0] || '2K', ratio: chooseOption(imageModel?.ratioOptions, undefined, '1:1'), quality: 'high' as const, batchCount: 1 } : {}),
          ...(kind === 'videoGen' ? { model: videoModel?.id, resolution: videoModel?.resolutionOptions?.[0] || '720p', ratio: chooseOption(videoModel?.ratioOptions, undefined, 'adaptive'), videoMode: 'first_frame' as const, duration: videoDuration.default, generateAudio: videoModel?.generateAudioDefault !== false } : {}),
          ...(kind === 'videoUpscale' ? { model: generationModels.videoSuperResolution?.find((m) => upscaleModels.includes(m.id))?.id || upscaleModels[0], resolution: '480p', ratio: 'source', outputResolution: '720p', outputFps: 30, outputBitrate: 'medium' } : {}),
          ...previousSettings,
        },
      };
      rememberParameters(node.data);
      setNodes((current) => [...current.map((item) => ({ ...item, selected: false })), { ...node, selected: true }]);
      setEdges((current) => [
        ...current,
        ...(sourceNodeId ? [{ id: `${sourceNodeId}-${id}`, source: sourceNodeId, target: id, type: 'default', style: edgeStyle }] : []),
      ]);
      setSelectedNodeId(id);
      setNodeMenu(null);
    },
    [flowInstance, generationModels, nodes, projectId, rememberParameters, setEdges, setNodes],
  );

  const addAssetToCanvas = useCallback((asset: Asset, position?: { x: number; y: number }) => {
    if (asset.projectId !== projectId) return;
    const id = `assets-${crypto.randomUUID()}`;
    const node: WorkflowNode = {
      id,
      type: 'workflow',
      position: position ?? flowInstance?.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 }) ?? { x: 260, y: 260 },
      selected: true,
      data: { kind: 'assets', projectId, title: asset.name || '参考素材', subtitle: `1 项${assetTypeLabel(asset.type)}参考`, status: 'ready', assets: [asset] },
    };
    setNodes((current) => syncPromptReferences([...current.map((item) => ({ ...item, selected: false })), node]));
    setSelectedNodeId(id);
  }, [flowInstance, projectId, setNodes]);

  const snapshotSelection = useCallback((nodeId?: string): CanvasClipboard => {
    const target = nodes.find((node) => node.id === nodeId);
    const selected = nodeId && !target?.selected ? nodes.filter((node) => node.id === nodeId) : nodes.filter((node) => node.selected || node.id === selectedNodeId);
    const expanded = selectionWithChildren(nodes, selected);
    const ids = new Set(expanded.map((node) => node.id));
    return structuredClone({ projectId, nodes: expanded.map((node) => ({ ...node, ...(node.parentId && !ids.has(node.parentId) ? { parentId: undefined, extent: undefined, expandParent: undefined, position: absolutePosition(node, nodes) } : {}), data: { ...node.data, prompt: liveTextDrafts.get(node.id) ?? node.data.prompt } })), edges });
  }, [edges, nodes, projectId, selectedNodeId]);

  const insertCopies = useCallback((clipboard: CanvasClipboard, position?: { x: number; y: number }) => {
    if (!clipboard.nodes.length) return;
    if (clipboard.projectId !== projectId) return window.alert('请切回原项目粘贴节点，避免跨项目混用素材和费用。');
    const roots = clipboard.nodes.filter((node) => !node.parentId);
    const origin = { x: Math.min(...roots.map((node) => node.position.x)), y: Math.min(...roots.map((node) => node.position.y)) };
    const copies = cloneCanvasSelection(clipboard.nodes, clipboard.edges, nodes, projectId, position ? { x: position.x - origin.x, y: position.y - origin.y } : { x: 42, y: 42 });
    setNodes((current) => [...current.map((node) => ({ ...node, selected: false })), ...copies.nodes]);
    setEdges((current) => [...current, ...copies.edges]);
    setSelectedNodeId(copies.nodes[0]?.id ?? null);
    copies.nodes.forEach((node) => rememberParameters(node.data));
    setNodeMenu(null);
  }, [nodes, projectId, rememberParameters, setEdges, setNodes]);

  const copyNodes = useCallback((nodeId?: string) => {
    const snapshot = snapshotSelection(nodeId);
    if (!snapshot.nodes.length) return;
    setCanvasClipboard(snapshot);
    pasteCountRef.current = 0;
    setNodeMenu(null);
  }, [snapshotSelection]);

  const pasteNodes = useCallback((position?: { x: number; y: number }) => {
    if (!canvasClipboard) return;
    const base = position ?? pointerPositionRef.current ?? flowInstance?.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    const offset = position ? 0 : pasteCountRef.current++ * 24;
    insertCopies(canvasClipboard, base ? { x: base.x + offset, y: base.y + offset } : undefined);
  }, [canvasClipboard, flowInstance, insertCopies]);

  const duplicateNode = useCallback((nodeId: string) => insertCopies(snapshotSelection(nodeId)), [insertCopies, snapshotSelection]);

  const startAltDrag = useCallback((event: React.MouseEvent | MouseEvent | TouchEvent, node: WorkflowNode, dragged: WorkflowNode[]) => {
    setNodeMenu(null);
    if (altDragRef.current) return;
    if (!('altKey' in event) || !event.altKey || !('button' in event) || event.button !== 0) return;
    const originals = selectionWithChildren(nodes, dragged.length ? dragged : [node]).map((item) => ({ ...item, data: { ...item.data, prompt: liveTextDrafts.get(item.id) ?? item.data.prompt } }));
    const copies = cloneCanvasSelection(originals, edges, nodes, projectId, { x: 0, y: 0 });
    altDragRef.current = { projectId, originals: structuredClone(originals), ids: copies.ids };
    setNodes((current) => [...current, ...copies.nodes.map((copy) => ({ ...copy, selected: false }))]);
    setEdges((current) => [...current, ...copies.edges]);
  }, [edges, nodes, projectId, setEdges, setNodes]);

  const finishAltDrag = useCallback((_event: React.MouseEvent | MouseEvent | TouchEvent, node: WorkflowNode, dragged: WorkflowNode[]) => {
    const drag = altDragRef.current;
    altDragRef.current = null;
    if (!drag || drag.projectId !== activeProjectRef.current) return;
    const positions = new Map((dragged.length ? dragged : [node]).map((item) => [item.id, item.position]));
    setNodes((current) => {
      const copyPositions = new Map(drag.originals.map((original) => [drag.ids.get(original.id)!, positions.get(original.id) ?? current.find((item) => item.id === original.id)?.position ?? original.position]));
      return current.map((item) => {
        const original = drag.originals.find((source) => source.id === item.id);
        if (original) return { ...item, position: original.position, selected: false, dragging: false };
        const position = copyPositions.get(item.id);
        if (!position) return item;
        const source = drag.originals.find((original) => drag.ids.get(original.id) === item.id)!;
        const copiedParent = source.parentId && drag.ids.has(source.parentId);
        const parentPosition = source.parentId && !copiedParent ? absolutePosition(nodes.find((n) => n.id === source.parentId)!, nodes) : { x: 0, y: 0 };
        return { ...item, position: { x: position.x + parentPosition.x, y: position.y + parentPosition.y }, selected: !copiedParent, dragging: false };
      });
    });
    setSelectedNodeId(drag.ids.get(node.id) ?? [...drag.ids.values()][0]);
    drag.originals.forEach((original) => rememberParameters(original.data));
  }, [nodes, rememberParameters, setNodes]);

  const deleteNode = useCallback((nodeId: string) => {
    const ids = new Set(selectionWithChildren(nodes, nodes.filter((item) => item.id === nodeId)).map((item) => item.id));
    ids.forEach((id) => liveTextDrafts.delete(id));
    setNodes((current) => syncPromptReferences(current.filter((item) => !ids.has(item.id))));
    setEdges((current) => current.filter((edge) => !ids.has(edge.source) && !ids.has(edge.target)));
    setSelectedNodeId((current) => current === nodeId ? null : current);
  }, [nodes, setEdges, setNodes]);

  const makeGroup = () => {
    const groupId = `group-${crypto.randomUUID()}`;
    const group: WorkflowNode = { id: groupId, type: 'canvasGroup', position: { x: 0, y: 0 }, data: { kind: 'group', projectId, title: `分组 ${nodes.filter((node) => node.data.kind === 'group').length + 1}`, subtitle: '' } };
    const next = groupSelection(nodes, selectedNodes, group);
    setNodes(next);
    if (next !== nodes) setSelectedNodeId(groupId);
  };
  const ungroup = () => {
    const ids = new Set(selectedNodes.filter((node) => node.data.kind === 'group').map((node) => node.id));
    setNodes((current) => ungroupSelection(current, ids));
    setSelectedNodeId(null);
  };
  const batchDownload = async () => {
    if (downloadBusy) return;
    const downloads = collectDownloadAssets(selectionWithChildren(nodes, selectedNodes), projectId);
    if (!downloads.length) { setDownloadNotice('选中节点没有可下载的素材或生成结果'); return; }
    setDownloadBusy(true);
    try {
      const result = await downloadSelectionZip(projectId, downloads, `${project.name}-${canvasTitle}`, setDownloadNotice);
      setDownloadNotice(`已将 ${result.count} 项素材合成一个 ZIP，交给浏览器下载：${result.filename}`);
    } catch (error) {
      setDownloadNotice(error instanceof Error && error.name === 'AbortError' ? '已取消打包下载' : error instanceof Error ? error.message : '打包下载失败');
    } finally { setDownloadBusy(false); }
  };
  const updateNodeData = useCallback((nodeId: string, patch: Partial<WorkflowData>) => {
    const node = nodes.find((item) => item.id === nodeId);
    if (node && generationSettingKeys.some((key) => key in patch)) rememberParameters({ ...node.data, ...patch });
    setNodes((current) => {
      const node = current.find(item => item.id === nodeId);
      if (!node || Object.entries(patch).every(([key, value]) => Object.is(node.data[key], value))) return current;
      return current.map(item => item === node ? { ...node, data: { ...node.data, ...patch } } : item);
    });
  }, [nodes, rememberParameters, setNodes]);

  const toggleReferenceAsset = useCallback((asset: Asset) => {
    if (asset.projectId !== projectId) return;
    if (replacementTarget) {
      const target = nodes.find((node) => node.id === replacementTarget);
      if (!target) { setReplacementTarget(null); return; }
      try {
        const replaced = replaceNodeMedia(target, asset, projectId);
        setNodes((current) => current.map((node) => node.id === target.id ? replaced : node));
        setReplacementTarget(null);
        setAssetPickerOpen(false);
      } catch (error) { window.alert(error instanceof Error ? error.message : '替换失败'); }
      return;
    }
    if (!referenceTarget) { addAssetToCanvas(asset); return; }
    const existing = nodes.find((node) => node.data.kind === 'assets' && node.data.assets?.some((item) => item.id === asset.id));
    const id = existing?.id || `assets-${crypto.randomUUID()}`;
    const target = nodes.find((node) => node.id === referenceTarget);
    if (!existing) setNodes((current) => [...current, { id, type: 'workflow', position: { x: (target?.position.x || 500) - 390, y: (target?.position.y || 150) + current.length * 8 }, data: { kind: 'assets', projectId, title: asset.name, subtitle: assetTypeLabel(asset.type), assets: [asset] } }]);
    setEdges((current) => current.some((edge) => edge.source === id && edge.target === referenceTarget)
      ? current.filter((edge) => !(edge.source === id && edge.target === referenceTarget))
      : [...current, { id: `${id}-${referenceTarget}`, source: id, target: referenceTarget, type: 'default', style: edgeStyle }]);
  }, [addAssetToCanvas, nodes, projectId, referenceTarget, replacementTarget, setAssetPickerOpen, setEdges, setNodes]);

  const handleUploads = useCallback(async (input: FileList | File[] | undefined, position?: { x: number; y: number }) => {
    const files = Array.from(input ?? []);
    if (!files.length) return;
    if (bridgeState !== 'connected') return window.alert('请先启用本地连接插件。');
    if (uploadLockRef.current) {
      setUploadProgress((current) => current ?? { status: 'done', done: 0, total: files.length, failed: ['已有一批素材正在上传，请稍候'], projectName: project.name });
      return;
    }

    const targetProjectId = project.id;
    const targetProjectName = project.name;
    const failures: string[] = [];
    uploadLockRef.current = true;
    setUploadProgress({ status: 'running', done: 0, total: files.length, current: files[0]?.name, failed: [], projectName: targetProjectName });

    try {
      for (const [index, file] of files.entries()) {
        setUploadProgress({ status: 'running', done: index, total: files.length, current: file.name, failed: [...failures], projectName: targetProjectName });
        if (!isSupportedMediaFile(file)) {
          failures.push(`${file.name}：只支持图片、视频或音频`);
        } else if (file.size > 20 * 1024 * 1024) {
          failures.push(`${file.name}：超过 20 MB`);
        } else {
          try {
            const uploaded = await uploadMakerAsset<Asset>(targetProjectId, file);
            void queueLocalArchive(targetProjectId, uploaded.id).catch(() => { setDownloadNotice('上传成功，但本机归档暂未入队；可稍后将素材加入画布重试'); });
            if (activeProjectRef.current === targetProjectId) {
              setAssets((current) => [uploaded, ...current.filter((asset) => asset.id !== uploaded.id)]);
              if (position) {
                addAssetToCanvas(uploaded, {
                  x: position.x + (index % 3) * 340,
                  y: position.y + Math.floor(index / 3) * 290,
                });
              }
            }
          } catch (error) {
            failures.push(`${file.name}：${error instanceof Error ? error.message : '上传失败'}`);
          }
        }
        setUploadProgress({ status: 'running', done: index + 1, total: files.length, current: files[index + 1]?.name, failed: [...failures], projectName: targetProjectName });
      }

      if (activeProjectRef.current === targetProjectId) {
        if (!position) setAssetPickerOpen(true);
        await loadAssets(targetProjectId);
      }
    } finally {
      uploadLockRef.current = false;
      setUploadProgress({ status: 'done', done: files.length, total: files.length, failed: failures, projectName: targetProjectName });
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  // oxlint-disable-next-line react/react-compiler -- Uploads need the latest canvas placement and paginated library loaders.
  }, [addAssetToCanvas, bridgeState, loadAssets, project, setAssetPickerOpen]);

  useEffect(() => {
    const panel = assetPanelRef.current;
    if (!panel) return;
    const handleDragEnter = (event: DragEvent) => {
      if (!event.dataTransfer || !hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      assetDragDepthRef.current += 1;
      setAssetDragActive(true);
    };
    const handleDragOver = (event: DragEvent) => {
      if (!event.dataTransfer || !hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    };
    const handleDragLeave = (event: DragEvent) => {
      if (!event.dataTransfer || !hasDraggedFiles(event.dataTransfer)) return;
      assetDragDepthRef.current = Math.max(0, assetDragDepthRef.current - 1);
      if (!assetDragDepthRef.current) setAssetDragActive(false);
    };
    const handleDrop = (event: DragEvent) => {
      if (!event.dataTransfer || !hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      assetDragDepthRef.current = 0;
      setAssetDragActive(false);
      void handleUploads(event.dataTransfer.files);
    };
    panel.addEventListener('dragenter', handleDragEnter);
    panel.addEventListener('dragover', handleDragOver);
    panel.addEventListener('dragleave', handleDragLeave);
    panel.addEventListener('drop', handleDrop);
    return () => {
      panel.removeEventListener('dragenter', handleDragEnter);
      panel.removeEventListener('dragover', handleDragOver);
      panel.removeEventListener('dragleave', handleDragLeave);
      panel.removeEventListener('drop', handleDrop);
      assetDragDepthRef.current = 0;
      setAssetDragActive(false);
    };
  }, [assetPickerOpen, handleUploads]);

  async function openHistory() {
    setHistoryOpen(true);
    if (bridgeState !== 'connected') return;
    setHistoryLoading(true);
    try {
      const [imageJobs, videoJobs] = await Promise.all([
        callMakerApi<GenerationJob[]>(`/projects/${projectId}/generation-jobs?type=image`),
        callMakerApi<GenerationJob[]>(`/projects/${projectId}/generation-jobs?type=video`),
      ]);
      if (activeProjectRef.current === projectId) {
        setHistoryJobs([...imageJobs, ...videoJobs].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
      }
    } finally {
      setHistoryLoading(false);
    }
  }

  const addHistoryResultToCanvas = useCallback((job: GenerationJob) => {
    if (job.projectId !== projectId || job.status !== 'succeeded' || !job.outputAssetId) return;
    const kind = job.type === 'video_super_resolution' ? 'videoUpscale' : job.type === 'image' ? 'imageGen' : 'videoGen';
    const patch: Partial<WorkflowData> = {
      status: 'succeeded',
      subtitle: job.outputAsset?.name || `历史${job.type === 'image' ? '图片' : '视频'}`,
      outputAssetId: job.outputAssetId,
      outputUrl: job.outputAsset?.url,
      jobId: job.id,
      cost: job.parameters?.billing?.costYuan,
      projectId,
      prompt: job.prompt,
      model: job.model,
    };
      const id = `${kind}-${Date.now()}`;
      setNodes((current) => [...current.map((item) => ({ ...item, selected: false })), {
        id,
        type: 'workflow',
        position: { x: 350, y: 140 + current.length * 12 },
        data: { kind, title: kind === 'imageGen' ? '历史图片' : '历史视频', ...patch } as WorkflowData,
        selected: true,
      }]);
      setSelectedNodeId(id);
    setHistoryOpen(false);
  }, [projectId, setNodes]);

  const refreshProjectCost = useCallback(async (targetProjectId: string) => {
    const consumption = await callMakerApi<ProjectConsumption>(`/projects/${targetProjectId}/consumption?timeMode=day&date=${todayKey()}`);
    setProjectList((current) => current.map((item) => item.id === targetProjectId ? {
      ...item,
      cost: consumption.totals.totalCostYuan,
      tasks: consumption.totals.billedJobCount,
    } : item));
  }, []);

  // Derive subscriptions from persisted jobs, so reload/reconnect/project return
  // resumes monitoring. Terminal server states stop it; elapsed time never does.
  const jobWatchKey = JSON.stringify(nodes.filter((node) => needsJobSync(node.data)).map((node) => ({ id: node.id, jobId: node.data.jobId!, type: node.data.kind === 'videoUpscale' ? 'video_super_resolution' : node.data.kind.startsWith('video') ? 'video' : 'image' })).sort((a, b) => a.id.localeCompare(b.id)));
  useEffect(() => {
    if (bridgeState !== 'connected' || jobWatchKey === '[]') return;
    const watched = JSON.parse(jobWatchKey) as Array<{ id: string; jobId: string; type: 'image' | 'video' | 'video_super_resolution' }>;
    let cancelled = false;
    let busy = false;
    let timer: number | undefined;
    const refresh = async () => {
      if (cancelled || busy) return;
      busy = true;
      window.clearTimeout(timer);
      await Promise.all((['image', 'video', 'video_super_resolution'] as const).map(async (type) => {
        const targets = watched.filter((item) => item.type === type);
        if (!targets.length) return;
        const patches = new Map<string, Partial<WorkflowData>>();
        let terminal = false;
        try {
          const jobs = await readWatchedJobs((path) => callMakerApi(path), projectId, type, targets.map((item) => item.jobId));
          for (const target of targets) {
            const job = jobs.get(target.jobId);
            patches.set(target.id, job ? jobPatch(job) : { status: 'waiting', subtitle: '正在核对后台任务', error: '暂未在任务列表找到此任务，会继续同步，请勿重复提交。', progress: undefined });
            if (job && ['succeeded', 'failed', 'cancelled'].includes(job.status)) terminal = true;
          }
        } catch (error) {
          for (const target of targets) patches.set(target.id, { status: 'waiting', subtitle: '状态同步中断，自动重试', progress: undefined, error: error instanceof Error ? error.message : '状态读取失败' });
        }
        if (cancelled || activeProjectRef.current !== projectId) return;
        setNodes((current) => current.map((node) => {
          const target = targets.find((item) => item.id === node.id && item.jobId === node.data.jobId);
          const patch = target && patches.get(node.id);
          return patch && !Object.entries(patch).every(([key, value]) => Object.is(node.data[key], value)) ? { ...node, data: { ...node.data, ...patch } } : node;
        }));
        if (terminal) void refreshProjectCost(projectId).catch(() => undefined);
      }));
      busy = false;
      if (!cancelled) timer = window.setTimeout(() => void refresh(), 4000);
    };
    const focus = () => { void refresh(); };
    const visible = () => { if (document.visibilityState === 'visible') focus(); };
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', visible);
    void refresh();
    return () => { cancelled = true; window.clearTimeout(timer); window.removeEventListener('focus', focus); document.removeEventListener('visibilitychange', visible); };
  }, [bridgeState, jobWatchKey, projectId, refreshProjectCost, setNodes]);

  const runNode = useCallback(async (nodeId: string, expectedInput?: string) => {
    const lock = `${projectId}/${canvasId}/${nodeId}`;
    if (nodeSubmitLocks.current.has(lock)) return;
    nodeSubmitLocks.current.add(lock);
    try {
    if (activeProjectRef.current !== projectId || activeCanvasRef.current !== canvasId) return;
    const nodes = agentCanvasRef.current.nodes as WorkflowNode[];
    const edges = agentCanvasRef.current.edges as Edge[];
    if (bridgeState !== 'connected') {
      window.alert('当前是界面预览。安装并启用本地连接插件后，才会使用已登录的 MF-Maker 提交任务。');
      return;
    }
    const node = nodes.find((item) => item.id === nodeId);
    if (!node || !['imageGen', 'videoGen', 'videoUpscale'].includes(node.data.kind)) return;
    if (node.data.status === 'running' || node.data.agentPending || needsJobSync(node.data)) return;
    const targetProjectId = projectId;
    if (node.data.kind === 'videoUpscale') {
      let submitted = false;
      try {
        const available = await loadGenerationModels();
        if (activeProjectRef.current !== projectId || activeCanvasRef.current !== canvasId) return;
        const current = agentCanvasRef.current;
        const request = buildUpscaleRequest(current, nodeId);
        if (expectedInput && batchInputSignature(current, nodeId) !== expectedInput) throw new Error('视频超分输入已改变，请重新确认批量任务');
        if (!available?.videoSuperResolution.some((model) => model.id === request.model)) throw new Error('所选视频超分模型当前不可用，请重新同步模型');
        const source = await callMakerApi<Asset>(`/projects/${projectId}/assets/${request.sourceAssetId}`);
        if (source.id !== request.sourceAssetId || source.projectId !== projectId || source.type !== 'video') throw new Error('源视频不属于当前项目或类型不正确');
        if (activeProjectRef.current !== projectId || activeCanvasRef.current !== canvasId) return;
        if (JSON.stringify(buildUpscaleRequest(agentCanvasRef.current, nodeId)) !== JSON.stringify(request)) throw new Error('源视频或超分参数已改变，请重新提交');
        submitted = true;
        updateNodeData(nodeId, { status: 'running', agentRequestId: undefined, agentPending: false, subtitle: '正在提交视频超分…', error: undefined, jobId: undefined, progress: undefined });
        const job = await callMakerApi<GenerationJob>(`/projects/${projectId}/generation-jobs`, { method: 'POST', body: JSON.stringify(request) });
        if (job.projectId !== projectId || job.type !== 'video_super_resolution') throw new Error('后台返回任务归属异常，请到公司资源页核对，勿重复提交');
        if (activeProjectRef.current === projectId && activeCanvasRef.current === canvasId) updateNodeData(nodeId, jobPatch(job));
      } catch (error) {
        if (activeProjectRef.current === projectId && activeCanvasRef.current === canvasId) updateNodeData(nodeId, { status: 'failed', subtitle: submitted ? '超分提交未完成，请核对后台任务' : '视频超分待修正', error: error instanceof Error ? error.message : '视频超分提交失败' });
      }
      return;
    }
    const input = getNodeInputs(nodeId, nodes, edges, targetProjectId);
    const inputTexts = input.texts.map((text) => ({ ...text, text: liveTextDrafts.get(text.id) ?? text.text }));
    const referenceAssets = input.assets;
    if (edges.some((edge) => edge.target === nodeId && nodes.find((source) => source.id === edge.source)?.data.mediaDeleted)) return window.alert('参考素材已被删除，请先替换素材或移除对应连线，再生成。');
    const referenceImages = referenceAssets.filter((asset) => asset.type === 'image');
    const mode = node.data.videoMode || 'first_frame';
    const submittedReferences = node.data.kind === 'imageGen' ? referenceImages : mode === 'multimodal' ? referenceAssets : mode === 'text_to_video' ? [] : referenceImages.slice(0, mode === 'first_last_frame' ? 2 : 1);
    let submittedPrompt: string;
    try { submittedPrompt = compilePrompt(liveTextDrafts.get(nodeId) ?? node.data.prompt ?? '', submittedReferences, inputTexts); }
    catch (error) { window.alert(error instanceof Error ? error.message : '参考图无效'); return; }
    if (!submittedPrompt.trim()) return window.alert('请在当前节点填写描述，或连接一个文本节点。');

    const modelType = node.data.kind === 'imageGen' ? 'image' : 'video';
    const latestModels = await loadGenerationModels();
    if (activeProjectRef.current !== targetProjectId) return;
    if (expectedInput) {
      try {
        const current = { ...agentCanvasRef.current, nodes: agentCanvasRef.current.nodes.map((item) => ({ ...item, data: { ...item.data, prompt: liveTextDrafts.get(item.id) ?? item.data.prompt } })) };
        if (batchInputSignature(current, nodeId) !== expectedInput) throw new Error('提示词、参考或数量已改变');
      } catch { setDownloadNotice(`“${node.data.title}”的输入已改变，本次跳过；请重新确认后生成。`); return; }
    }
    const availableModels = latestModels?.[modelType] ?? [];
    const activeModel = availableModels.find((model) => model.id === node.data.model) ?? availableModels[0];
    if (!activeModel) {
      window.alert(`平台当前没有返回可用的${modelType === 'image' ? '图片' : '视频'}模型，请确认该项目已开放模型后重试。`);
      return;
    }
    const resolution = modelType === 'image'
      ? chooseOption(activeModel.sizeOptions, node.data.resolution, activeModel.defaultSizeOption || '2K')
      : chooseOption(activeModel.resolutionOptions, node.data.resolution, '720p');
    const ratio = chooseOption(activeModel.ratioOptions, node.data.ratio, modelType === 'video' ? 'adaptive' : '1:1');
    const duration = modelDuration(activeModel, node.data.duration).value;
    updateNodeData(nodeId, {
      model: activeModel.id,
      resolution,
      ratio,
      ...(modelType === 'video' ? { duration } : {}),
    });

    if (node.data.kind === 'imageGen') {
      const batchCount = imageTaskCount(node.data.batchCount);
      const resultIds = [nodeId];
      const submittedIds = new Set<string>();
      try {
        updateNodeData(nodeId, { status: 'running', agentRequestId: undefined, agentPending: false, subtitle: '正在提交…', error: undefined, jobId: undefined, progress: undefined });
        const addedResults: WorkflowNode[] = [];
        while (resultIds.length < batchCount) {
          const index = resultIds.length;
          const id = `${nodeId}-result-${Date.now()}-${index}`;
          resultIds.push(id);
          addedResults.push({ id, type: 'workflow', position: { x: node.position.x + index * 350, y: node.position.y }, data: { ...node.data, projectId: targetProjectId, kind: 'imageGen', title: `${node.data.title} · ${index + 1}`, batchCount: 1, agentRequestId: undefined, agentPending: false, outputAssetId: undefined, outputUrl: undefined, jobId: undefined, cost: undefined, subtitle: '等待提交', status: 'waiting' } });
        }
        if (addedResults.length) {
          setNodes((current) => [...current, ...addedResults]);
          setEdges((current) => [...current, ...addedResults.flatMap((item) => edges.filter((edge) => edge.target === nodeId).map((edge) => ({ ...edge, id: `${edge.source}-${item.id}`, target: item.id })))]);
        }
        for (let index = 0; index < batchCount; index += 1) {
          if (activeProjectRef.current !== targetProjectId) break;
          const job = await callMakerApi<GenerationJob>(`/projects/${targetProjectId}/generation-jobs`, {
            method: 'POST',
            body: JSON.stringify({
              type: 'image',
              prompt: submittedPrompt,
              model: activeModel.id,
              parameters: {
                resolution,
                ratio,
                quality: node.data.quality || 'high',
                referenceImageAssetIds: referenceImages.map((asset) => asset.id),
              },
            }),
          });
          if (activeProjectRef.current !== targetProjectId) break;
          submittedIds.add(resultIds[index]);
          updateNodeData(resultIds[index], jobPatch(job));
        }
      } catch (error) {
        if (activeProjectRef.current === targetProjectId) for (const id of resultIds) {
          if (!submittedIds.has(id)) updateNodeData(id, { status: 'failed', jobId: undefined, subtitle: '提交失败', error: error instanceof Error ? error.message : '提交失败' });
        }
      }
      return;
    }

    const referenceVideos = referenceAssets.filter((asset) => asset.type === 'video');
    const referenceAudio = referenceAssets.filter((asset) => asset.type === 'audio');
    const primaryAssetId = referenceImages[0]?.id;
    const videoMode = node.data.videoMode || 'first_frame';
    if ((videoMode === 'first_frame' || videoMode === 'first_last_frame') && !primaryAssetId) return window.alert('请先完成一张图片，或在参考素材节点选择图片。');
    if (videoMode === 'multimodal' && !primaryAssetId && !referenceVideos.length && !referenceAudio.length) return window.alert('全能参考模式请至少连接一项图片、视频或音频素材。');
    const lastFrameAssetId = referenceImages[1]?.id;
    if (videoMode === 'first_last_frame' && !lastFrameAssetId) return window.alert('首尾帧模式至少需要两张图片：第一张作为首帧，第二张作为尾帧。');
    try {
      updateNodeData(nodeId, { status: 'running', agentRequestId: undefined, agentPending: false, subtitle: '正在提交…', error: undefined, jobId: undefined, progress: undefined });
      const job = await callMakerApi<GenerationJob>(`/projects/${targetProjectId}/generation-jobs`, {
        method: 'POST',
        body: JSON.stringify({
          type: 'video',
          prompt: submittedPrompt,
          model: activeModel.id,
          parameters: {
            videoMode,
            resolution,
            ratio,
            duration,
            generateAudio: node.data.generateAudio !== false,
            ...(videoMode === 'first_frame' || videoMode === 'first_last_frame' ? { firstFrameAssetId: primaryAssetId } : {}),
            ...(videoMode === 'first_last_frame' ? { lastFrameAssetId } : {}),
            referenceImageAssetIds: videoMode === 'multimodal'
              ? referenceImages.map((asset) => asset.id)
              : [],
            referenceVideoAssetIds: videoMode === 'multimodal' ? referenceVideos.map((asset) => asset.id) : [],
            referenceAudioAssetIds: videoMode === 'multimodal' ? referenceAudio.map((asset) => asset.id) : [],
          },
        }),
      });
      if (activeProjectRef.current !== targetProjectId) return;
      updateNodeData(nodeId, jobPatch(job));
    } catch (error) {
      if (activeProjectRef.current === targetProjectId) updateNodeData(nodeId, { status: 'failed', subtitle: '提交失败', error: error instanceof Error ? error.message : '提交失败' });
    }
    } finally { nodeSubmitLocks.current.delete(lock); }
  // oxlint-disable-next-line react/react-compiler -- Async submission reads these callbacks inside try/finally; keep their current closures.
  }, [bridgeState, canvasId, loadGenerationModels, projectId, setEdges, setNodes, updateNodeData]);

  const liveBatchCanvas = () => ({ ...agentCanvasRef.current, nodes: agentCanvasRef.current.nodes.map((node) => ({ ...node, data: { ...node.data, prompt: liveTextDrafts.get(node.id) ?? node.data.prompt } })) });
  const openBatchGeneration = () => {
    if (batchBusyRef.current) return;
    const selected = selectionWithChildren(nodes, selectedNodes);
    if (selected.length === 1 && selected[0].data.kind !== 'group') { void runNode(selected[0].id); return; }
    const snapshot = liveBatchCanvas();
    const plan = planBatchGeneration(snapshot, selected.map((node) => node.id));
    setBatchPreview({ ...plan, projectId, canvasId, signature: serializeCanvas(snapshot) });
  };
  const confirmBatchGeneration = async () => {
    const preview = batchPreview;
    if (!preview || batchBusyRef.current) return;
    if (activeProjectRef.current !== preview.projectId || activeCanvasRef.current !== preview.canvasId || serializeCanvas(liveBatchCanvas()) !== preview.signature) {
      setBatchPreview(null); setDownloadNotice('画布或节点内容已改变，请重新点击批量生成确认任务数量。'); return;
    }
    batchBusyRef.current = true; setBatchBusy(true); setBatchPreview(null);
    try {
      for (const [index, id] of preview.ids.entries()) {
        if (activeProjectRef.current !== preview.projectId || activeCanvasRef.current !== preview.canvasId) { setDownloadNotice('已切换项目或画布，剩余任务停止提交。'); return; }
        setDownloadNotice(`正在提交第 ${index + 1} / ${preview.ids.length} 个节点，任务状态显示在各节点中`);
        await runNode(id, preview.signatures[id]);
      }
      setDownloadNotice('批量提交处理完毕，请查看各节点的生成状态或错误提示。');
    } finally { batchBusyRef.current = false; setBatchBusy(false); }
  };

  useEffect(() => {
    const handleRun = (event: Event) => void runNode((event as CustomEvent<{ nodeId: string }>).detail.nodeId);
    const handlePrompt = (event: Event) => {
      const detail = (event as CustomEvent<{ nodeId: string; prompt: string }>).detail;
      updateNodeData(detail.nodeId, { prompt: detail.prompt });
    };
    const handleField = (event: Event) => {
      const detail = (event as CustomEvent<{ nodeId: string; field: keyof WorkflowData; value: WorkflowData[keyof WorkflowData] }>).detail;
      updateNodeData(detail.nodeId, { [detail.field]: detail.value });
    };
    const handlePatch = (event: Event) => {
      const detail = (event as CustomEvent<{ nodeId: string; patch: Partial<WorkflowData> }>).detail;
      updateNodeData(detail.nodeId, detail.patch);
    };
    const handleRefreshModels = () => void loadGenerationModels();
    const handleOpenAssets = (event: Event) => { setReplacementTarget(null); setReferenceTarget((event as CustomEvent<{ nodeId: string }>).detail?.nodeId || null); setAssetPickerOpen(true); };
      const handleReplace = (event: Event) => {
      const { nodeId } = (event as CustomEvent<{ nodeId: string }>).detail;
      const target = nodes.find((node) => node.id === nodeId);
      if (!target || target.data.status === 'running' || needsJobSync(target.data)) return;
      setReplacementTarget(nodeId); setReferenceTarget(null); setAssetSearch(''); setAssetType('all'); setAssetTag(''); setAssetUntagged(false); setAssetPickerOpen(true);
    };
    const handlePickReference = (event: Event) => { setReferenceTarget((event as CustomEvent<{ nodeId: string }>).detail.nodeId); setPickingReference(true); };
    const handleRemoveReference = (event: Event) => {
      const { nodeId, sourceId, assetId } = (event as CustomEvent<{ nodeId: string; sourceId?: string; assetId?: string }>).detail;
      setEdges((current) => removeInputReference(nodeId, nodes, current, { sourceId, assetId }));
    };
    window.addEventListener('mf-canvas-run', handleRun);
    window.addEventListener('mf-canvas-prompt', handlePrompt);
    window.addEventListener('mf-canvas-field', handleField);
    window.addEventListener('mf-canvas-patch', handlePatch);
    window.addEventListener('mf-canvas-refresh-models', handleRefreshModels);
    window.addEventListener('mf-canvas-open-assets', handleOpenAssets);
    window.addEventListener('mf-canvas-replace-media', handleReplace);
    window.addEventListener('mf-canvas-pick-reference', handlePickReference);
    window.addEventListener('mf-canvas-remove-reference', handleRemoveReference);
    return () => {
      window.removeEventListener('mf-canvas-run', handleRun);
      window.removeEventListener('mf-canvas-prompt', handlePrompt);
      window.removeEventListener('mf-canvas-field', handleField);
      window.removeEventListener('mf-canvas-patch', handlePatch);
      window.removeEventListener('mf-canvas-refresh-models', handleRefreshModels);
      window.removeEventListener('mf-canvas-open-assets', handleOpenAssets);
      window.removeEventListener('mf-canvas-replace-media', handleReplace);
      window.removeEventListener('mf-canvas-pick-reference', handlePickReference);
      window.removeEventListener('mf-canvas-remove-reference', handleRemoveReference);
    };
  }, [loadGenerationModels, nodes, runNode, setAssetPickerOpen, setEdges, updateNodeData]);

  const exportCanvas = useCallback(() => {
    const payload = JSON.stringify({ version: 2, projectId, projectName: project.name, exportedAt: new Date().toISOString(), nodes, edges }, null, 2);
    const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${project.name}-画布.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }, [edges, nodes, project.name, projectId]);

  const importCanvas = useCallback(async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as { projectId?: string; nodes?: WorkflowNode[]; edges?: Edge[] };
      if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) throw new Error('这不是有效的画布文件。');
      if (parsed.projectId !== projectId) throw new Error('画布必须属于当前项目，不能导入其他项目或缺少归属的文件。');
      const migrated = migrateUnifiedCanvas(parsed.nodes, parsed.edges, projectId);
      setNodes(sanitizeCanvasNodes(migrated.nodes));
      setEdges(migrated.edges);
      setSelectedNodeId(null);
      void flowInstance?.fitView({ padding: 0.18, duration: 360 });
    } catch (error) {
      window.alert(error instanceof Error ? error.message : '导入失败');
    } finally {
      if (importInputRef.current) importInputRef.current.value = '';
    }
  }, [flowInstance, projectId, setEdges, setNodes]);

  const undoCanvas = useCallback(() => {
    const history = canvasHistoryRef.current;
    const previous = stepCanvasHistory(history, { projectId, nodes, edges }, 'undo');
    if (!previous) return;
    setNodes(previous.nodes as WorkflowNode[]);
    setEdges(previous.edges as Edge[]);
    setSelectedNodeId(null);
  }, [edges, nodes, projectId, setEdges, setNodes]);

  const redoCanvas = useCallback(() => {
    const history = canvasHistoryRef.current;
    const next = stepCanvasHistory(history, { projectId, nodes, edges }, 'redo');
    if (!next) return;
    setNodes(next.nodes as WorkflowNode[]);
    setEdges(next.edges as Edge[]);
    setSelectedNodeId(null);
  }, [edges, nodes, projectId, setEdges, setNodes]);

  const focusSearchResult = useCallback(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return;
    const match = nodes.find((node) => `${node.data.title} ${node.data.subtitle} ${node.data.prompt || ''}`.toLowerCase().includes(query));
    if (!match) return window.alert('当前画布里没有匹配节点。');
    setSelectedNodeId(match.id);
    setNodes((current) => current.map((node) => ({ ...node, selected: node.id === match.id })));
    void flowInstance?.fitView({ nodes: [match], padding: 1.2, duration: 320 });
  }, [flowInstance, nodes, searchQuery, setNodes]);

  const openNodeMenu = useCallback((clientX?: number, clientY?: number, sourceNodeId?: string) => {
    const x = clientX ?? 86;
    const y = clientY ?? 116;
    setNodeMenu({
      x: Math.max(8, Math.min(x, window.innerWidth - 310)),
      y: Math.max(60, Math.min(y, window.innerHeight - 560)),
      position: flowInstance?.screenToFlowPosition({ x, y }),
      sourceNodeId,
    });
  }, [flowInstance]);

  useEffect(() => {
    const canvasShell = canvasShellRef.current;
    if (!canvasShell) return;
    const handleContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      if ((event.target as HTMLElement).closest('[role="menu"]')) return;
      const nodeId = (event.target as HTMLElement).closest('.react-flow__node')?.getAttribute('data-id') ?? undefined;
      setNodeMenu({
        x: Math.max(8, Math.min(event.clientX, window.innerWidth - 310)),
        y: Math.max(60, Math.min(event.clientY, window.innerHeight - 560)),
        position: flowInstance?.screenToFlowPosition({ x: event.clientX, y: event.clientY }),
        contextNodeId: nodeId,
      });
    };
    const handlePointerMove = (event: MouseEvent) => {
      if ((event.target as HTMLElement).closest('[role="menu"]')) return;
      pointerPositionRef.current = flowInstance?.screenToFlowPosition({ x: event.clientX, y: event.clientY }) ?? null;
      pasteCountRef.current = 0;
    };
    const handleDragEnter = (event: DragEvent) => {
      if (!event.dataTransfer || !hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      canvasDragDepthRef.current += 1;
      setCanvasFileDragActive(true);
    };
    const handleDragOver = (event: DragEvent) => {
      if (event.dataTransfer && (event.dataTransfer.types.includes('application/x-mf-asset') || hasDraggedFiles(event.dataTransfer))) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      }
    };
    const handleDragLeave = (event: DragEvent) => {
      if (!event.dataTransfer || !hasDraggedFiles(event.dataTransfer)) return;
      canvasDragDepthRef.current = Math.max(0, canvasDragDepthRef.current - 1);
      if (!canvasDragDepthRef.current) setCanvasFileDragActive(false);
    };
    const handleDrop = (event: DragEvent) => {
      event.preventDefault();
      canvasDragDepthRef.current = 0;
      setCanvasFileDragActive(false);
      const position = flowInstance?.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const encodedAsset = event.dataTransfer?.getData('application/x-mf-asset');
      if (encodedAsset) {
        try { addAssetToCanvas(JSON.parse(encodedAsset) as Asset, position); } catch { /* Ignore malformed drag data. */ }
        return;
      }
      const files = event.dataTransfer?.files;
      if (files?.length) void handleUploads(files, position);
    };
    canvasShell.addEventListener('contextmenu', handleContextMenu);
    canvasShell.addEventListener('mousemove', handlePointerMove);
    canvasShell.addEventListener('dragenter', handleDragEnter);
    canvasShell.addEventListener('dragover', handleDragOver);
    canvasShell.addEventListener('dragleave', handleDragLeave);
    canvasShell.addEventListener('drop', handleDrop);
    return () => {
      canvasShell.removeEventListener('contextmenu', handleContextMenu);
      canvasShell.removeEventListener('mousemove', handlePointerMove);
      canvasShell.removeEventListener('dragenter', handleDragEnter);
      canvasShell.removeEventListener('dragover', handleDragOver);
      canvasShell.removeEventListener('dragleave', handleDragLeave);
      canvasShell.removeEventListener('drop', handleDrop);
      canvasDragDepthRef.current = 0;
      setCanvasFileDragActive(false);
    };
  }, [addAssetToCanvas, flowInstance, handleUploads]);

  useEffect(() => {
    const handleAddAfter = (event: Event) => {
      const detail = (event as CustomEvent<{ nodeId: string; x: number; y: number; kind?: NodeKind }>).detail;
      if (detail.kind) {
        addNode(detail.kind, flowInstance?.screenToFlowPosition({ x: detail.x, y: detail.y }), detail.nodeId);
      } else {
        openNodeMenu(detail.x, detail.y, detail.nodeId);
      }
    };
    const handleNodeAction = (event: Event) => {
      const detail = (event as CustomEvent<{ nodeId: string; action: 'rename' | 'duplicate' | 'delete' }>).detail;
      if (detail.action === 'rename') {
        const current = nodes.find((node) => node.id === detail.nodeId)?.data.title || '';
        const title = window.prompt('节点名称', current)?.trim();
        if (title) updateNodeData(detail.nodeId, { title });
      }
      if (detail.action === 'duplicate') duplicateNode(detail.nodeId);
      if (detail.action === 'delete') deleteNode(detail.nodeId);
    };
    const handleKeyboard = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.key === 'Escape') { setPickingReference(false); setNodeMenu(null); setAssetPickerOpen(false); return; }
      if (target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]') || event.isComposing) return;
      if (altDragRef.current) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c' && nodes.some((node) => node.selected || node.id === selectedNodeId)) {
        event.preventDefault();
        copyNodes();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v' && canvasClipboard) {
        event.preventDefault();
        pasteNodes();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redoCanvas(); else undoCanvas();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd' && selectedNodeId) {
        event.preventDefault();
        duplicateNode(selectedNodeId);
      }
    };
    window.addEventListener('mf-canvas-add-after', handleAddAfter);
    window.addEventListener('mf-canvas-node-action', handleNodeAction);
    window.addEventListener('keydown', handleKeyboard);
    return () => {
      window.removeEventListener('mf-canvas-add-after', handleAddAfter);
      window.removeEventListener('mf-canvas-node-action', handleNodeAction);
      window.removeEventListener('keydown', handleKeyboard);
    };
  }, [addNode, canvasClipboard, copyNodes, deleteNode, duplicateNode, flowInstance, nodes, openNodeMenu, pasteNodes, redoCanvas, selectedNodeId, setAssetPickerOpen, undoCanvas, updateNodeData]);

  return (
    <MediaConnectionContext.Provider value={bridgeState === 'connected'}>
    <main className="h-screen overflow-hidden bg-[#090d12] text-foreground">
      <header className="flex h-13 items-center gap-3 border-b border-white/8 bg-[#111214] px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-white text-black">
            <Workflow className="size-4.5" />
          </div>
          <div className="hidden sm:block">
            <p className="text-xs font-semibold tracking-tight">影流画布</p>
            <p className="text-[9px] text-muted-foreground">MF-Maker Studio</p>
          </div>
        </div>

        <div className="mx-1 h-7 w-px bg-white/8 sm:mx-3" />

        <label className="relative min-w-0 max-w-[290px] flex-1 sm:flex-none">
          <select
            aria-label="选择项目"
            className="h-9 w-full appearance-none rounded-lg border border-white/10 bg-white/[0.04] py-1.5 pl-3 pr-8 text-xs font-medium outline-none focus:border-primary/50 sm:w-[260px]"
            value={projectId}
            onChange={(event) => switchCanvas(event.target.value)}
          >
            {!projectList.some((item) => item.id === projectId) && <option value={projectId} disabled>请选择有权限的项目（原画布已保留）</option>}
            {projectList.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.role}</option>)}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        </label>

        <label className="relative min-w-0 max-w-[200px] flex-1 sm:flex-none">
          <select aria-label="选择画布" className="h-9 w-full appearance-none rounded-lg border border-white/10 bg-white/[0.04] py-1.5 pl-3 pr-8 text-xs font-medium outline-none focus:border-primary/50 sm:w-[160px]" value={canvasId} onChange={(event) => switchCanvas(projectId, event.target.value)}>
            {!canvasList.some((item) => item.id === canvasId) && <option value={canvasId}>{canvasTitle}</option>}
            {canvasList.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        </label>
        <Button onClick={createCanvas} size="sm" variant="outline" title="在当前项目新建空画布，旧画布保留"><Plus /> 新建画布</Button>

        <Badge className="hidden border-primary/20 bg-primary/8 text-primary md:inline-flex" variant="outline">
          <CircleDollarSign /> {bridgeState === 'connected' ? `今日 ${formatMoney(project.cost)}` : '费用待连接'}
        </Badge>
        <Badge className="hidden border-white/10 text-muted-foreground lg:inline-flex" variant="outline">{project.tasks} 个计费任务</Badge>

        <div className="ml-auto flex items-center gap-2">
          <LocalAgentBridge key={`${projectId}/${canvasId}`} connected={bridgeState === 'connected' && canvasReady} projectId={projectId} onCanvasCommand={handleAgentCanvas} />
          {canvasReady && <LocalStoragePanel key={`${projectId}/${canvasId}`} projectId={projectId} canvasId={canvasId} title={canvasTitle} canvas={{ version: 3, projectId, nodes, edges }} onRestore={restoreStoredCanvas} />}
          <div className="relative hidden md:block">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') focusSearchResult(); }} className="h-8 w-44 rounded-lg border border-white/8 bg-white/[0.035] pl-8 pr-2 text-xs outline-none placeholder:text-muted-foreground focus:border-primary/40" placeholder="搜索节点 / 素材" />
          </div>
          <Button className="hidden md:inline-flex" onClick={undoCanvas} size="icon-sm" title="撤销 Ctrl+Z" variant="ghost"><Undo2 /></Button>
          <Button className="hidden md:inline-flex" onClick={redoCanvas} size="icon-sm" title="重做 Ctrl+Shift+Z" variant="ghost"><Redo2 /></Button>
          <Button onClick={() => openNodeMenu()} size="sm" variant="outline"><Plus /> 新建节点</Button>
          <Button className="hidden lg:inline-flex" onClick={() => importInputRef.current?.click()} size="sm" variant="ghost"><Download /> 导入</Button>
          <Button className="hidden lg:inline-flex" onClick={exportCanvas} size="sm" variant="ghost"><Upload /> 导出</Button>
          <Button className="bg-white text-black hover:bg-white/90" disabled={batchBusy || bridgeState !== 'connected' || !selectionWithChildren(nodes, selectedNodes).some((node) => ['imageGen', 'videoGen', 'videoUpscale'].includes(node.data.kind))} onClick={openBatchGeneration} size="sm"><Sparkles />{batchBusy ? '提交中…' : sharedSelection || selectedNodes.some((node) => node.data.kind === 'group') ? '批量生成' : '生成'}</Button>
        </div>
      </header>

      <div className="flex h-[calc(100vh-52px)] min-h-0">
        <CanvasToolbar
          onAdd={addNode}
          onOpenNodeMenu={() => openNodeMenu()}
          onOpenAssets={() => { setReplacementTarget(null); setReferenceTarget(null); setAssetPickerOpen(true); }}
          onOpenHistory={() => void openHistory()}
          onUpload={() => fileInputRef.current?.click()}
          uploading={uploading}
        />

        <section
          ref={canvasShellRef}
          className="relative min-w-0 flex-1"
          aria-label="无限创作画布"
        >
          <ReactFlow<WorkflowNode, Edge>
            nodes={displayNodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={nodeChangeQueue.push}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onInit={(instance) => { setFlowInstance(instance); setFlowZoom(instance.getZoom()); }}
            onMoveEnd={(_, viewport) => setFlowZoom(viewport.zoom)}
            connectionRadius={connectionUi.connectionRadius}
            onNodeDragStart={startAltDrag}
            onNodeDragStop={finishAltDrag}
            panOnDrag={panHeld ? [0, 1] : [1]}
            panActivationKeyCode={null}
            selectionKeyCode={panHeld ? null : 'Shift'}
            nodesDraggable={!panHeld}
            elementsSelectable={!panHeld}
            selectionOnDrag={!panHeld}
            onSelectionStart={() => { setSelectionDragging(true); setNodeMenu(null); }}
            onSelectionEnd={() => setSelectionDragging(false)}
            onPaneClick={() => { setNodeMenu(null); if (!pickingReference) setSelectedNodeId(null); }}
            onNodeClick={(_, node) => {
              if (!pickingReference || !referenceTarget || node.id === referenceTarget) return;
              if (node.data.kind !== 'prompt' && !node.data.outputAssetId && !node.data.assets?.length) return;
              setEdges((current) => addEdge({ id: `${node.id}-${referenceTarget}`, source: node.id, target: referenceTarget, type: 'default', style: edgeStyle }, current));
              setNodes((current) => current.map((item) => ({ ...item, selected: item.id === referenceTarget })));
              setSelectedNodeId(referenceTarget);
              setPickingReference(false);
            }}
            onSelectionChange={({ nodes: selection }) => { if (!pickingReference) setSelectedNodeId(selection[0]?.id ?? null); }}
            fitView
            fitViewOptions={{ padding: 0.18 }}
            minZoom={0.18}
            maxZoom={2.4}
            snapToGrid
            snapGrid={[16, 16]}
            zoomOnDoubleClick={false}
            deleteKeyCode={['Backspace', 'Delete']}
            multiSelectionKeyCode="Shift"
            colorMode="dark"
            className={`flow-canvas ${panHeld ? 'is-panning' : ''}`}
            style={connectionStyle}
          >
            <ConnectionHandleSync zoom={flowZoom} nodeIds={handleNodeIds} />
            <Background color="#363636" gap={18} size={0.8} variant={BackgroundVariant.Dots} />
            <Controls orientation="horizontal" showInteractive={false} className="flow-controls" />
            <NodeToolbar nodeId={selectedNodes.map((node) => node.id)} isVisible={sharedSelection && !selectionDragging} position={Position.Top} offset={38} align="center">
              <div className="canvas-selection-toolbar nodrag nopan" role="toolbar" aria-label="选中节点操作">
                <span className="canvas-selection-summary"><i className="canvas-selection-swatch" aria-hidden="true" /><Layers3 aria-hidden="true" />{selectionWithChildren(nodes, selectedNodes).filter((node) => node.data.kind !== 'group').length} 个节点</span>
                <button type="button" onClick={() => insertCopies(snapshotSelection())}><Copy />创建副本</button>
                {selectedNodes.filter((node) => !node.parentId || !selectedNodes.some((parent) => parent.id === node.parentId)).length > 1 && <button type="button" onClick={makeGroup}><Layers3 />打组</button>}
                {selectedNodes.some((node) => node.data.kind === 'group') && <button type="button" onClick={ungroup}><Layers3 />解组</button>}
                {selectedNodes.length === 1 && selectedNodes[0].data.kind === 'group' && <button type="button" onClick={() => dispatchNodeAction(selectedNodes[0].id, 'rename')}><Type />改名</button>}
                <button type="button" className="canvas-selection-download" title="选中素材合成一个 ZIP，按浏览器下载设置保存" disabled={downloadBusy} onClick={() => void batchDownload()}><Download />{downloadBusy ? '正在打包…' : '下载 ZIP'}</button>
              </div>
            </NodeToolbar>
          </ReactFlow>
          <div className="canvas-gesture-hint">左键拖动框选 · 拖动节点移动 · 中键拖动 / 空格＋左键移动画布</div>
          {downloadNotice && <output className="canvas-download-notice"><span>{downloadNotice}</span><button type="button" onClick={() => setDownloadNotice('')} aria-label="关闭下载提示">×</button></output>}
          {pickingReference && <div className="canvas-pick-banner">点击一个图片、视频、音频或文本节点，将其连接为参考 <button type="button" onClick={() => setPickingReference(false)}>取消 Esc</button></div>}
          {!nodes.length && <div className="canvas-welcome"><span>从一个想法开始</span><p>右键画布添加节点，或将素材拖入这里</p><div><button type="button" onClick={() => addNode('imageGen')}><ImageIcon />图片</button><button type="button" onClick={() => addNode('videoGen')}><Video />视频</button><button type="button" onClick={() => addNode('prompt')}><Type />文本</button><button type="button" onClick={() => fileInputRef.current?.click()}><Upload />上传</button></div></div>}
          {canvasFileDragActive && <div className="pointer-events-none absolute inset-4 z-30 grid place-items-center rounded-2xl border-2 border-dashed border-blue-300/80 bg-[#101822]/90 text-center shadow-2xl backdrop-blur"><div><Upload className="mx-auto size-10 text-blue-200" /><p className="mt-3 text-sm font-semibold text-white">释放以上传并放入画布</p><p className="mt-1 text-[11px] text-slate-300">多个素材会从落点开始自动错开放置 · 当前项目：{project.name}</p></div></div>}

          <div className="pointer-events-none absolute left-4 top-4 flex max-w-[calc(100%-32px)] items-center gap-2 rounded-xl border border-white/8 bg-[#0e141c]/88 px-3 py-2 shadow-xl backdrop-blur-md">
            <span className={`size-2 rounded-full shadow-[0_0_10px_currentColor] ${bridgeState === 'connected' ? 'bg-emerald-300' : bridgeState === 'checking' ? 'bg-amber-300' : 'bg-slate-400'}`} />
            <span className="truncate text-[11px] text-muted-foreground">{bridgeState === 'connected' ? '已连接登录态 · 当前画布仅属于' : bridgeState === 'checking' ? '正在连接 Chrome 扩展…' : '画布未连接扩展 · 当前画布仅属于'}</span>
            <strong className="truncate text-[11px]">{project.name}</strong>
            <span className="hidden font-mono text-[9px] text-muted-foreground sm:inline">{project.id.slice(0, 12)}…</span>
            <button type="button" className="pointer-events-auto shrink-0 text-[11px] text-blue-200 disabled:opacity-50" disabled={bridgeState === 'checking'} onClick={() => reconnectBridgeRef.current()}>重新连接</button>
          </div>
          {bridgeError && <div className="absolute left-4 top-16 z-20 max-w-[480px] rounded-xl border border-amber-300/30 bg-[#252118]/95 p-3 text-xs text-amber-100" role="alert">{bridgeError}<p className="mt-2 text-[11px] text-amber-100/70">会自动重试连接。插件侧栏已连接，不代表当前画布页面已接入扩展。</p></div>}

          {nodeMenu && (
            <NodeAddMenu
              x={nodeMenu.x}
              y={nodeMenu.y}
              sourceTitle={nodes.find((node) => node.id === nodeMenu.sourceNodeId)?.data.title}
              contextTitle={nodes.find((node) => node.id === nodeMenu.contextNodeId)?.data.title}
              canCopy={!!nodeMenu.contextNodeId || nodes.some((node) => node.selected)}
              canPaste={canvasClipboard?.projectId === projectId}
              onCopy={() => copyNodes(nodeMenu.contextNodeId)}
              onPaste={() => pasteNodes(nodeMenu.position)}
              onDuplicate={() => { const targetId = nodeMenu.contextNodeId || selectedNodeId; if (targetId) duplicateNode(targetId); }}
              onDelete={() => { const selection = snapshotSelection(nodeMenu.contextNodeId); selection.nodes.forEach((node) => deleteNode(node.id)); setNodeMenu(null); }}
              onFit={() => { void flowInstance?.fitView({ padding: 0.18, duration: 300 }); setNodeMenu(null); }}
              onUndo={() => { undoCanvas(); setNodeMenu(null); }}
              onAdd={(kind) => addNode(kind, nodeMenu.position, nodeMenu.sourceNodeId)}
              onAssets={() => { setNodeMenu(null); setReplacementTarget(null); setReferenceTarget(null); setAssetPickerOpen(true); }}
              onHistory={() => { setNodeMenu(null); void openHistory(); }}
              onUpload={() => { setNodeMenu(null); fileInputRef.current?.click(); }}
              onClose={() => setNodeMenu(null)}
            />
          )}

          {selectedNode && <div className="pointer-events-none absolute bottom-4 right-4 hidden max-w-[260px] rounded-lg border border-white/8 bg-[#15171a]/90 px-3 py-2 text-[9px] text-muted-foreground shadow-xl backdrop-blur md:block"><strong className="text-foreground">{selectedNode.data.title}</strong><span className="mx-1.5">·</span>{nodeMeta(selectedNode.data.kind).label}<span className="mx-1.5">·</span>{statusLabel(selectedNode.data.status)}</div>}
        </section>
      </div>

      <input
        ref={fileInputRef}
        className="hidden"
        type="file"
        accept="image/*,video/*,audio/*"
        multiple
        onChange={(event) => void handleUploads(event.target.files ?? undefined)}
      />
      <input
        ref={importInputRef}
        className="hidden"
        type="file"
        accept="application/json,.json"
        onChange={(event) => void importCanvas(event.target.files?.[0])}
      />

      {batchPreview && <dialog open className="fixed inset-0 z-[90] m-0 grid h-screen w-screen max-w-none place-items-center bg-black/65 p-4 text-foreground backdrop-blur-sm" aria-label="确认批量生成">
        <section className="w-full max-w-md space-y-4 rounded-2xl border border-white/15 bg-[#20242b] p-6 shadow-2xl">
          <h2 className="text-base font-semibold">本次共 {batchPreview.total} 个生成任务</h2>
          <p className="text-sm">图片 {batchPreview.images} 个 · 视频 {batchPreview.videos} 个 · 视频超分 {batchPreview.upscales} 个</p>
          <p className="text-xs text-slate-300">项目：{projectList.find((item) => item.id === batchPreview.projectId)?.name} · 画布：{canvasTitle}。按各节点参数提交，费用计入此项目。</p>
          {batchPreview.skipped.length > 0 && <div className="max-h-48 overflow-auto text-xs text-amber-200"><p>以下节点本次跳过：</p>{batchPreview.skipped.map((text, i) => <p key={i} className="mt-1">{text}</p>)}</div>}
          <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setBatchPreview(null)}>取消</Button><Button disabled={!batchPreview.total || batchBusy || bridgeState !== 'connected'} onClick={() => void confirmBatchGeneration()}>确认生成 {batchPreview.total} 个任务</Button></div>
        </section>
      </dialog>}
      {assetPickerOpen && (
        <aside
          ref={assetPanelRef}
          className="fixed bottom-0 right-0 top-[52px] z-50 flex w-[440px] max-w-[92vw] flex-col border-l border-white/10 bg-[#111821]/98 text-foreground shadow-2xl backdrop-blur-xl"
          aria-label="项目素材库"
        >
            <header className="flex shrink-0 items-center gap-2 border-b border-white/8 px-4 py-4">
              <div className="grid size-8 shrink-0 place-items-center rounded-xl bg-indigo-300/10 text-indigo-300"><Images className="size-4" /></div>
              <div className="min-w-0 flex-1"><h2 className="truncate text-sm font-semibold">{project.name} · {replacementTarget ? '替换素材' : '素材'}</h2><p className="mt-1 text-[10px] text-slate-400">{replacementTarget ? `点击替换「${nodes.find((node) => node.id === replacementTarget)?.data.title || '当前节点'}」，保留位置和连线` : referenceTarget ? '点击选择参考素材' : '点击添加，或拖入画布'}</p></div>
              <Badge className="shrink-0 whitespace-nowrap" variant="outline">{assetLoading || assetError ? '已加载 ' : ''}{assets.length} 项</Badge>
              <Button disabled={uploading} onClick={() => fileInputRef.current?.click()} size="sm" variant="outline"><Upload /> {uploading && uploadProgress ? `${uploadProgress.done}/${uploadProgress.total}` : '上传'}</Button>
              <Button onClick={() => { setAssetPickerOpen(false); setReplacementTarget(null); }} size="sm" variant="ghost">关闭</Button>
            </header>
            <div className="shrink-0 space-y-3 border-b border-white/10 px-4 py-3">
              <button type="button" disabled={uploading} onClick={() => fileInputRef.current?.click()} className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-white/20 bg-white/[0.025] px-3 py-2 text-[10px] text-slate-300 transition hover:border-blue-300/40 hover:bg-blue-300/[0.05] disabled:opacity-50"><Upload className="size-3.5" />拖拽图片、视频或音频到素材库，也可点击选择 · 单个 20 MB</button>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                <input aria-label="搜索素材名称或标签" placeholder="输入名称或标签，实时筛选，如：庞德" value={assetSearch} onChange={(event) => setAssetSearch(event.target.value)} className="h-9 w-full rounded-lg border border-white/20 bg-[#20242b] pl-9 pr-3 text-xs text-white outline-none placeholder:text-slate-400 focus:border-blue-300" />
              </div>
              <div className="flex flex-wrap gap-1.5" aria-label="素材类型筛选">
                {(['all', 'image', 'video', 'audio'] as const).map((type) => <button type="button" key={type} aria-pressed={assetType === type} onClick={() => { setAssetType(type); setAssetTag(''); setAssetUntagged(false); }} className={`rounded-lg border px-2.5 py-1.5 text-[11px] transition ${assetType === type ? 'border-blue-300/50 bg-blue-300/15 text-blue-100' : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'}`}>{type === 'all' ? '全部' : assetTypeLabel(type)} <span className="ml-1 text-[10px]">{type === 'all' ? assets.length : assets.filter((asset) => asset.type === type).length}</span></button>)}
              </div>
              <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto" aria-label="素材标签筛选">
                <button type="button" aria-pressed={!assetTag && !assetUntagged} onClick={() => { setAssetTag(''); setAssetUntagged(false); }} className={`rounded-md border px-2 py-1 text-[10px] ${!assetTag && !assetUntagged ? 'border-primary/50 bg-primary/15 text-primary' : 'border-white/15 text-slate-300'}`}>全部标签</button>
                <button type="button" aria-pressed={assetUntagged} onClick={() => { setAssetTag(''); setAssetUntagged(true); }} className={`rounded-md border px-2 py-1 text-[10px] ${assetUntagged ? 'border-primary/50 bg-primary/15 text-primary' : 'border-white/15 text-slate-300'}`}>未分类</button>
                {availableAssetTags.map(([tag, count]) => <button type="button" key={tag} aria-pressed={assetTag === tag} onClick={() => { setAssetTag(tag); setAssetUntagged(false); }} className={`rounded-md border px-2 py-1 text-[10px] ${assetTag === tag ? 'border-primary/50 bg-primary/15 text-primary' : 'border-white/15 text-slate-300 hover:bg-white/5'}`}>{tag} <span className="opacity-70">{count}</span></button>)}
              </div>
              <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                <output>{assetLoading ? `正在读取全部素材 · 已加载 ${assets.length} 项` : `显示 ${visibleAssets.length} / ${assets.length} 项`}</output>
                <div className="flex gap-3">{(assetSearch || assetTag || assetUntagged || assetType !== 'all') && <button type="button" onClick={() => { setAssetSearch(''); setAssetTag(''); setAssetUntagged(false); setAssetType('all'); }} className="text-blue-200">清除筛选</button>}<button type="button" disabled={assetLoading || bridgeState !== 'connected'} onClick={() => void loadAssets(projectId)} className="text-blue-200 disabled:opacity-40">刷新</button></div>
              </div>
              {assetSearch && <p className="text-[10px] text-slate-300">搜索：{assetSearch}</p>}
              {assetError && <p role="alert" className="rounded-lg border border-amber-300/25 bg-amber-300/10 p-2 text-[11px] leading-5 text-amber-100">{assetError} 打开素材库时会自动重试，也可点击“刷新”。</p>}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {visibleAssets.length ? (
                <div className="grid grid-cols-2 gap-3">
                  {visibleAssets.map((asset) => {
                    const selected = referenceTarget ? getNodeInputs(referenceTarget, nodes, edges, projectId).assets.some((item) => item.id === asset.id) : false;
                    return (
                      <button key={asset.id} type="button" draggable onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); setNodeMenu(null); setAssetMenu({ asset, x: event.clientX, y: event.clientY }); }} onKeyDown={(event) => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); setAssetMenu({ asset, x: rect.left + 12, y: rect.top + 12 }); } }} onDragStart={(event) => { setAssetMenu(null); event.dataTransfer.setData('application/x-mf-asset', JSON.stringify(asset)); event.dataTransfer.effectAllowed = 'copy'; }} onClick={() => toggleReferenceAsset(asset)} className={`overflow-hidden rounded-xl border bg-black/20 text-left transition ${selected ? 'border-primary ring-2 ring-primary/15' : 'border-white/8 hover:border-white/20'}`}>
                        <div className="relative aspect-square bg-white/[0.025]">{asset.type === 'image' ? <MakerImage projectId={asset.projectId} assetId={asset.id} className="h-full w-full object-cover" src={asset.url} alt={asset.name || '项目素材'} loading="lazy" /> : asset.url && asset.type === 'video' ? <LibraryVideo className="h-full w-full" src={asset.url} /> : <div className="grid h-full place-items-center text-muted-foreground">{asset.type === 'audio' ? <AudioWaveform className="size-5" /> : asset.type === 'video' ? <Video className="size-5" /> : <ImageIcon className="size-5" />}</div>}{selected && <span className="absolute right-2 top-2 grid size-5 place-items-center rounded-full bg-primary text-primary-foreground"><Check className="size-3" /></span>}<span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[8px] text-white">{assetTypeLabel(asset.type)}</span></div>
                        <p className="truncate px-2.5 py-2 text-[10px]">{asset.name || asset.id}</p>
                        <div className="flex flex-wrap gap-1 px-2.5 pb-2" aria-label="素材标签">{asset.tags?.length ? asset.tags.map((tag) => <span key={tag} className="max-w-full truncate rounded bg-white/10 px-1.5 py-0.5 text-[9px] text-slate-200" title={tag}>{tag}</span>) : <span className="text-[9px] text-slate-400">未分类</span>}</div>
                      </button>
                    );
                  })}
                </div>
              ) : <div className="grid min-h-44 place-items-center rounded-xl border border-dashed border-white/10 text-center"><div><ImageIcon className="mx-auto size-6 text-slate-400" /><p className="mt-3 text-xs">{assetLoading ? '正在读取素材…' : assetError ? '素材暂未读取成功' : bridgeState !== 'connected' ? '连接公司网站后显示素材' : assets.length ? '没有找到匹配的素材' : '当前项目还没有素材'}</p><p className="mt-1 text-[10px] text-slate-400">{assetSearch || assetTag || assetUntagged || assetType !== 'all' ? '试试其他标签或清除筛选条件' : '图片、视频与音频按当前项目读取'}</p></div></div>}
            </div>
            {assetDragActive && <div className="pointer-events-none absolute inset-3 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-blue-300/80 bg-[#111821]/95 text-center shadow-2xl backdrop-blur"><div><Upload className="mx-auto size-9 text-blue-200" /><p className="mt-3 text-sm font-semibold text-white">释放以上传到“{project.name}”</p><p className="mt-1 text-[11px] text-slate-300">支持图片、视频和音频，可一次拖入多个</p></div></div>}
        </aside>
      )}

      {assetPickerOpen && assetMenu && assetMenu.asset.projectId === projectId && <AssetLibraryActions key={`${projectId}:${assetMenu.asset.id}`} {...assetMenu} projectId={projectId} connected={bridgeState === 'connected'} referenceCount={nodes.filter((node) => node.data.outputAssetId === assetMenu.asset.id || node.data.assets?.some((asset) => asset.id === assetMenu.asset.id)).length} onClose={closeAssetMenu} onUpdated={updateLibraryAsset} onDeleted={removeLibraryAsset} />}

      {uploadProgress && (
        <div className={`fixed bottom-5 left-20 z-[60] flex max-w-[min(520px,calc(100vw-7rem))] items-center gap-3 rounded-xl border px-3.5 py-3 text-xs shadow-2xl backdrop-blur-xl ${uploadProgress.status === 'running' ? 'border-blue-300/25 bg-[#122033]/95 text-blue-50' : uploadProgress.failed.length ? 'border-amber-300/25 bg-[#2a2316]/95 text-amber-50' : 'border-emerald-300/25 bg-[#12251e]/95 text-emerald-50'}`}>
          <Upload className={`size-4 shrink-0 ${uploadProgress.status === 'running' ? 'animate-pulse' : ''}`} />
          <output aria-live="polite" className="min-w-0 flex-1"><span className="block truncate font-medium">{uploadProgress.status === 'running' ? `正在上传 ${Math.min(uploadProgress.done + 1, uploadProgress.total)}/${uploadProgress.total} 到“${uploadProgress.projectName}”` : uploadProgress.failed.length ? `上传完成，${uploadProgress.total - uploadProgress.failed.length} 项成功、${uploadProgress.failed.length} 项失败` : `${uploadProgress.total} 项素材已上传到“${uploadProgress.projectName}”`}</span>{uploadProgress.status === 'running' && uploadProgress.current && <span className="mt-1 block truncate text-[10px] opacity-70">{uploadProgress.current}</span>}{uploadProgress.status === 'done' && uploadProgress.failed.length > 0 && <span className="mt-1 block max-h-12 overflow-y-auto text-[10px] leading-4 opacity-80">{uploadProgress.failed.join('；')}</span>}</output>
          {uploadProgress.status === 'done' && <button type="button" onClick={() => setUploadProgress(null)} className="shrink-0 rounded-md px-2 py-1 text-[10px] hover:bg-white/10">关闭</button>}
        </div>
      )}

      {historyOpen && (
        <dialog open className="fixed inset-0 z-50 m-0 grid h-screen w-screen max-w-none place-items-center bg-black/65 p-4 text-foreground backdrop-blur-sm" aria-label="生成历史">
          <section className="flex max-h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#111821] shadow-2xl">
            <header className="flex items-center gap-3 border-b border-white/8 px-5 py-4">
              <div className="grid size-9 place-items-center rounded-xl bg-primary/10 text-primary"><Clock3 className="size-4" /></div>
              <div><h2 className="text-sm font-semibold">{project.name} · 生成历史</h2><p className="mt-1 text-[10px] text-muted-foreground">把已有图片或视频结果重新放回当前项目画布</p></div>
              <Badge className="ml-auto" variant="outline">{historyJobs.length} 个任务</Badge>
              <Button onClick={() => setHistoryOpen(false)} size="sm" variant="ghost">关闭</Button>
            </header>
            <div className="min-h-48 flex-1 overflow-y-auto p-5">
              {historyLoading ? <div className="grid min-h-48 place-items-center text-xs text-muted-foreground">正在读取历史任务…</div> : historyJobs.length ? (
                <div className="space-y-2">
                  {historyJobs.slice(0, 80).map((job) => (
                    <article key={job.id} className="flex items-center gap-3 rounded-xl border border-white/8 bg-black/15 p-2.5">
                      <div className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-lg bg-white/[0.035] text-muted-foreground">{job.type === 'image' && job.outputAssetId ? <MakerImage projectId={job.projectId} assetId={job.outputAssetId} className="h-full w-full object-cover" src={job.outputAsset?.url} alt="生成结果" /> : job.type === 'image' ? <ImageIcon className="size-4" /> : <Video className="size-4" />}</div>
                      <div className="min-w-0 flex-1"><p className="truncate text-[11px] font-medium">{job.prompt || job.outputAsset?.name || job.id}</p><p className="mt-1 text-[9px] text-muted-foreground">{job.type === 'image' ? '图片' : '视频'} · {statusLabel(job.status === 'succeeded' ? 'succeeded' : job.status === 'failed' ? 'failed' : 'running')} · {job.model}</p></div>
                      {typeof job.parameters?.billing?.costYuan === 'number' && <span className="text-[10px] text-muted-foreground">{formatMoney(job.parameters.billing.costYuan)}</span>}
                      <Button disabled={job.status !== 'succeeded' || !job.outputAssetId} onClick={() => addHistoryResultToCanvas(job)} size="sm" variant="outline">添加到画布</Button>
                    </article>
                  ))}
                </div>
              ) : <div className="grid min-h-48 place-items-center rounded-xl border border-dashed border-white/10 text-xs text-muted-foreground">当前项目还没有生成历史</div>}
            </div>
          </section>
        </dialog>
      )}
    </main>
    </MediaConnectionContext.Provider>
  );
}

function ConnectionHandleSync({ zoom, nodeIds }: { zoom: number; nodeIds: string }) {
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    if (nodeIds) updateNodeInternals(nodeIds.split('\t'));
  }, [zoom, nodeIds, updateNodeInternals]);
  return null;
}

function CanvasToolbar({ onAdd, onOpenNodeMenu, onOpenAssets, onOpenHistory, onUpload, uploading }: { onAdd: (kind: NodeKind) => void; onOpenNodeMenu: () => void; onOpenAssets: () => void; onOpenHistory: () => void; onUpload: () => void; uploading: boolean }) {
  const tools: Array<{ label: string; icon: React.ReactNode; kind?: NodeKind }> = [
    { label: '选择', icon: <MousePointer2 /> },
    { label: '素材', icon: <Images />, kind: 'assets' },
    { label: '提示词', icon: <Type />, kind: 'prompt' },
    { label: '生图', icon: <WandSparkles />, kind: 'imageGen' },
    { label: '视频', icon: <Clapperboard />, kind: 'videoGen' },
    { label: '视频超分', icon: <Sparkles />, kind: 'videoUpscale' },
  ];
  return (
    <aside className="flex w-[54px] shrink-0 flex-col items-center gap-1.5 border-r border-white/8 bg-[#111214] py-2.5">
      <button type="button" title="添加节点" onClick={onOpenNodeMenu} className="mb-1 grid size-9 place-items-center rounded-lg bg-white text-black shadow-lg transition hover:bg-white/90 [&_svg]:size-4"><Plus /></button>
      {tools.map((tool, index) => (
        <button
          key={tool.label}
          type="button"
          title={tool.kind ? `添加${tool.label}节点` : tool.label}
          onClick={() => tool.kind && onAdd(tool.kind)}
          className={`group grid size-9 place-items-center rounded-lg border transition ${index === 0 ? 'border-white/12 bg-white/[0.07] text-white' : 'border-transparent text-muted-foreground hover:border-white/8 hover:bg-white/[0.04] hover:text-foreground'} [&_svg]:size-4`}
        >
          {tool.icon}
        </button>
      ))}
      <div className="my-1 h-px w-7 bg-white/8" />
      <button type="button" title="上传素材" onClick={onUpload} className="grid size-9 place-items-center rounded-lg text-muted-foreground transition hover:bg-white/[0.04] hover:text-foreground [&_svg]:size-4" disabled={uploading}><Upload /></button>
      <button type="button" title="项目素材库" onClick={onOpenAssets} className="grid size-9 place-items-center rounded-lg text-muted-foreground transition hover:bg-white/[0.04] hover:text-foreground [&_svg]:size-4"><FolderOpen /></button>
      <button type="button" title="生成历史" onClick={onOpenHistory} className="grid size-9 place-items-center rounded-lg text-muted-foreground transition hover:bg-white/[0.04] hover:text-foreground [&_svg]:size-4"><Clock3 /></button>
      <button type="button" title="画布设置" className="mt-auto grid size-9 place-items-center rounded-lg text-muted-foreground transition hover:bg-white/[0.04] hover:text-foreground [&_svg]:size-4"><Settings2 /></button>
    </aside>
  );
}

function NodeAddMenu({ x, y, sourceTitle, contextTitle, canCopy, canPaste, onCopy, onPaste, onDuplicate, onDelete, onFit, onUndo, onAdd, onAssets, onHistory, onUpload, onClose }: { x: number; y: number; sourceTitle?: string; contextTitle?: string; canCopy: boolean; canPaste: boolean; onCopy: () => void; onPaste: () => void; onDuplicate: () => void; onDelete: () => void; onFit: () => void; onUndo: () => void; onAdd: (kind: NodeKind) => void; onAssets: () => void; onHistory: () => void; onUpload: () => void; onClose: () => void }) {
  const entries = [
    { title: '文本', description: '提示词、镜头描述', icon: <Type />, action: () => onAdd('prompt'), tone: 'text-sky-300 bg-sky-300/10' },
    { title: '图片', description: '海报、分镜、角色设计', icon: <ImageIcon />, action: () => onAdd('imageGen'), tone: 'text-emerald-300 bg-emerald-300/10' },
    { title: '视频', description: '首帧、首尾帧、全能参考', icon: <Video />, action: () => onAdd('videoGen'), tone: 'text-violet-300 bg-violet-300/10' },
    { title: '视频超分', description: '连接视频，裁切与画质增强', icon: <Sparkles />, action: () => onAdd('videoUpscale'), tone: 'text-sky-300 bg-sky-300/10' },
    { title: '参考素材', description: '创建画布素材组', icon: <Images />, action: () => onAdd('assets'), tone: 'text-amber-300 bg-amber-300/10' },
  ];
  return (
    <div className="nodrag nopan nowheel fixed z-[70] max-h-[calc(100vh-76px)] w-[286px] overflow-y-auto rounded-xl border border-white/10 bg-[#202124]/98 p-2 shadow-2xl backdrop-blur-xl" style={{ left: x, top: y }} role="menu" aria-label="画布快捷菜单">
      <div className="flex items-center justify-between px-2 pb-2 pt-1"><span className="min-w-0"><strong className="block text-[11px]">{sourceTitle ? '添加下游节点' : '添加节点或素材'}</strong>{sourceTitle && <small className="block max-w-48 truncate text-[8px] text-muted-foreground">接在“{sourceTitle}”后面</small>}</span><button type="button" onClick={onClose} className="rounded p-1 text-[10px] text-muted-foreground hover:bg-white/5">ESC</button></div>
      <div className="grid grid-cols-2 gap-1.5">
        {entries.map((entry) => <button key={entry.title} type="button" onClick={entry.action} className="flex min-h-19 flex-col items-start rounded-lg border border-white/7 bg-white/[0.025] p-2.5 text-left hover:border-white/15 hover:bg-white/[0.055]" role="menuitem"><span className={`grid size-7 place-items-center rounded-md ${entry.tone} [&_svg]:size-3.5`}>{entry.icon}</span><strong className="mt-2 text-[10px]">{entry.title}</strong><small className="mt-0.5 text-[8px] text-muted-foreground">{entry.description}</small></button>)}
      </div>
      <div className="my-2 h-px bg-white/8" />
      {contextTitle && <p className="truncate px-2 pb-1 text-[10px] text-slate-400">{contextTitle}</p>}
      <button type="button" role="menuitem" disabled={!canCopy} onClick={onCopy} className="canvas-menu-action"><Copy />复制节点<span>Ctrl+C</span></button>
      <button type="button" role="menuitem" disabled={!canPaste} onClick={onPaste} className="canvas-menu-action"><Copy />粘贴到这里<span>Ctrl+V</span></button>
      <button type="button" role="menuitem" disabled={!canCopy} onClick={onDuplicate} className="canvas-menu-action"><Layers3 />创建副本<span>Alt+拖动</span></button>
      <button type="button" role="menuitem" disabled={!canCopy} onClick={onDelete} className="canvas-menu-action text-rose-300"><Trash2 />删除节点<span>Delete</span></button>
      <button type="button" role="menuitem" onClick={onUndo} className="canvas-menu-action"><Undo2 />撤销<span>Ctrl+Z</span></button>
      <button type="button" role="menuitem" onClick={onFit} className="canvas-menu-action"><Search />查看全部节点</button>
      <div className="my-2 h-px bg-white/8" />
      <button type="button" onClick={onUpload} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[10px] hover:bg-white/5"><Upload className="size-3.5" />本地上传</button>
      <button type="button" onClick={onAssets} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[10px] hover:bg-white/5"><FolderOpen className="size-3.5" />从项目素材库添加</button>
      <button type="button" onClick={onHistory} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[10px] hover:bg-white/5"><Clock3 className="size-3.5" />从生成历史添加</button>
    </div>
  );
}

function CanvasGroupNode({ data, selected, id }: NodeProps<WorkflowNode>) {
  return <div className={`canvas-group ${selected ? 'is-selected' : ''}`}>
    <NodeResizer isVisible={selected} minWidth={200} minHeight={150} color="#bfc4cd" handleStyle={{ width: 8, height: 8, borderRadius: 2, border: '1px solid #dce0e7' }} />
    <div className="canvas-group-title" title="拖动移动整组；双击改名" onDoubleClick={(event) => { event.stopPropagation(); dispatchNodeAction(id, 'rename'); }}><span>{data.title}</span></div>
  </div>;
}

const WorkflowNodeCard = memo(function WorkflowNodeCard({ data, selected, id }: NodeProps<WorkflowNode>) {
  const meta = nodeMeta(data.kind);
  const isText = data.kind === 'prompt';
  const isAsset = data.kind === 'assets';
  const isUpscale = data.kind === 'videoUpscale';
  const isVideo = isUpscale || data.kind === 'videoGen' || data.kind === 'videoResult';
  const asset = isAsset ? data.assets?.[0] : undefined;
  const { active: mediaVisible, height: mediaHeight, ref: observeMedia } = useVisibleMedia<HTMLDivElement>();
  const media = useMakerMedia(asset?.projectId || data.projectId, asset?.id || data.outputAssetId, asset?.url || data.outputUrl, true, mediaVisible && !data.mediaDeleted, Number(data.previewSize) || 384);
  const url = media.url;
  const hasMedia = !!(asset?.id || data.outputAssetId || url);
  const mediaType = asset?.type || data.outputAssetType || (isVideo ? 'video' : 'image');
  const jobBusy = data.status === 'running' || data.agentPending === true || needsJobSync(data);
  const [dimensions, setDimensions] = useState('');
  const [expanded, setExpanded] = useState(false);
  const availableModels = data.availableModels ?? [];
  const activeModel = availableModels.find((model) => model.id === data.model) ?? availableModels[0];
  const resolutionOptions = (isVideo ? activeModel?.resolutionOptions : activeModel?.sizeOptions) ?? [];
  const ratioOptions = activeModel?.ratioOptions ?? [];
  const activeResolution = chooseOption(resolutionOptions, data.resolution, isVideo ? '720p' : activeModel?.defaultSizeOption || '2K');
  const activeRatio = chooseOption(ratioOptions, data.ratio, isVideo ? 'adaptive' : '1:1');
  const duration = modelDuration(activeModel, data.duration);
  const changeModel = (modelId: string) => {
    const model = availableModels.find((item) => item.id === modelId);
    if (!model) return;
    const nextResolution = isVideo
      ? chooseOption(model.resolutionOptions, undefined, '720p')
      : chooseOption(model.sizeOptions, undefined, model.defaultSizeOption || '2K');
    const nextRatio = chooseOption(model.ratioOptions, undefined, isVideo ? 'adaptive' : '1:1');
    const nextDuration = modelDuration(model).default;
    dispatchNodePatch(id, {
      model: model.id,
      resolution: nextResolution,
      ratio: nextRatio,
      ...(isVideo ? { duration: nextDuration, generateAudio: model.generateAudioDefault !== false } : {}),
    });
  };
  return (
    <article className={`unified-node ${selected ? 'is-selected' : ''} ${isText ? 'is-text' : ''}`}>
      {isUpscale && mediaVisible && <VideoUpscaleMetadata nodeId={id} data={data} />}
      <header className="unified-title">
        {meta.icon}<span>{data.title}</span><small>{dimensions || (isText ? '' : data.resolution || '')}</small>
        <details className="nodrag nopan workflow-node__menu">
          <summary className="workflow-node__more" aria-label="节点菜单">•••</summary>
          <div className="workflow-node__menu-popover">
            <button type="button" onClick={() => dispatchNodeAction(id, 'rename')}><Type />重命名</button>
            <button type="button" onClick={() => dispatchNodeAction(id, 'duplicate')}><Copy />复制节点</button>
            {!isText && <button type="button" disabled={jobBusy} onClick={() => window.dispatchEvent(new CustomEvent('mf-canvas-replace-media', { detail: { nodeId: id } }))}><Images />替换素材</button>}
            <button type="button" onClick={() => dispatchNodeAction(id, 'delete')} className="text-rose-300"><Trash2 />删除节点</button>
          </div>
        </details>
      </header>
      {!isAsset && <Handle className="unified-handle" position={Position.Left} type="target" />}
      <div ref={observeMedia} className="unified-content" style={!mediaVisible && !isText ? { minHeight: mediaHeight || 220 } : undefined}>
        {isText ? <StableTextEditor nodeId={id} value={data.prompt || ''} className="nodrag nopan nowheel unified-text" ariaLabel="文本节点内容" placeholder="输入文本，连接到图片或视频节点作为描述…" /> :
          !mediaVisible ? <div className="unified-media-fallback"><span>移入视野后加载预览</span></div> :
          data.mediaDeleted ? <div className="unified-media-fallback"><Trash2 /><span>素材已删除</span><button type="button" className="nodrag nopan" disabled={jobBusy} onClick={() => window.dispatchEvent(new CustomEvent('mf-canvas-replace-media', { detail: { nodeId: id } }))}>替换素材</button></div> :
          hasMedia && (media.loading || media.error) ? <div className="unified-media-fallback"><ImageIcon /><span>{media.loading ? '正在刷新素材地址…' : '素材加载失败'}</span>{media.error && <><small>{media.error}</small><button type="button" className="nodrag nopan" onClick={media.retry}>重新加载</button></>}</div> :
          url ? mediaType === 'video' ? Number(data.previewSize) === 192 && !selected ? <div className="unified-media-fallback"><Video /><span>视频 · 点击节点或放大画布预览</span></div> : <video key={media.version} className="nodrag nopan" src={url} controls muted preload="metadata" onError={media.onError} onLoadedMetadata={(event) => setDimensions(`${event.currentTarget.videoWidth} × ${event.currentTarget.videoHeight}`)} /> :
          mediaType === 'audio' ? <div className="unified-audio"><AudioWaveform /><audio key={media.version} className="nodrag nopan" src={url} controls preload="none" onError={media.onError}><track kind="captions" /></audio></div> :
          <img key={media.version} src={media.previewUrl || url} alt={data.title} decoding="async" loading="lazy" onError={media.onPreviewError} onLoad={(event) => { if (!media.previewUrl) setDimensions(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`); }} /> :
          hasMedia ? <div className="unified-media-fallback"><ImageIcon /><span>等待读取素材</span><button type="button" className="nodrag nopan" onClick={media.retry}>重新加载</button></div> :
          <div className={`unified-empty ${isVideo ? 'is-video' : ''}`}>
            {data.status === 'running' ? <span className="unified-generating">生成中 {typeof data.progress === 'number' ? `${data.progress}%` : '…'}</span> : <>{isVideo ? <Video /> : isAsset ? <Images /> : <ImageIcon />}<span>{isAsset ? '从素材库添加素材' : selected ? '在下方输入描述开始创作' : '点击开始创作'}</span></>}
          </div>}
        {url && data.status === 'running' && <div className="unified-running-overlay">正在重新生成…</div>}
        {data.status === 'failed' && <div className="canvas-job-status is-failed">{data.subtitle || '生成失败'} · 可修改后重新生成</div>}
        {data.status === 'waiting' && data.jobId && <div className="canvas-job-status">{data.subtitle || '正在同步任务状态'}</div>}
        {data.error && <div className="unified-error">{data.error}</div>}
      </div>
      <Handle className="unified-handle" position={Position.Right} type="source" />
      <button type="button" title="添加下游节点" aria-label="添加下游节点" className="nodrag nopan unified-add" onClick={(event) => window.dispatchEvent(new CustomEvent('mf-canvas-add-after', { detail: { nodeId: id, x: event.clientX + 16, y: event.clientY - 90 } }))}><Plus /></button>
      {selected && !data.hideNodeEditor && <NodeToolbar isVisible position={Position.Bottom} offset={14} align="center">
        <div className={`nodrag nopan nowheel unified-composer ${expanded ? 'is-expanded' : ''}`}>
          <div className="composer-tools">
            <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('mf-canvas-pick-reference', { detail: { nodeId: id } }))}><Link2 />从画布选择</button>
            <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('mf-canvas-open-assets', { detail: { nodeId: id } }))}><Images />素材库</button>
            {!isText && <button type="button" disabled={jobBusy} title="替换此节点的图片、视频或音频，保留节点和连线" onClick={() => window.dispatchEvent(new CustomEvent('mf-canvas-replace-media', { detail: { nodeId: id } }))}><Images />替换素材</button>}
            {url && mediaType === 'image' && <><button type="button" onClick={(event) => dispatchAddAfter(id, 'imageGen', event)}><Layers3 />图片变体</button><button type="button" onClick={(event) => dispatchAddAfter(id, 'videoGen', event)}><Video />生成视频</button></>}
            {url && mediaType === 'video' && <button type="button" onClick={(event) => dispatchAddAfter(id, 'videoUpscale', event)}><Sparkles />视频超分</button>}
            {url && <a href={url} target="_blank" rel="noreferrer" title="查看原文件"><Download /></a>}
            {!isAsset && !isText && <button type="button" title={data.modelSyncError || '立即同步平台可用模型'} onClick={() => window.dispatchEvent(new CustomEvent('mf-canvas-refresh-models'))}>{data.modelSyncState === 'loading' ? <Clock3 /> : <Sparkles />}{data.modelSyncState === 'loading' ? '同步中' : data.modelSyncState === 'error' ? '同步失败' : `${availableModels.length} 个模型`}</button>}
            <button type="button" className="composer-expand" title={expanded ? '收起面板' : '展开面板'} onClick={() => setExpanded(!expanded)}>{expanded ? '↙' : '↗'}</button>
          </div>
          {isAsset ? <div className="composer-asset-info"><p>{data.title}</p><span>拖动右侧连接点，或点击 ＋，将此素材接入新的创作节点。</span></div> : isText ? <div className="composer-asset-info"><p>文本内容在上方节点内编辑</p><span>连接到图片或视频节点后，文本会作为生成描述传入。当前后端暂未提供文本生成接口。</span></div> : <>
            {isUpscale ? <VideoUpscaleControls nodeId={id} data={data} busy={jobBusy} /> : <>
            <PromptEditor data={data} nodeId={id} />
            <div className="composer-parameters">
              <ParameterSelect nodeId={id} field="model" label="模型" value={activeModel?.id || ''} options={availableModels.map((model) => [model.id, model.label])} disabled={!activeModel} emptyLabel={data.modelSyncState === 'loading' ? '正在同步…' : '暂无可用模型'} onValueChange={changeModel} />
              {isVideo && <ParameterSelect nodeId={id} field="videoMode" label="模式" value={data.videoMode || 'first_frame'} options={[['text_to_video', '文生视频'], ['first_frame', '图生视频'], ['first_last_frame', '首尾帧'], ['multimodal', '全能参考']]} />}
              <ParameterSelect nodeId={id} field="ratio" label="比例" value={activeRatio} options={ratioOptions.map((value) => [value, value === 'adaptive' ? '自适应' : value])} disabled={!ratioOptions.length} emptyLabel="平台未提供" />
              <ParameterSelect nodeId={id} field="resolution" label="清晰度" value={activeResolution} options={resolutionOptions.map((value) => [value, value])} disabled={!resolutionOptions.length} emptyLabel="平台未提供" />
              {isVideo ? <><DurationSlider nodeId={id} value={duration.value} min={duration.min} max={duration.max} /><button type="button" className={`composer-toggle ${data.generateAudio === false ? 'is-off' : ''}`} onClick={() => dispatchNodeField(id, 'generateAudio', data.generateAudio === false)}><small>声音</small><span>{data.generateAudio === false ? '关闭' : '开启'}</span></button></> :
                <><ParameterSelect nodeId={id} field="batchCount" label="数量" value={String(data.batchCount || 1)} options={[[1, '1 张'], [2, '2 张'], [3, '3 张'], [4, '4 张']]} /><ParameterSelect nodeId={id} field="quality" label="质量" value={data.quality || 'high'} options={[['high', '高'], ['medium', '中'], ['low', '低']]} /></>}
              <span className="composer-cost">{typeof data.cost === 'number' ? formatMoney(data.cost) : ''}</span>
              <button type="button" aria-label={isVideo ? '生成视频' : '生成图片'} title={jobBusy ? data.subtitle || '任务处理中' : data.status === 'failed' ? '重新生成（按当前项目计费）' : data.outputAssetId ? '在此节点重新生成' : '生成'} className="composer-submit" disabled={jobBusy} onClick={() => window.dispatchEvent(new CustomEvent('mf-canvas-run', { detail: { nodeId: id } }))}>{jobBusy ? <Clock3 /> : '↑'}</button>
            </div>
            </>}
          </>}
        </div>
      </NodeToolbar>}
    </article>
  );
});

const nodeTypes = { workflow: WorkflowNodeCard, canvasGroup: CanvasGroupNode };


function StableTextEditor({ nodeId, value, className, ariaLabel, placeholder }: { nodeId: string; value: string; className: string; ariaLabel: string; placeholder: string }) {
  const [draft, setDraft] = useState(() => liveTextDrafts.get(nodeId) ?? value);
  const textarea = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (document.activeElement === textarea.current || value === draft) return;
    setDraft(value);
    liveTextDrafts.set(nodeId, value);
  }, [draft, nodeId, value]);
  return <textarea ref={textarea} aria-label={ariaLabel} className={className} value={draft} placeholder={placeholder}
    onChange={(event) => { const next = event.target.value; liveTextDrafts.set(nodeId, next); setDraft(next); }}
    onBlur={() => { if (value !== draft) dispatchNodeField(nodeId, 'prompt', draft); }} />;
}

function PromptEditor({ data, nodeId }: { data: WorkflowData; nodeId: string }) {
  const externalPrompt = data.prompt || '';
  const [prompt, setPrompt] = useState(() => liveTextDrafts.get(nodeId) ?? externalPrompt);
  const references = data.assets || [];
  const mentions = referenceMentions(references);
  const [caret, setCaret] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const pendingSelection = useRef<{ start: number; end: number } | null>(null);
  const beforeCaret = prompt.slice(0, caret);
  const query = beforeCaret.match(/@([^@\s]*)$/);
  const candidates = mentions.filter((item) => query && (item.alias.includes(query[1]) || item.asset.name.includes(query[1])));
  useLayoutEffect(() => {
    const selection = pendingSelection.current;
    const element = textarea.current;
    if (!selection || !element || document.activeElement !== element) return;
    element.setSelectionRange(selection.start, selection.end);
    pendingSelection.current = null;
  }, [prompt]);
  useEffect(() => {
    if (document.activeElement === textarea.current || externalPrompt === prompt) return;
    setPrompt(externalPrompt);
    liveTextDrafts.set(nodeId, externalPrompt);
  }, [externalPrompt, nodeId, prompt]);
  const insertMention = (alias: string) => {
    const start = query ? caret - query[0].length : caret;
    const inserted = `@${alias} `;
    const end = textarea.current?.selectionEnd ?? caret;
    const next = prompt.slice(0, start) + inserted + prompt.slice(end);
    textarea.current?.focus({ preventScroll: true });
    pendingSelection.current = { start: start + inserted.length, end: start + inserted.length };
    liveTextDrafts.set(nodeId, next);
    setPrompt(next);
    setCaret(start + inserted.length);
    window.requestAnimationFrame(() => {
      const element = textarea.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(start + inserted.length, start + inserted.length);
      pendingSelection.current = null;
    });
  };
  return (
    <div className="composer-prompt">
      <div className="composer-references">
        {(data.inputTexts || []).map((text, index) => <span className="composer-reference text-reference" key={text.id} title={text.text}><Type /><b>{index + 1}</b><button type="button" title="取消文本连接" onClick={() => window.dispatchEvent(new CustomEvent('mf-canvas-remove-reference', { detail: { nodeId, sourceId: text.id } }))}>×</button></span>)}
        {mentions.map(({ asset, alias }) => <span key={asset.id} className="composer-reference" title={asset.name}>
          <button type="button" title={`点击插入 @${alias}`} aria-label={`插入 @${alias}`} onMouseDown={(event) => event.preventDefault()} onClick={() => insertMention(alias)}>
            {asset.type === 'image' ? <MakerImage projectId={asset.projectId} assetId={asset.id} src={asset.url} alt={asset.name} /> : asset.type === 'video' ? <Video /> : <AudioWaveform />}
            <b>{alias}</b>
          </button>
          <button type="button" title="取消素材连接" className="reference-remove" onClick={() => window.dispatchEvent(new CustomEvent('mf-canvas-remove-reference', { detail: { nodeId, assetId: asset.id } }))}>×</button>
        </span>)}
        <button type="button" className="composer-reference-add" title="从画布引用素材" onClick={() => window.dispatchEvent(new CustomEvent('mf-canvas-pick-reference', { detail: { nodeId } }))}><Plus /></button>
      </div>
      <div className="composer-input-wrap">
        <textarea ref={textarea} aria-label="当前节点提示词" className="nodrag nopan nowheel composer-textarea" value={prompt}
          onChange={(event) => {
            const selection = { start: event.target.selectionStart, end: event.target.selectionEnd };
            pendingSelection.current = selection;
            setCaret(selection.start);
            setActiveIndex(0);
            liveTextDrafts.set(nodeId, event.target.value);
            setPrompt(event.target.value);
          }}
          onBlur={() => { if (externalPrompt !== prompt) dispatchNodeField(nodeId, 'prompt', prompt); }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={(event) => {
            if (!query || !candidates.length || event.nativeEvent.isComposing) return;
            if (event.key === 'ArrowDown') { event.preventDefault(); setActiveIndex((activeIndex + 1) % candidates.length); }
            if (event.key === 'ArrowUp') { event.preventDefault(); setActiveIndex((activeIndex + candidates.length - 1) % candidates.length); }
            if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); insertMention(candidates[activeIndex % candidates.length].alias); }
          }}
          placeholder="描述你想要生成的画面内容，@引用素材" rows={4} />
        {query && <div className="composer-mentions">{candidates.length ? candidates.map(({ asset, alias }, itemIndex) => <button type="button" key={asset.id} className={itemIndex === activeIndex % candidates.length ? 'active' : ''} onMouseDown={(event) => event.preventDefault()} onClick={() => insertMention(alias)}>{asset.type === 'image' ? <MakerImage projectId={asset.projectId} assetId={asset.id} src={asset.url} alt="" /> : asset.type === 'video' ? <Video /> : <AudioWaveform />}<span>@{alias}</span><small>{asset.name}</small></button>) : <p>连接素材后可引用 @图片1、@视频1、@音频1</p>}</div>}
      </div>
    </div>
  );
}

function ParameterSelect({ nodeId, field, label, value, options, disabled = false, emptyLabel = '暂无选项', onValueChange }: { nodeId: string; field: keyof WorkflowData; label: string; value: string; options: Array<[string | number, string]>; disabled?: boolean; emptyLabel?: string; onValueChange?: (value: string) => void }) {
  return (
    <label data-field={field} className="nodrag nopan block rounded-lg border border-white/8 bg-black/15 p-2">
      <small className="block text-[9px] text-muted-foreground">{label}</small>
      <select className="node-select" value={options.length ? value : ''} disabled={disabled || !options.length} onChange={(event) => onValueChange ? onValueChange(event.target.value) : dispatchNodeField(nodeId, field, field === 'duration' || field === 'batchCount' ? Number(event.target.value) : event.target.value)}>
        {!options.length && <option value="">{emptyLabel}</option>}
        {options.map(([optionValue, optionLabel]) => <option key={optionValue} value={optionValue}>{optionLabel}</option>)}
      </select>
    </label>
  );
}

function DurationSlider({ nodeId, value, min, max }: { nodeId: string; value: number; min: number; max: number }) {
  return (
    <label data-field="duration" className="nodrag nopan composer-duration">
      <small>时长</small>
      <span>{value} 秒</span>
      <input type="range" min={min} max={max} step={1} value={value} aria-label={`视频时长 ${value} 秒`} onChange={(event) => dispatchNodeField(nodeId, 'duration', Number(event.target.value))} />
      <em>{min}</em><em>{max}</em>
    </label>
  );
}

function dispatchNodeField(nodeId: string, field: keyof WorkflowData, value: WorkflowData[keyof WorkflowData]) {
  window.dispatchEvent(new CustomEvent('mf-canvas-field', { detail: { nodeId, field, value } }));
}

function dispatchNodePatch(nodeId: string, patch: Partial<WorkflowData>) {
  window.dispatchEvent(new CustomEvent('mf-canvas-patch', { detail: { nodeId, patch } }));
}

function dispatchNodeAction(nodeId: string, action: 'rename' | 'duplicate' | 'delete') {
  window.dispatchEvent(new CustomEvent('mf-canvas-node-action', { detail: { nodeId, action } }));
}

function dispatchAddAfter(nodeId: string, kind: NodeKind, event: React.MouseEvent<HTMLElement>) {
  window.dispatchEvent(new CustomEvent('mf-canvas-add-after', { detail: { nodeId, kind, x: event.clientX + 24, y: event.clientY - 120 } }));
}

function nodeMeta(kind: NodeKind) {
  return {
    assets: { label: '素材节点', icon: <Images />, tint: 'text-indigo-300 bg-indigo-300/10' },
    prompt: { label: '提示词节点', icon: <Type />, tint: 'text-violet-300 bg-violet-300/10' },
    imageGen: { label: '生图节点', icon: <WandSparkles />, tint: 'text-amber-300 bg-amber-300/10' },
    imageResult: { label: '图片结果', icon: <ImageIcon />, tint: 'text-orange-300 bg-orange-300/10' },
    videoGen: { label: '视频节点', icon: <Clapperboard />, tint: 'text-emerald-300 bg-emerald-300/10' },
    videoUpscale: { label: '视频超分', icon: <Sparkles />, tint: 'text-sky-300 bg-sky-300/10' },
    videoResult: { label: '视频输出', icon: <AudioWaveform />, tint: 'text-cyan-300 bg-cyan-300/10' },
    group: { label: '分组', icon: <Layers3 />, tint: 'text-blue-300 bg-blue-300/10' },
  }[kind];
}

function statusLabel(status?: WorkflowData['status']) {
  return { ready: '可运行', running: '生成中', succeeded: '已完成', waiting: '等待上游', failed: '失败' }[status ?? 'ready'];
}

function formatMoney(value: number) {
  return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: 2, maximumFractionDigits: 3 }).format(value);
}

function assetTypeLabel(type: Asset['type']) {
  return { image: '图片', video: '视频', audio: '音频', file: '文件' }[type];
}

function canvasKey(projectId: string, canvasId = 'default') {
  return canvasId === 'default' ? `mf-maker-flow/v3/${projectId}` : `mf-maker-flow/v4/${projectId}/${canvasId}`;
}

function canvasListKey(projectId: string) {
  return `mf-maker-flow/canvas-list/v1/${projectId}`;
}

function canvasDeletedKey(projectId: string) {
  return `mf-maker-flow/deleted-canvases/v1/${projectId}`;
}

function mergeCanvasLists(...lists: Array<Array<{ id: string; title: string }>>) {
  const merged = new Map<string, { id: string; title: string }>();
  for (const list of lists) for (const item of list) if (/^[\w-]{1,120}$/.test(item.id) && typeof item.title === 'string' && !merged.has(item.id)) merged.set(item.id, item);
  return [...merged.values()];
}

function todayKey() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function sanitizeCanvasNodes(items: WorkflowNode[]) {
  const referenceAssets = items.find((node) => node.data.kind === 'assets')?.data.assets || [];
  return items.map((node) => {
    const data = { ...node.data };
    if (data.kind === 'assets') data.subtitle = data.assets?.length ? `${data.assets.length} 项参考素材` : '当前项目素材库';
    if (data.kind === 'prompt') {
      data.assets = referenceAssets;
      data.subtitle = referenceAssets.length ? `${referenceAssets.length} 个可用图片引用` : '连接参考素材后可使用 @';
    }
    if (data.kind === 'imageGen' && !data.jobId) delete data.cost;
    if (data.kind === 'imageGen') {
      data.resolution ||= '2K';
      data.ratio ||= '1:1';
      data.quality ||= 'high';
      data.batchCount ||= 1;
    }
    if (data.kind === 'imageResult' && !data.outputAssetId) {
      data.status = 'waiting';
      data.subtitle = '等待图片任务';
      delete data.cost;
      delete data.outputUrl;
    }
    if (data.kind === 'videoGen') {
      data.resolution ||= '720p';
      data.ratio ||= 'adaptive';
      data.videoMode ||= 'first_frame';
      data.duration ||= 5;
      data.generateAudio ??= true;
    }
    return { ...node, selected: false, data };
  });
}

function syncPromptReferences(items: WorkflowNode[]) {
  const seen = new Set<string>();
  const referenceAssets = items.flatMap((node) => node.data.kind === 'assets' ? (node.data.assets || []).filter((asset) => asset.type === 'image') : [])
    .filter((asset) => !seen.has(asset.id) && seen.add(asset.id));
  return items.map((node) => node.data.kind === 'prompt' ? {
    ...node,
    data: {
      ...node.data,
      assets: referenceAssets,
      subtitle: referenceAssets.length ? `${referenceAssets.length} 个可用图片引用` : '连接参考素材后可使用 @',
    },
  } : node);
}
