import { canvasDocument, stableJson } from './canvas-document.mjs';

const equal = (a, b) => stableJson(a) === stableJson(b);
const own = (o, key) => Object.hasOwn(o, key);
const safeKey = key => typeof key === 'string' && !['__proto__', 'prototype', 'constructor'].includes(key);
export function conflict(message, details = []) {
  return Object.assign(new Error(message), { status: 409, conflicts: details });
}

/** Small, reversible changes. Arrays (assets, etc.) and positions are atomic values. */
export function diffCanvas(before, after) {
  const a = canvasDocument(before); const b = canvasDocument(after); const patches = [];
  for (const collection of ['nodes', 'edges']) {
    const additions = [];
    const prior = new Map(a[collection].map(item => [item.id, item]));
    const next = new Map(b[collection].map(item => [item.id, item]));
    for (let i = 0; i < a[collection].length; i++) { const item = a[collection][i]; if (!next.has(item.id)) patches.push({ collection, id: item.id, path: [], before: item, beforePresent: true, afterPresent: false, beforeId: a[collection][i + 1]?.id }); }
    for (let i = 0; i < b[collection].length; i++) {
      const item = b[collection][i]; const old = prior.get(item.id);
      if (!old) { additions.push({ collection, id: item.id, path: [], beforePresent: false, afterPresent: true, after: item, beforeId: b[collection][i + 1]?.id }); continue; }
      if (equal(old, item)) continue;
      if (collection === 'edges') { patches.push({ collection, id: item.id, path: [], beforePresent: true, before: old, afterPresent: true, after: item }); continue; }
      for (const key of new Set([...Object.keys(old), ...Object.keys(item)])) {
        if (key === 'id') continue;
        if (key === 'data') {
          for (const field of new Set([...Object.keys(old.data), ...Object.keys(item.data)])) if (!equal(old.data[field], item.data[field])) patches.push({ collection, id: item.id, path: ['data', field], beforePresent: own(old.data, field), before: old.data[field], afterPresent: own(item.data, field), after: item.data[field] });
        } else if (!equal(old[key], item[key])) patches.push({ collection, id: item.id, path: [key], beforePresent: own(old, key), before: old[key], afterPresent: own(item, key), after: item[key] });
      }
    }
    // Insert from right to left so each next sibling already exists (multiple new groups included).
    patches.push(...additions.reverse());
    const commonA = a[collection].filter(n => next.has(n.id)).map(n => n.id);
    const commonB = b[collection].filter(n => prior.has(n.id)).map(n => n.id);
    if (!equal(commonA, commonB)) patches.push({ collection, id: '$order', path: [], before: a[collection].map(n => n.id), after: b[collection].map(n => n.id), beforePresent: true, afterPresent: true });
  }
  return JSON.parse(JSON.stringify(patches));
}

export function applyCanvasPatches(canvas, patches, { verify = true } = {}) {
  const next = structuredClone(canvasDocument(canvas)); const conflicts = [];
  if (!Array.isArray(patches) || patches.length > 100000) throw new Error('画布变更数量无效');
  for (const patch of patches) {
    const { collection, id, path, beforePresent, afterPresent } = patch;
    if (!['nodes', 'edges'].includes(collection) || typeof id !== 'string' || !Array.isArray(path) || path.length > 2 || path.some(key => !safeKey(key)) || typeof beforePresent !== 'boolean' || typeof afterPresent !== 'boolean') throw new Error('画布变更格式无效');
    if (id === '$order') {
      const ids = next[collection].map(n => n.id);
      if (!Array.isArray(patch.before) || !Array.isArray(patch.after)) throw new Error('画布顺序无效');
      const common = new Set(patch.before.filter(id => ids.includes(id)));
      if (verify && !equal(ids.filter(id => common.has(id)), patch.before.filter(id => common.has(id)))) { conflicts.push({ collection, id, field: 'order' }); continue; }
      const rank = new Map(patch.after.map((id, i) => [id, i]));
      next[collection].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity)); continue;
    }
    const index = next[collection].findIndex(item => item.id === id); const entity = next[collection][index];
    let holder = entity; for (const key of path.slice(0, -1)) holder = holder?.[key];
    const present = path.length ? holder !== undefined && own(holder, path.at(-1)) : index >= 0;
    const value = path.length ? holder?.[path.at(-1)] : entity;
    if (verify && (present !== beforePresent || present && !equal(value, patch.before))) {
      if (present === afterPresent && (!present || equal(value, patch.after))) continue;
      conflicts.push({ collection, id, field: path.join('.') || 'entity', expected: patch.before, current: value, proposed: patch.after }); continue;
    }
    if (!path.length) {
      if (afterPresent) {
        if (!patch.after || patch.after.id !== id) throw new Error('节点或连线编号不匹配');
        if (index >= 0) next[collection][index] = structuredClone(patch.after);
        else { const at = next[collection].findIndex(n => n.id === patch.beforeId); next[collection].splice(at < 0 ? next[collection].length : at, 0, structuredClone(patch.after)); }
      } else if (index >= 0) next[collection].splice(index, 1);
    } else {
      if (!holder) { conflicts.push({ collection, id, field: path.join('.') }); continue; }
      if (afterPresent) holder[path.at(-1)] = structuredClone(patch.after); else delete holder[path.at(-1)];
    }
  }
  if (conflicts.length) throw conflict('涉及的节点或字段已被其他操作修改，请读取冲突后重新规划', conflicts);
  return next;
}

export const reversePatches = patches => [...patches].reverse().map(p => ({ ...p, before: p.after, after: p.before, beforePresent: p.afterPresent, afterPresent: p.beforePresent }));

/** Validate structural invariants after a whole atomic batch, including parent cycles. */
export function validateStructure(canvas, { baseline } = {}) {
  const nodes = new Map(); const edges = new Set();
  const priorIds = new Set((baseline?.nodes || []).map(n => n.id));
  const inheritedDangling = new Set((baseline?.edges || []).filter(e => !priorIds.has(e.source) || !priorIds.has(e.target)).map(stableJson));
  for (const node of canvas.nodes) {
    if (typeof node.id !== 'string' || !/^[\w-]{1,120}$/.test(node.id) || nodes.has(node.id) || !node.data || !Number.isFinite(node.position?.x) || !Number.isFinite(node.position?.y)) throw new Error('画布节点编号、坐标或内容无效');
    nodes.set(node.id, node);
  }
  for (const node of canvas.nodes) {
    const seen = new Set([node.id]); let parent = node.parentId;
    while (parent) {
      if (seen.has(parent) || nodes.get(parent)?.data.kind !== 'group') throw new Error('分组父级不存在或形成循环');
      seen.add(parent); parent = nodes.get(parent).parentId;
    }
  }
  for (const edge of canvas.edges) {
    if (typeof edge.id !== 'string' || edges.has(edge.id) || edge.source === edge.target) throw new Error('连线重复或连接自身');
    if ((!nodes.has(edge.source) || !nodes.has(edge.target)) && !inheritedDangling.has(stableJson(edge))) throw new Error('连线端点不存在');
    edges.add(edge.id);
  }
  return canvas;
}
