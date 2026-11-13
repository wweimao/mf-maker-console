import { compilePrompt, getNodeInputs, createNodeInputReader, referenceMentions } from './canvas-graph.ts';
import { jobPatch } from './canvas-jobs.ts';
import type { Asset, GenerationJob } from './mf-maker-api';
import { serializeCanvas } from '../agent/canvas-document.mjs';
import { buildUpscaleRequest, upscaleModels } from './video-upscale.ts';
import { groupSelection, ungroupSelection } from './canvas-groups.ts';
import { arrangeCanvas, type ArrangeOptions } from './canvas-arrange.ts';

export type AgentNode = { id: string; type?: string; position: { x: number; y: number }; parentId?: string; selected?: boolean; width?: number; height?: number; style?: { width?: number | string; height?: number | string }; data: { kind: string; title: string; projectId?: string; prompt?: string; assets?: Asset[]; outputAssetId?: string; outputUrl?: string; [key: string]: unknown } };
export type AgentEdge = { id: string; source: string; target: string };
export type AgentCanvas = { projectId: string; canvasId?: string; nodes: AgentNode[]; edges: AgentEdge[] };
export type CanvasCommand = { projectId: string; canvasId?: string; operation: string; requestId?: string; expectedRevision?: string; expectedStorageRevision?: string; nodeId?: string; nodeIds?: string[]; groupIds?: string[]; arrange?: ArrangeOptions; preview?: boolean; includeChildren?: boolean; confirmDelete?: boolean; size?: { width: number; height: number }; kind?: string; title?: string; prompt?: string; parameters?: Record<string, unknown>; position?: { x: number; y: number }; asset?: Asset; source?: string; target?: string; disconnect?: boolean; claimToken?: string; payload?: Record<string, unknown>; job?: GenerationJob; state?: string; error?: string };
function requireValue(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const fields = ['model', 'resolution', 'ratio', 'quality', 'videoMode', 'duration', 'generateAudio'];
const upscaleFields = ['model', 'resolution', 'ratio', 'outputResolution', 'outputFps', 'outputBitrate', 'upscaleZoom', 'cropX', 'cropY', 'enhanceStyle', 'scene', 'bitDepth'];
const busy = (node: AgentNode) => node.data.status === 'running' || node.data.agentPending === true;
export function canvasSignature(canvas: AgentCanvas) {
  return JSON.stringify({ canvasId: canvas.canvasId || 'default', document: JSON.parse(serializeCanvas(canvas)) });
}
export async function canvasRevision(canvas: AgentCanvas) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canvasSignature(canvas)));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}
export function canvasNodePayload(canvas: AgentCanvas, nodeId: string) {
  const node = canvas.nodes.find((n) => n.id === nodeId);
  if (node?.data.kind === 'videoUpscale') return buildUpscaleRequest(canvas, nodeId);
  requireValue(node && ['imageGen', 'videoGen'].includes(node.data.kind), '节点不是图片或视频生成节点');
  const type = node.data.kind === 'imageGen' ? 'image' : 'video';
  const input = getNodeInputs(nodeId, canvas.nodes, canvas.edges, canvas.projectId);
  const sources = canvas.edges.filter((e) => e.target === nodeId).map((e) => canvas.nodes.find((n) => n.id === e.source));
  requireValue(!sources.some((n) => n?.data.mediaDeleted || n?.data.agentPending || n?.data.status === 'running'), '参考节点已删除或仍在生成，请先等待或替换');
  const images = input.assets.filter((a) => a.type === 'image');
  const mode = node.data.videoMode || 'text_to_video';
  const refs = type === 'image' ? images : mode === 'multimodal' ? input.assets : mode === 'text_to_video' ? [] : images.slice(0, mode === 'first_last_frame' ? 2 : 1);
  const prompt = compilePrompt(node.data.prompt || '', refs, input.texts);
  const parameters: Record<string, unknown> = {};
  for (const field of ['resolution', 'ratio']) if (node.data[field] !== undefined) parameters[field] = node.data[field];
  if (type === 'image') { parameters.quality = node.data.quality || 'high'; parameters.referenceImageAssetIds = images.map((a) => a.id); }
  else {
    Object.assign(parameters, { videoMode: mode, duration: node.data.duration, generateAudio: node.data.generateAudio });
    if (mode === 'first_frame' || mode === 'first_last_frame') parameters.firstFrameAssetId = images[0]?.id;
    if (mode === 'first_last_frame') parameters.lastFrameAssetId = images[1]?.id;
    for (const [kind, field] of [['image', 'referenceImageAssetIds'], ['video', 'referenceVideoAssetIds'], ['audio', 'referenceAudioAssetIds']]) parameters[field] = mode === 'multimodal' ? input.assets.filter((a) => a.type === kind).map((a) => a.id) : [];
  }
  return JSON.parse(JSON.stringify({ type, model: node.data.model, prompt, parameters })) as { type: 'image' | 'video'; model: string; prompt: string; parameters: Record<string, unknown> };
}
export function summarizeCanvas(canvas: AgentCanvas) {
  const readInputs = createNodeInputReader(canvas.nodes, canvas.edges, canvas.projectId);
  return { projectId: canvas.projectId, nodes: canvas.nodes.map((node) => ({ ...node, data: { ...node.data, outputUrl: undefined, assets: node.data.assets?.map(({ url: _url, ...asset }) => asset) }, references: referenceMentions(readInputs(node.id).assets).map(({ asset, alias }) => ({ alias, assetId: asset.id, type: asset.type })) })), edges: canvas.edges };
}

