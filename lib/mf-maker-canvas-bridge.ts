import { publicGenerationError, publicErrorFields } from './generation-errors.mjs';

type BridgeRequest = {
  action: 'ping' | 'api' | 'upload' | 'download';
  path?: string;
  init?: { method?: string; body?: string; headers?: Record<string, string> };
  payload?: { projectId: string; assetId: string; name: string } | {
    projectId: string;
    name: string;
    type: string;
    base64: string;
    tags?: string;
  };
};

type BridgeResponse<T> = {
  source: 'mf-maker-canvas';
  direction: 'response';
  requestId: string;
  ok: boolean;
  data?: T;
  error?: string | null;
};

export function requestMakerBridge<T>(request: BridgeRequest, timeoutMs = 1600): Promise<T> {
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const timer = window.setTimeout(() => {
      window.removeEventListener('message', onMessage);
      reject(new Error(request.action === 'ping'
        ? '画布未收到 Chrome 扩展响应。请在安装扩展的 Chrome 中打开 http://localhost:3000/；若侧栏已连接，请重新加载扩展并刷新画布，确认扩展允许访问此网站。'
        : '公司网站请求超时，请检查登录状态后重试。'));
    }, timeoutMs);

    function onMessage(event: MessageEvent<BridgeResponse<T>>) {
      const response = event.data;
      if (event.source !== window || event.origin !== window.location.origin || response?.source !== 'mf-maker-canvas' || response.direction !== 'response' || response.requestId !== requestId) return;
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      if (response.ok) resolve(publicErrorFields(response.data) as T);
      else reject(new Error(publicGenerationError(response.error || 'MF-Maker 请求失败')));
    }

    window.addEventListener('message', onMessage);
    window.postMessage({ source: 'mf-maker-canvas', direction: 'request', requestId, ...request }, window.origin);
  });
}

export function pingMakerBridge() {
  if (window.location.origin !== 'http://localhost:3000') return Promise.reject(new Error('扩展目前只连接 http://localhost:3000/，请在同一个 Chrome 浏览器中使用该地址打开画布。'));
  return requestMakerBridge<{ connected: true }>({ action: 'ping' }, 6000);
}

export function callMakerApi<T>(path: string, init?: BridgeRequest['init']) {
  return requestMakerBridge<T>({ action: 'api', path, init }, 15000);
}

export async function downloadMakerAsset(projectId: string, assetId: string, name: string) {
  try {
    return await requestMakerBridge<{ downloadId: number }>({ action: 'download', payload: { projectId, assetId, name } }, 60000);
  } catch (error) {
    if (error instanceof Error && /不支持的画布操作/.test(error.message)) throw new Error('批量下载需要在 Chrome 扩展管理中重新加载影流控制台插件，再刷新画布');
    throw error;
  }
}

export async function uploadMakerAsset<T>(projectId: string, file: File, tags = '') {
  if (file.size > 20 * 1024 * 1024) throw new Error('单个素材暂限 20 MB');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return requestMakerBridge<T>({
    action: 'upload',
    payload: {
      projectId,
      name: file.name,
      type: file.type || 'application/octet-stream',
      base64: btoa(binary),
      tags,
    },
  }, 120000);
}
