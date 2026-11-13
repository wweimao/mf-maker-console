type Groupable = {
  id: string; parentId?: string; position: { x: number; y: number }; selected?: boolean;
  measured?: { width?: number; height?: number }; width?: number; height?: number;
  data: { kind: string; projectId?: string };
};

export function absolutePosition(node: Groupable, nodes: Groupable[]) {
  const position = { ...node.position };
  const seen = new Set([node.id]);
  let parent = nodes.find((item) => item.id === node.parentId);
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id);
    position.x += parent.position.x;
    position.y += parent.position.y;
    parent = nodes.find((item) => item.id === parent!.parentId);
  }
  return position;
}

/** Include group contents without relying on the children's selection flags. */
export function selectionWithChildren<N extends Groupable>(nodes: N[], selection: N[]) {
  const ids = new Set(selection.map((node) => node.id));
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of nodes) if (node.parentId && ids.has(node.parentId) && !ids.has(node.id)) {
      ids.add(node.id); changed = true;
    }
  }
  return nodes.filter((node) => ids.has(node.id));
}

export function groupSelection<N extends Groupable>(nodes: N[], selected: N[], group: N) {
  if (selected.some((node) => node.data.projectId !== group.data.projectId)) throw new Error('不能跨项目打组');
  const ids = new Set(selectionWithChildren(nodes, selected).map((node) => node.id));
  const roots = nodes.filter((node) => ids.has(node.id) && (!node.parentId || !ids.has(node.parentId)));
  if (roots.length < 2) return nodes;
  const bounds = roots.map((node) => ({ ...absolutePosition(node, nodes), width: node.measured?.width ?? node.width ?? 310, height: node.measured?.height ?? node.height ?? 360 }));
  const x = Math.min(...bounds.map((b) => b.x)) - 32;
  const y = Math.min(...bounds.map((b) => b.y)) - 56;
  const width = Math.max(...bounds.map((b) => b.x + b.width)) - x + 32;
  const height = Math.max(...bounds.map((b) => b.y + b.height)) - y + 32;
  const rootIds = new Set(roots.map((node) => node.id));
  return [{ ...group, position: { x, y }, width, height, style: { width, height }, selected: true }, ...nodes.map((node) => {
    if (!rootIds.has(node.id)) return { ...node, selected: false };
    const absolute = absolutePosition(node, nodes);
    return { ...node, selected: false, parentId: group.id, expandParent: true, position: { x: absolute.x - x, y: absolute.y - y } };
  })] as N[];
}

/** Detach children without moving them on screen or touching reference edges. */
export function ungroupSelection<N extends Groupable>(nodes: N[], groupIds: Set<string>) {
  return nodes.filter((node) => !groupIds.has(node.id)).map((node) => {
    if (!node.parentId || !groupIds.has(node.parentId)) return node;
    const position = absolutePosition(node, nodes);
    let parent = nodes.find(n => n.id === node.parentId);
    const seen = new Set<string>();
    while (parent && groupIds.has(parent.id) && !seen.has(parent.id)) { seen.add(parent.id); parent = nodes.find(n => n.id === parent!.parentId); }
    const origin = parent ? absolutePosition(parent, nodes) : { x: 0, y: 0 };
    return { ...node, parentId: parent?.id, extent: undefined, expandParent: parent ? true : undefined, position: { x: position.x - origin.x, y: position.y - origin.y }, selected: true };
  }) as N[];
}