/** Deletion is explicit, non-cascading across graph edges, and never removes media files. */
export function planNodeDeletion(canvas: AgentCanvas, cmd: CanvasCommand) {
  requireValue(cmd.projectId === canvas.projectId && cmd.canvasId === (canvas.canvasId || 'default'), '删除的项目或画布编号不匹配');
  requireValue(Array.isArray(cmd.nodeIds) && cmd.nodeIds.length > 0 && cmd.nodeIds.length <= 1000 && new Set(cmd.nodeIds).size === cmd.nodeIds.length && cmd.nodeIds.every(id => typeof id === 'string' && /^[\w-]{1,120}$/.test(id)), '删除需明确指定1–1000个不同的nodeIds');
  requireValue(cmd.includeChildren === undefined || typeof cmd.includeChildren === 'boolean', 'includeChildren必须是布尔值');
  requireValue(cmd.preview === undefined || typeof cmd.preview === 'boolean', 'preview必须是布尔值');
  const ids = new Set(cmd.nodeIds); const byId = new Map(canvas.nodes.map(n => [n.id, n]));
  for (const id of ids) requireValue(byId.has(id), `删除节点不存在：${id}`);
  // Parent hierarchy only, never reference/text/flow edges. Bound the pass for malformed graphs.
  if (cmd.includeChildren === true) {
    const children = new Map<string, string[]>();
    for (const n of canvas.nodes) if (n.parentId) { const siblings = children.get(n.parentId) || []; siblings.push(n.id); children.set(n.parentId, siblings); }
    const todo = [...ids];
    while (todo.length) for (const child of children.get(todo.pop()!) || []) if (!ids.has(child)) { ids.add(child); todo.push(child); }
  }
  requireValue(!canvas.nodes.some(n => n.parentId && ids.has(n.parentId) && !ids.has(n.id)), '非空分组有未选成员；请先解组，或明确includeChildren:true并预览成员');
  const nodes = canvas.nodes.filter(n => ids.has(n.id));
  const edges = canvas.edges.filter(e => ids.has(e.source) || ids.has(e.target));
  const downstream = new Set(edges.filter(e => ids.has(e.source) && !ids.has(e.target)).map(e => e.target));
  const protectedNodes = canvas.nodes.filter(n => ids.has(n.id) || downstream.has(n.id));
  requireValue(!protectedNodes.some(n => busy(n) || n.data.status === 'waiting'), '待删节点或受影响的下游节点仍在执行/提交待核对，不能删除或改变其参考');
  return { nodeIds: nodes.map(n => n.id), nodes: nodes.map(n => ({ id: n.id, title: n.data.title, kind: n.data.kind, ...(n.parentId ? { parentId: n.parentId } : {}) })), edges, affectedNodeIds: [...downstream], deletedNodeCount: nodes.length, deletedEdgeCount: edges.length, mediaDeleted: false };
}

