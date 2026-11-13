let renewingSession: Promise<void> | undefined;
export async function localApi<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const request = () => fetch(`/local-api${path}`, { ...init, headers, signal: init?.signal ?? AbortSignal.timeout(20000) });
  let response = await request();
  // The local gateway rotates its browser cookie on restart. A rejected 401
  // has not executed a command; renew through the normal HTML route once.
  if (response.status === 401) {
    renewingSession ??= fetch('/', { headers: { Accept: 'text/html' }, cache: 'no-store', signal: AbortSignal.timeout(10000) }).then(async (r) => { await r.body?.cancel(); if (!r.ok) throw new Error('本地画布服务尚未就绪'); }).finally(() => { renewingSession = undefined; });
    await renewingSession;
    response = await request();
  }
  if (!response.ok) {
    const detail = await response.json().catch(() => null) as { error?: string; conflicts?: unknown[] } | null;
    throw Object.assign(new Error(detail?.error || '本地存储服务不可用；请确认 Docker 已启动，必要时刷新页面'), { status: response.status, conflicts: detail?.conflicts });
  }
  return response.json() as Promise<T>;
}

export function queueLocalArchive(projectId: string, assetId: string) {
  return localApi(`/projects/${encodeURIComponent(projectId)}/archive`, { method: 'POST', body: JSON.stringify({ assetId }) });
}

export async function archivedMediaUrl(projectId: string, assetId: string) {
  try {
    const result = await localApi<{ localUrl?: string }>(`/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(assetId)}/info`);
    return result.localUrl;
  } catch { return undefined; }
}
