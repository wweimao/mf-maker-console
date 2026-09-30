import type { Asset, AssetType, BrowseAssetsResponse } from './mf-maker-api';

type PageReader = (path: string) => Promise<BrowseAssetsResponse>;
type LoadOptions = { isCurrent?: () => boolean; onProgress?: (assets: Asset[]) => void };
const mediaTypes = ['image', 'video', 'audio'] as const;

/** Follow each media type's cursor to exhaustion; keep successfully loaded pages on failure. */
export async function loadProjectLibrary(projectId: string, readPage: PageReader, options: LoadOptions = {}) {
  const buckets = mediaTypes.map(() => new Map<string, Asset>());
  const combined = () => [...new Map(buckets.flatMap((bucket) => [...bucket.entries()])).values()];
  const isCurrent = options.isCurrent || (() => true);
  const results = await Promise.allSettled(mediaTypes.map(async (type, index) => {
    let cursor: string | undefined;
    const seenCursors = new Set<string>();
    do {
      if (!isCurrent()) return;
      const params = new URLSearchParams({ limit: '60', type, libraryOnly: 'true' });
      if (cursor) params.set('cursor', cursor);
      const page = await readPage(`/projects/${encodeURIComponent(projectId)}/assets/browse?${params}`);
      if (!isCurrent()) return;
      if (!Array.isArray(page.items)) throw new Error('素材列表返回格式异常');
      for (const asset of page.items) {
        if (asset.projectId !== projectId) throw new Error('素材项目归属不一致');
        buckets[index].set(asset.id, asset);
      }
      options.onProgress?.(combined());
      cursor = page.nextCursor || undefined;
      if (cursor && seenCursors.has(cursor)) throw new Error('素材分页游标重复，请刷新重试');
      if (cursor) seenCursors.add(cursor);
    } while (cursor);
  }));
  return {
    assets: combined(),
    errors: results.flatMap((result, index) => result.status === 'rejected'
      ? [`${{ image: '图片', video: '视频', audio: '音频' }[mediaTypes[index]]}：${result.reason instanceof Error ? result.reason.message : '读取失败'}`] : []),
  };
}

/** A partial background refresh must not make previously loaded media disappear. */
export function refreshedLibraryAssets(current: Asset[], loaded: Asset[], errors: string[], hadExisting: boolean): Asset[] {
  if (!errors.length || !hadExisting) return loaded;
  const merged = new Map(current.map((asset) => [asset.id, asset]));
  for (const asset of loaded) merged.set(asset.id, asset);
  return [...merged.values()];
}

export type LibraryFilter = { query: string; type: AssetType | 'all'; tag: string; untagged: boolean };

export function filterLibraryAssets(assets: Asset[], filter: LibraryFilter) {
  const terms = filter.query.trim().toLocaleLowerCase().split(/[\s,，]+/).map((term) => term.replace(/^#/, '')).filter(Boolean);
  return assets.filter((asset) => {
    if (filter.type !== 'all' && asset.type !== filter.type) return false;
    const tags = asset.tags || [];
    if (filter.untagged && tags.length) return false;
    if (filter.tag && !tags.includes(filter.tag)) return false;
    const searchable = `${asset.name || ''} ${tags.join(' ')}`.toLocaleLowerCase();
    return terms.every((term) => searchable.includes(term));
  });
}

export function libraryTags(assets: Asset[], type: AssetType | 'all') {
  const counts = new Map<string, number>();
  for (const asset of assets) {
    if (type !== 'all' && asset.type !== type) continue;
    for (const tag of new Set(asset.tags || [])) if (tag) counts.set(tag, (counts.get(tag) || 0) + 1);
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b, 'zh-CN'));
}