/** Pure operations preserve existing node identities, positions, groups and unrelated connections. */
export function editAgentCanvas(canvas: AgentCanvas, cmd: CanvasCommand): AgentCanvas {
  requireValue(cmd.projectId === canvas.projectId, '请先在 Chrome 画布中打开指定项目');
  requireValue(!cmd.canvasId || cmd.canvasId === (canvas.canvasId || 'default'), '画布编号不匹配');
  const next = structuredClone(canvas);
  const node = next.nodes.find((n) => n.id === cmd.nodeId);
  const position = cmd.position;
  if (position) requireValue(Number.isFinite(position.x) && Number.isFinite(position.y) && Math.abs(position.x) <= 1000000 && Math.abs(position.y) <= 1000000, '节点坐标无效');
  if (cmd.operation === 'delete_nodes') {
    const plan = planNodeDeletion(canvas, cmd);
    if (cmd.preview !== false) return next;
    requireValue(cmd.confirmDelete === true, '删除节点需要确认预览后显式confirmDelete:true');
    const ids = new Set(plan.nodeIds);
    next.nodes = next.nodes.filter(n => !ids.has(n.id));
    next.edges = next.edges.filter(e => !ids.has(e.source) && !ids.has(e.target));
  } else if (cmd.operation === 'group') {
    requireValue(cmd.nodeId && /^[\w-]{1,120}$/.test(cmd.nodeId) && !node, '分组编号无效或已存在');
    requireValue(cmd.nodeIds && new Set(cmd.nodeIds).size === cmd.nodeIds.length && cmd.nodeIds.length >= 2 && cmd.nodeIds.length <= 1000, '打组需要2–1000个不同节点');
    const selected = cmd.nodeIds.map(id => { const n = next.nodes.find(n => n.id === id); requireValue(n, '打组节点不存在'); return n; });
    const group: AgentNode = { id: cmd.nodeId, type: 'canvasGroup', position: { x: 0, y: 0 }, data: { kind: 'group', title: cmd.title || 'Agent 分组', projectId: canvas.projectId } };
    // Legacy nodes may omit their projectId; the canvas still provides their namespace.
    const result = groupSelection(next.nodes.map(n => ({ ...n, data: { ...n.data, projectId: n.data.projectId || canvas.projectId } })), selected.map(n => ({ ...n, data: { ...n.data, projectId: n.data.projectId || canvas.projectId } })), group);
    requireValue(result.some(n => n.id === group.id), '需要至少两个独立根节点，不能只选组和其子节点');
    next.nodes = result;
  } else if (cmd.operation === 'ungroup') {
    requireValue(cmd.groupIds?.length && cmd.groupIds.length <= 500 && new Set(cmd.groupIds).size === cmd.groupIds.length, '请明确指定分组');
    requireValue(cmd.groupIds.every(id => next.nodes.some(n => n.id === id && n.data.kind === 'group')), '分组不存在；不会删除普通节点');
    next.nodes = ungroupSelection(next.nodes, new Set(cmd.groupIds));
    next.edges = next.edges.filter(e => !cmd.groupIds!.includes(e.source) && !cmd.groupIds!.includes(e.target));
  } else if (cmd.operation === 'arrange') {
    next.nodes = arrangeCanvas(next, cmd.arrange || {});
  } else if (cmd.operation === 'rename_canvas') {
    requireValue(typeof cmd.title === 'string' && cmd.title.trim() && cmd.title.length <= 100, '画布名称无效');
  } else if (cmd.operation === 'create') {
    requireValue(cmd.nodeId && /^[\w-]{1,120}$/.test(cmd.nodeId) && !node, '节点编号无效或已经存在，请读取画布');
    requireValue(['prompt', 'imageGen', 'videoGen', 'videoUpscale', 'assets'].includes(cmd.kind || ''), '不支持的节点类型');
    if (cmd.kind === 'assets') requireValue(cmd.asset && cmd.asset.projectId === canvas.projectId && ['image', 'video', 'audio'].includes(cmd.asset.type), '素材必须属于当前项目');
    const data: AgentNode['data'] = { kind: cmd.kind!, title: cmd.title || (cmd.kind === 'videoUpscale' ? 'Agent 视频超分' : cmd.kind === 'videoGen' ? 'Agent 视频' : cmd.kind === 'imageGen' ? 'Agent 图片' : cmd.kind === 'prompt' ? 'Agent 文本' : cmd.asset!.name), projectId: canvas.projectId, subtitle: 'Agent 创建', status: 'ready', prompt: cmd.prompt || '', batchCount: 1 };
    if (cmd.kind === 'videoUpscale') Object.assign(data, { model: upscaleModels[0], resolution: '480p', ratio: 'source', outputResolution: '720p', outputFps: 30, outputBitrate: 'medium', upscaleZoom: 0, cropX: 50, cropY: 50 });
    next.nodes.push({ id: cmd.nodeId, type: 'workflow', position: position || { x: next.nodes.reduce((max, n) => Math.max(max, n.position.x + 400), 0), y: 120 }, data });
    if (cmd.asset) { data.assets = [cmd.asset]; data.outputAssetType = cmd.asset.type; }
    applyParameters(data, cmd.parameters);
  } else if (cmd.operation === 'update') {
    requireValue(node && !busy(node), '节点不存在或仍在执行，不能改写');
    if (cmd.title !== undefined) node.data.title = cmd.title;
    if (cmd.prompt !== undefined) node.data.prompt = cmd.prompt;
    if (position) node.position = position;
    if (cmd.size) {
      requireValue(node.data.kind === 'group' && [cmd.size.width, cmd.size.height].every(v => Number.isFinite(v) && v >= 100 && v <= 100000), '只有分组支持有效尺寸');
      requireValue(next.nodes.filter(n => n.parentId === node.id).every(n => n.position.x >= 0 && n.position.y >= 0 && n.position.x + (n.width || 310) + 32 <= cmd.size!.width && n.position.y + (n.height || 360) + 32 <= cmd.size!.height), '分组尺寸不能裁掉成员');
      Object.assign(node, cmd.size, { style: { ...node.style, ...cmd.size } });
    }
    applyParameters(node.data, cmd.parameters);
  } else if (cmd.operation === 'connect') {
    const source = next.nodes.find((n) => n.id === cmd.source); const target = next.nodes.find((n) => n.id === cmd.target);
    requireValue(source && target && source.id !== target.id && ['imageGen', 'videoGen', 'videoUpscale'].includes(target.data.kind) && source.data.kind !== 'group', '连线来源或目标无效');
    requireValue(!busy(target), '目标节点仍在执行，不能修改参考');
    if (cmd.disconnect) next.edges = next.edges.filter((e) => e.source !== source.id || e.target !== target.id);
    else if (!next.edges.some((e) => e.source === source.id && e.target === target.id)) {
      const visited = new Set<string>(); const todo = [target.id];
      while (todo.length) { const id = todo.pop()!; requireValue(id !== source.id, '不能创建循环依赖'); if (visited.has(id)) continue; visited.add(id); todo.push(...next.edges.filter((e) => e.source === id).map((e) => e.target)); }
      next.edges.push({ id: `agent-${source.id}-${target.id}`, source: source.id, target: target.id });
    }
  } else if (cmd.operation === 'claim') {
    requireValue(node && !busy(node), '节点不存在或已经在执行');
    requireValue(cmd.requestId && cmd.claimToken === JSON.stringify(canvasNodePayload(canvas, node.id)), '节点提示词、参数或参考已改变，请重新读取后提交');
    Object.assign(node.data, { agentRequestId: cmd.requestId, agentPending: true, status: 'running', subtitle: 'Agent 正在提交…', error: undefined, jobId: undefined, progress: undefined });
    if (cmd.payload) applyParameters(node.data, { model: cmd.payload.model, ...cmd.payload.parameters as Record<string, unknown> }, true);
  } else if (cmd.operation === 'result') {
    requireValue(node && node.data.agentRequestId === cmd.requestId, '节点已更换任务，旧结果不覆盖');
    if (cmd.job) {
      requireValue(cmd.job.projectId === canvas.projectId && cmd.job.type === (node.data.kind === 'videoUpscale' ? 'video_super_resolution' : node.data.kind === 'videoGen' ? 'video' : 'image'), '任务项目或类型不匹配');
      Object.assign(node.data, jobPatch(cmd.job), { agentPending: false });
    } else Object.assign(node.data, { agentPending: cmd.state === 'unknown', status: cmd.state === 'unknown' ? 'waiting' : 'failed', subtitle: cmd.state === 'unknown' ? '提交结果待核对，勿重复生成' : 'Agent 提交失败', error: cmd.error });
  } else throw new Error('不支持的画布操作');
  return next;
}
function applyParameters(data: AgentNode['data'], parameters?: Record<string, unknown>, fromPayload = false) {
  if (!parameters) return;
  const allowed = data.kind === 'videoUpscale' ? upscaleFields : fields;
  for (const [key, value] of Object.entries(parameters)) {
    if (fromPayload && !allowed.includes(key)) continue;
    requireValue(allowed.includes(key), `不支持的节点参数：${key}`);
    requireValue(value === undefined || ['string', 'number', 'boolean'].includes(typeof value), '节点参数必须是简单值');
    requireValue(typeof value !== 'number' || Number.isFinite(value), '节点数值参数必须有限');
    if (value !== undefined) data[key] = value;
  }
}
