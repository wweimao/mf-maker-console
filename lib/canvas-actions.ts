type ActionNode = {
  id: string;
  position: { x: number; y: number };
  selected?: boolean;
  dragging?: boolean;
  parentId?: string;
  extent?: unknown;
  expandParent?: boolean;
  data: { kind: string; title: string; projectId?: string; prompt?: string; assets?: Array<{ projectId: string }>; [key: string]: unknown };
};
type ActionEdge = { id: string; source: string; target: string; selected?: boolean };

export const generationSettingKeys = ['model', 'resolution', 'ratio', 'quality', 'batchCount', 'videoMode', 'duration', 'generateAudio', 'outputResolution', 'outputFps', 'outputBitrate', 'scene', 'enhanceStyle', 'bitDepth'] as const;

/** New generators inherit settings, never a previous job or its prompt/output. */
export function generationSettings(data: Record<string, unknown>) {
  return Object.fromEntries(generationSettingKeys.filter((key) => data[key] !== undefined).map((key) => [key, data[key]]));
}

/** Preserve internal and incoming reference edges, but never connect copies to old downstream jobs. */
export function cloneCanvasSelection<N extends ActionNode, E extends ActionEdge>(
  selection: N[], edges: E[], existing: N[], projectId: string,
  offset: { x: number; y: number }, newId: () => string = () => crypto.randomUUID(),
) {
  if (!selection.length) return { nodes: [] as N[], edges: [] as E[], ids: new Map<string, string>() };
  if (selection.some((node) => node.data.projectId !== projectId || node.data.assets?.some((asset) => asset.projectId !== projectId))) {
    throw new Error('请在复制素材所属的项目内粘贴，不能跨项目混用。');
  }
  const ids = new Map(selection.map((node) => [node.id, `${node.data.kind}-${newId()}`]));
  const nodes = selection.map((node) => {
    const copy = structuredClone(node);
    for (const key of ['jobId', 'agentRequestId', 'agentPending', 'cost', 'progress', 'error', 'availableModels', 'modelSyncState', 'modelSyncError', 'inputTexts']) delete copy.data[key];
    const copiedParent = node.parentId ? ids.get(node.parentId) : undefined;
    const origin = { ...node.position };
    if (!copiedParent) {
      const seen = new Set([node.id]);
      let parent = existing.find((item) => item.id === node.parentId);
      while (parent && !seen.has(parent.id)) {
        seen.add(parent.id); origin.x += parent.position.x; origin.y += parent.position.y;
        parent = existing.find((item) => item.id === parent!.parentId);
      }
    }
    return { ...copy, id: ids.get(node.id)!, selected: !copiedParent, dragging: false,
      parentId: copiedParent, extent: copiedParent ? copy.extent : undefined, expandParent: copiedParent ? copy.expandParent : undefined,
      position: copiedParent ? { ...node.position } : { x: origin.x + offset.x, y: origin.y + offset.y },
      data: { ...copy.data, title: `${copy.data.title} 副本`, status: copy.data.outputAssetId ? 'succeeded' : 'ready' },
    } as N;
  });
  const safeSources = new Set(existing.filter((node) => node.data.projectId === projectId).map((node) => node.id));
  const copiedEdges = edges.filter((edge) => ids.has(edge.target) && (ids.has(edge.source) || safeSources.has(edge.source)))
    .map((edge) => ({ ...structuredClone(edge), id: `copy-${newId()}`, selected: false,
      source: ids.get(edge.source) ?? edge.source, target: ids.get(edge.target)!,
    }));
  return { nodes, edges: copiedEdges, ids };
}
