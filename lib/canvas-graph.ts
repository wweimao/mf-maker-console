import type { Asset } from './mf-maker-api';

type GraphNode = { id: string; position: { x: number; y: number }; data: { kind: string; title: string; prompt?: string; assets?: Asset[]; outputAssetId?: string; outputUrl?: string; projectId?: string; [key: string]: unknown } };
type GraphEdge = { id: string; source: string; target: string };

/** Only direct incoming edges supply inputs. A generated output is its own source. */
export function getNodeInputs<N extends GraphNode, E extends GraphEdge>(id: string, nodes: N[], edges: E[], projectId: string) {
  return createNodeInputReader(nodes, edges, projectId)(id);
}

/** One index per projection, not a full graph scan for every card. Edge order is preserved. */
export function createNodeInputReader<N extends GraphNode, E extends GraphEdge>(nodes: N[], edges: E[], projectId: string) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const byTarget = new Map<string, E[]>();
  for (const edge of edges) { const list = byTarget.get(edge.target); if (list) list.push(edge); else byTarget.set(edge.target, [edge]); }
  return (id: string) => {
  const incoming = byTarget.get(id) || [];
  const assets: Asset[] = [];
  const texts: Array<{ id: string; title: string; text: string }> = [];
  const seen = new Set<string>();
  for (const edge of incoming) {
    const source = byId.get(edge.source);
    if (!source || source.data.mediaDeleted || (source.data.projectId && source.data.projectId !== projectId)) continue;
    if (source.data.kind === 'prompt' && source.data.prompt?.trim()) {
      texts.push({ id: source.id, title: source.data.title, text: source.data.prompt });
    }
    const sources = source.data.kind === 'assets' ? source.data.assets || [] : source.data.outputAssetId ? [{
      id: source.data.outputAssetId, projectId, type: source.data.outputAssetType || (source.data.kind.startsWith('video') ? 'video' : 'image'),
      name: source.data.title, url: source.data.outputUrl,
    } as Asset] : [];
    for (const asset of sources) {
      if (asset.projectId !== projectId || seen.has(asset.id)) continue;
      seen.add(asset.id);
      assets.push(asset);
    }
  }
  return { assets, texts };
  };
}

/** Cached images on a prompt node are suggestions, not an image-source edge. */
export function removeInputReference<N extends GraphNode, E extends GraphEdge>(targetId: string, nodes: N[], edges: E[], selection: { sourceId?: string; assetId?: string }): E[] {
  if (!selection.sourceId && !selection.assetId) return edges;
  return edges.filter((edge) => {
    if (edge.target !== targetId) return true;
    if (selection.sourceId) return edge.source !== selection.sourceId;
    const source = nodes.find((node) => node.id === edge.source);
    if (!source || source.data.kind === 'prompt') return true;
    return source.data.outputAssetId !== selection.assetId
      && !(source.data.kind === 'assets' && source.data.assets?.some((asset) => asset.id === selection.assetId));
  });
}

/** Keep the legacy storage intact; collapse generator + output pairs in the new canvas. */
export function migrateUnifiedCanvas<N extends GraphNode, E extends GraphEdge>(nodes: N[], edges: E[], projectId: string) {
  const aliases = new Map<string, string>();
  const removed = new Set<string>();
  if (nodes.some((node) => (node.data.projectId && node.data.projectId !== projectId) || node.data.assets?.some((asset) => asset.projectId !== projectId))) {
    throw new Error('画布包含其他项目的素材，无法导入当前项目。');
  }
  const next = nodes.map((node) => ({ ...node, data: { ...node.data, projectId } }));
  for (const node of next) {
    if (node.data.kind !== 'imageGen' && node.data.kind !== 'videoGen') continue;
    const resultKind = node.data.kind === 'imageGen' ? 'imageResult' : 'videoResult';
    const pair = edges.filter((edge) => edge.source === node.id)
      .map((edge) => next.find((candidate) => candidate.id === edge.target && candidate.data.kind === resultKind))
      .find(Boolean);
    if (!pair) continue;
    for (const key of ['outputAssetId', 'outputUrl', 'jobId', 'cost', 'error']) {
      if (pair.data[key] !== undefined) node.data[key] = pair.data[key];
    }
    if (pair.data.outputAssetId) node.data.status = 'succeeded';
    // Old prompts lived in a separate node; their own incoming images become direct references.
    for (const promptEdge of edges.filter((edge) => edge.target === node.id && nodes.find((item) => item.id === edge.source)?.data.kind === 'prompt')) {
      for (const referenceEdge of edges.filter((edge) => edge.target === promptEdge.source && nodes.find((item) => item.id === edge.source)?.data.kind === 'assets')) {
        edges = [...edges, { ...referenceEdge, id: `${referenceEdge.source}-${node.id}`, target: node.id }];
      }
    }
    aliases.set(pair.id, node.id);
    removed.add(pair.id);
  }
  for (const node of next) {
    if (removed.has(node.id)) continue;
    if (node.data.kind === 'imageResult') node.data.kind = 'imageGen';
    if (node.data.kind === 'videoResult') node.data.kind = 'videoGen';
  }
  const seen = new Set<string>();
  const mappedEdges = edges.map((edge) => ({ ...edge, source: aliases.get(edge.source) || edge.source, target: aliases.get(edge.target) || edge.target }))
    .filter((edge) => {
      const key = `${edge.source}:${edge.target}`;
      if (edge.source === edge.target || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  return { nodes: next.filter((node) => !removed.has(node.id)) as N[], edges: mappedEdges as E[] };
}

/** Each media type has its own numbering, in the same order as the API ID arrays. */
export function referenceMentions(assets: Asset[]) {
  const counts = { image: 0, video: 0, audio: 0 };
  const labels = { image: '图片', video: '视频', audio: '音频' };
  return assets.filter((asset) => asset.type !== 'file').map((asset) => {
    const type = asset.type as keyof typeof counts;
    return { asset, alias: `${labels[type]}${++counts[type]}` };
  });
}

export function compilePrompt(prompt: string, assets: Asset[], texts: Array<{ text: string }>) {
  const compiled = [...texts.map((item) => item.text), prompt].filter(Boolean).join('\n\n');
  const aliases = new Set(referenceMentions(assets).map((item) => item.alias));
  for (const match of compiled.matchAll(/@(图片|视频|音频)(\d+)/g)) {
    if (!aliases.has(`${match[1]}${match[2]}`)) throw new Error(`@${match[1]}${match[2]} 没有连接到当前节点，请重新选择参考素材。`);
  }
  return compiled;
}
