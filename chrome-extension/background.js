chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

chrome.runtime.onStartup.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

const MF_ORIGIN = 'http://192.168.100.16:3000';

async function findMakerTab() {
  const tabs = await chrome.tabs.query({ url: `${MF_ORIGIN}/*` });
  const tab = tabs.find((item) => item.id && item.url?.startsWith(MF_ORIGIN));
  if (!tab?.id) throw new Error('请先打开并登录 MF-Maker 页面');
  return tab.id;
}

async function requestFromMaker(path, init = {}) {
  const tabId = await findMakerTab();
  const [execution] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: async (requestPath, requestInit) => {
      const response = await fetch(`/api${requestPath}`, {
        ...requestInit,
        credentials: 'include',
        headers: requestInit.body
          ? { 'Content-Type': 'application/json', ...requestInit.headers }
          : requestInit.headers,
      });
      const text = await response.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
      return { ok: response.ok, status: response.status, data };
    },
    args: [path, init],
  });

  const result = execution.result;
  if (!result?.ok) {
    throw new Error(result?.data?.error?.message || result?.data?.message || `请求失败 (${result?.status || 'unknown'})`);
  }
  return result.data;
}

async function uploadToMaker(payload) {
  const tabId = await findMakerTab();
  const [execution] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: async (upload) => {
      const raw = atob(upload.base64);
      const bytes = new Uint8Array(raw.length);
      for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
      const file = new File([bytes], upload.name, { type: upload.type });
      const form = new FormData();
      form.append('file', file, file.name);
      if (upload.tags) form.append('tags', upload.tags);
      const response = await fetch(`/api/projects/${upload.projectId}/assets`, {
        method: 'POST',
        credentials: 'include',
        body: form,
      });
      const text = await response.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
      return { ok: response.ok, status: response.status, data };
    },
    args: [payload],
  });
  const result = execution.result;
  if (!result?.ok) throw new Error(result?.data?.error?.message || result?.data?.message || `上传失败 (${result?.status || 'unknown'})`);
  return result.data;
}

async function downloadFromMaker(payload) {
  if (!payload?.projectId || !payload.assetId) throw new Error('下载素材缺少项目或编号');
  if (!chrome.downloads) throw new Error('请在扩展管理中重新加载影流控制台插件，再刷新画布');
  // Obtain a fresh signed URL inside the existing authenticated company tab.
  const result = await requestFromMaker(`/projects/${encodeURIComponent(payload.projectId)}/assets/${encodeURIComponent(payload.assetId)}/url`);
  const url = new URL(result.url, MF_ORIGIN);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('素材地址不可下载');
  let name = Array.from(String(payload.name || '素材'), (char) => char.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(char) ? '_' : char).join('').replace(/^[. ]+|[. ]+$/g, '').slice(0, 150) || '素材';
  const extension = url.pathname.match(/\.(png|jpe?g|webp|gif|avif|mp4|mov|webm|mp3|wav|m4a|ogg|flac)$/i)?.[0];
  if (extension && !name.toLowerCase().endsWith(extension.toLowerCase())) name += extension;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = `素材-${name}`;
  const downloadId = await chrome.downloads.download({ url: url.href, filename: `影流素材/${name}`, conflictAction: 'uniquify', saveAs: false });
  return { downloadId };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender.tab?.url?.startsWith('http://localhost:3000/')) return false;
  if (message?.type !== 'MF_MAKER_CANVAS_REQUEST') return false;

  const task = message.action === 'ping'
    ? findMakerTab().then(() => ({ connected: true }))
    : message.action === 'api'
      ? requestFromMaker(message.path, message.init)
      : message.action === 'upload'
        ? uploadToMaker(message.payload)
      : message.action === 'download'
        ? downloadFromMaker(message.payload)
      : Promise.reject(new Error('不支持的画布操作'));

  task
    .then((data) => sendResponse({ ok: true, data }))
    .catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }));
  return true;
});
