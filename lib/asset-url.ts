export const makerOrigin = 'http://192.168.100.16:3000';

export function normalizeAssetUrl(value?: string) {
  if (!value?.trim()) return '';
  if (/^\/local-api\/projects\/[\w-]+\/media\/[\w-]+\/file$/.test(value)) return value;
  try {
    const url = new URL(value, `${makerOrigin}/`);
    return ['http:', 'https:', 'blob:', 'data:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
}

/** Coalesce thumbnail/node requests; keep projects isolated and limit bridge traffic. */
export function createAssetUrlResolver(read: (path: string) => Promise<{ url: string }>, now = Date.now) {
  const cache = new Map<string, { url: string; expires: number }>();
  const pending = new Map<string, Promise<string>>();
  const queue: Array<() => void> = [];
  let active = 0;
  return function resolve(projectId: string, assetId: string, force = false): Promise<string> {
    if (!projectId || !assetId) return Promise.reject(new Error('素材缺少项目或编号，请从素材库重新添加'));
    const key = JSON.stringify([projectId, assetId]);
    const existing = pending.get(key);
    if (existing) return existing;
    const cached = cache.get(key);
    if (!force && cached && cached.expires > now()) return Promise.resolve(cached.url);
    const request = new Promise<string>((resolveRequest, reject) => {
      const start = async () => {
        active += 1;
        try {
          const response = await read(`/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}/url`);
          const url = normalizeAssetUrl(response?.url);
          if (!url || !/^https?:/.test(url)) throw new Error('平台没有返回可用的素材地址');
          cache.set(key, { url, expires: now() + 60_000 });
          if (cache.size > 1000) cache.delete(cache.keys().next().value!);
          resolveRequest(url);
        } catch (error) { reject(error); }
        finally { active -= 1; queue.shift()?.(); }
      };
      if (active < 4) void start(); else queue.push(() => void start());
    }).finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  };
}
