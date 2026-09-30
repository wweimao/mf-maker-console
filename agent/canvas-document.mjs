// Shared by the browser and gateway: document content, not runtime view caches.
export function canvasDocument(canvas) {
  const nodes = (canvas.nodes || []).map((node) => {
    const next = { ...node, data: { ...node.data } };
    for (const key of ['selected', 'dragging', 'measured', 'resizing', 'positionAbsolute', 'internals']) delete next[key];
    if (next.data.kind !== 'group') { delete next.width; delete next.height; }
    for (const key of ['hideNodeEditor', 'availableModels', 'modelSyncState', 'modelSyncError', 'inputTexts', 'subtitle', 'upscaleSourceMetadata']) delete next.data[key];
    if (next.data.kind !== 'assets') delete next.data.assets;
    else next.data.assets = (next.data.assets || []).map(({ url: _url, ...asset }) => asset);
    if (next.data.outputAssetId) delete next.data.outputUrl;
    if (next.data.kind === 'imageGen') {
      next.data.resolution ||= '2K'; next.data.ratio ||= '1:1'; next.data.quality ||= 'high'; next.data.batchCount ||= 1;
      if (!next.data.jobId) delete next.data.cost;
    }
    if (next.data.kind === 'videoGen') {
      next.data.resolution ||= '720p'; next.data.ratio ||= 'adaptive'; next.data.videoMode ||= 'first_frame';
      next.data.duration ||= 5; next.data.generateAudio ??= true;
    }
    return next;
  });
  const edges = (canvas.edges || []).map(({ selected: _selected, ...edge }) => edge);
  return { version: 3, projectId: canvas.projectId, nodes, edges };
}

export function stableJson(value) {
  const sort = (v) => Array.isArray(v) ? v.map(sort) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().filter((key) => v[key] !== undefined).map((key) => [key, sort(v[key])])) : v;
  return JSON.stringify(sort(value));
}
export const serializeCanvas = (canvas) => stableJson(canvasDocument(canvas));

export function canvasSyncDecision(local, remote, revision, acknowledgedRevision, baseline) {
  if (!remote) return 'save';
  const ours = serializeCanvas(local); const theirs = serializeCanvas(remote);
  if (ours === theirs) return 'equal';
  if (revision && revision === acknowledgedRevision) return 'save';
  if (baseline && theirs === baseline) return 'save';
  if (baseline && ours === baseline) return 'restore';
  return 'conflict';
}

export function describeCanvasDifference(local, remote) {
  const ours = canvasDocument(local); const theirs = canvasDocument(remote);
  const differences = [];
  const other = new Map(theirs.nodes.map((node) => [node.id, node]));
  for (const node of ours.nodes) {
    const before = other.get(node.id); other.delete(node.id);
    const name = node.data.title || node.id;
    if (!before) { differences.push(`本机新增节点：${name}`); continue; }
    if (stableJson(node) === stableJson(before)) continue;
    const changes = [];
    if (stableJson(node.position) !== stableJson(before.position) || node.parentId !== before.parentId) changes.push('位置/分组');
    if (node.data.prompt !== before.data.prompt) changes.push('提示词');
    if (node.data.title !== before.data.title) changes.push('名称');
    if (node.data.outputAssetId !== before.data.outputAssetId || stableJson(node.data.assets) !== stableJson(before.data.assets)) changes.push('素材/生成结果');
    if (node.data.jobId !== before.data.jobId || node.data.status !== before.data.status) changes.push('任务状态');
    if (['model', 'resolution', 'ratio', 'quality', 'batchCount', 'videoMode', 'duration', 'generateAudio', 'outputResolution', 'outputFps', 'outputBitrate', 'scene', 'enhanceStyle', 'bitDepth', 'upscaleZoom', 'cropX', 'cropY'].some((key) => node.data[key] !== before.data[key])) changes.push('生成参数');
    differences.push(`${name}：${changes.join('、') || '节点设置'}不同`);
  }
  for (const node of other.values()) differences.push(`仅存储版本有节点：${node.data.title || node.id}`);
  if (stableJson(ours.edges) !== stableJson(theirs.edges)) differences.push(`连线或参考顺序不同（本机 ${ours.edges.length} 条，存储 ${theirs.edges.length} 条）`);
  return differences;
}
