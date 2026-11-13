// Binary-only stdout. Authentication stays inside Docker, never copied to the host.
import { readFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { identifier, check } from './core.mjs';

export async function streamDownload(input, output = process.stdout, request = fetch) {
  const { download, timeoutSeconds = 600 } = input;
  check(download && ['asset', 'zip'].includes(download.kind), '下载描述无效');
  const projectId = identifier(download.projectId);
  check(Number.isInteger(timeoutSeconds) && timeoutSeconds >= 10 && timeoutSeconds <= 1800, '下载超时范围为10–1800秒');
  const signal = AbortSignal.timeout(timeoutSeconds * 1000);
  const headers = { Authorization: `Bearer ${readFileSync('/secrets/agent-token', 'utf8').trim()}` };
  const base = `http://127.0.0.1:3000/local-api/projects/${projectId}`;
  let path;
  if (download.kind === 'zip') {
    const id = identifier(download.exportId);
    while (true) {
      const response = await request(`${base}/exports/${id}`, { headers, signal, redirect: 'error' });
      const status = await response.json(); check(response.ok, status.error || '读取打包状态失败');
      if (status.state === 'failed') throw new Error(`打包失败，未下载不完整ZIP：${(status.errors || []).join('；')}`);
      if (status.state === 'ready') break;
      check(status.state === 'preparing', '打包状态无效');
      await new Promise((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(new Error('等待打包超时')); };
        const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 500);
        if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
      });
    }
    path = `${base}/exports/${id}/file`;
  } else path = `${base}/media/${identifier(download.assetId)}/file`;
  const response = await request(path, { headers, signal, redirect: 'error' });
  if (!response.ok) { const detail = await response.json().catch(() => null); throw new Error(detail?.error || `下载读取失败 (${response.status})`); }
  check(response.body, '下载内容为空');
  if (download.kind === 'zip') check(response.headers.get('content-type')?.split(';')[0] === 'application/zip', '返回内容不是ZIP压缩包');
  await pipeline(Readable.fromWeb(response.body), output);
}
if (process.argv[1]?.endsWith('/download-stream.mjs') || process.argv[1]?.endsWith('\\download-stream.mjs')) {
  try {
    let raw = ''; for await (const chunk of process.stdin) { raw += chunk; check(raw.length <= 16000, '下载请求过大'); }
    await streamDownload(JSON.parse(raw));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
