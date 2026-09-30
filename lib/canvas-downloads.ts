type DownloadNode = { data: { kind: string; title: string; projectId?: string; outputAssetId?: string; assets?: Array<{ id: string; projectId: string; name: string }> } };

/** References are inputs, not outputs: do not download them again for generators. */
export function collectDownloadAssets(nodes: DownloadNode[], projectId: string) {
  const assets = new Map<string, { id: string; name: string }>();
  for (const node of nodes) {
    if (node.data.projectId !== projectId) continue;
    const candidates = node.data.kind === 'assets' ? node.data.assets ?? [] : node.data.outputAssetId ? [{ id: node.data.outputAssetId, name: node.data.title, projectId }] : [];
    for (const asset of candidates) if (asset.projectId === projectId && !assets.has(asset.id)) assets.set(asset.id, { id: asset.id, name: asset.name || '素材' });
  }
  return [...assets.values()];
}
