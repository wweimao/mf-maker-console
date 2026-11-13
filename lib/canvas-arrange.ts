import type { AgentCanvas, AgentNode } from './agent-canvas';

export type ArrangeOptions = { nodeIds?: string[]; parentId?: string; layout?: 'grid' | 'flow'; columns?: number; gapX?: number; gapY?: number; origin?: { x: number; y: number } };

/** Groups are atomic. Only siblings move; reference order, membership and generation data never change. */
export function arrangeCanvas(canvas: AgentCanvas, options: ArrangeOptions): AgentNode[] {
  const { parentId, nodeIds, layout = 'grid', columns = 4, gapX = 100, gapY = 100, origin = { x: 0, y: 0 } } = options;
  if (!['grid', 'flow'].includes(layout) || !Number.isInteger(columns) || columns < 1 || columns > 50 || [gapX, gapY].some(n => !Number.isFinite(n) || n < 0 || n > 10000) || [origin.x, origin.y].some(n => !Number.isFinite(n) || Math.abs(n) > 1000000)) throw new Error('整理参数无效');
  const index = new Map(canvas.nodes.map(n => [n.id, n]));
  if (parentId && index.get(parentId)?.data.kind !== 'group') throw new Error('整理的父组不存在');
  if (nodeIds && (!nodeIds.length || new Set(nodeIds).size !== nodeIds.length || nodeIds.some(id => !index.has(id)))) throw new Error('整理节点不存在或重复');
  const chosen = nodeIds ? nodeIds.map(id => index.get(id)!) : canvas.nodes.filter(n => n.parentId === parentId);
  const parent = parentId ?? chosen[0]?.parentId;
  if (chosen.some(n => n.parentId !== parent || (n.data.projectId && n.data.projectId !== canvas.projectId))) throw new Error('只能整理同项目、同一父组内的节点；组作为整体移动');
  const chosenIds = new Set(chosen.map(n => n.id));
  const dimensions = (n: AgentNode) => {
    const item = n as AgentNode & { width?: number; height?: number; measured?: { width?: number; height?: number } };
    return { width: item.measured?.width ?? item.width ?? 310, height: item.measured?.height ?? item.height ?? 360 };
  };
  const buckets: AgentNode[][] = [];
  if (layout === 'grid') for (let i = 0; i < chosen.length; i += columns) buckets.push(chosen.slice(i, i + columns));
  else {
    const representative = (id: string) => {
      const seen = new Set<string>(); let node = index.get(id);
      while (node && !seen.has(node.id)) { if (chosenIds.has(node.id)) return node.id; seen.add(node.id); node = index.get(node.parentId || ''); }
    };
    const incoming = new Map(chosen.map(n => [n.id, 0])); const outgoing = new Map(chosen.map(n => [n.id, new Set<string>()]));
    for (const edge of canvas.edges) {
      const from = representative(edge.source); const to = representative(edge.target);
      if (from && to && from !== to && !outgoing.get(from)!.has(to)) { outgoing.get(from)!.add(to); incoming.set(to, incoming.get(to)! + 1); }
    }
    const ranks = new Map(chosen.map(n => [n.id, 0])); const ready = chosen.filter(n => incoming.get(n.id) === 0).map(n => n.id); let visited = 0;
    for (let i = 0; i < ready.length; i++) { const id = ready[i]; visited++; for (const to of outgoing.get(id)!) { ranks.set(to, Math.max(ranks.get(to)!, ranks.get(id)! + 1)); incoming.set(to, incoming.get(to)! - 1); if (!incoming.get(to)) ready.push(to); } }
    if (visited !== chosen.length) throw new Error('选区依赖形成循环，无法按流程整理；可改用 grid');
    for (const node of chosen) (buckets[ranks.get(node.id)!] ??= []).push(node);
  }
  const positions = new Map<string, { x: number; y: number }>();
  let offset = layout === 'grid' ? origin.y : origin.x;
  for (const bucket of buckets) {
    let cursor = layout === 'grid' ? origin.x : origin.y; let crossSize = 0;
    for (const node of bucket) {
      const size = dimensions(node);
      positions.set(node.id, layout === 'grid' ? { x: cursor, y: offset } : { x: offset, y: cursor });
      cursor += (layout === 'grid' ? size.width + gapX : size.height + gapY);
      crossSize = Math.max(crossSize, layout === 'grid' ? size.height : size.width);
    }
    offset += crossSize + (layout === 'grid' ? gapY : gapX);
  }
  for (const p of positions.values()) if (Math.abs(p.x) > 1000000 || Math.abs(p.y) > 1000000) throw new Error('整理结果超出画布坐标范围');
  const result = canvas.nodes.map(node => positions.has(node.id) ? { ...node, position: positions.get(node.id)! } : node);
  if (parent) {
    if (origin.x < 0 || origin.y < 0) throw new Error('组内整理起点不能为负');
    const groupIndex = result.findIndex(n => n.id === parent);
    const group = { ...result[groupIndex] }; result[groupIndex] = group;
    const members = result.filter(n => n.parentId === parent);
    const width = Math.max(group.width || 100, ...members.map(n => n.position.x + dimensions(n).width + 32));
    const height = Math.max(group.height || 100, ...members.map(n => n.position.y + dimensions(n).height + 32));
    if (width > 100000 || height > 100000) throw new Error('整理后分组尺寸过大');
    group.width = width; group.height = height; group.style = { ...group.style, width, height };
  }
  return result;
}
