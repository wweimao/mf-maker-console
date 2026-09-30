import { localApi } from './local-agent';

type ExportStatus = { id: string; state: string; done: number; total: number; errors: string[] };

export async function downloadSelectionZip(projectId: string, assets: Array<{ id: string; name: string }>, title: string, progress: (message: string) => void) {
  const endpoint = `/projects/${encodeURIComponent(projectId)}/exports`;
  let task = await localApi<ExportStatus>(endpoint, { method: 'POST', body: JSON.stringify({ assets }) });
  const deadline = Date.now() + 60 * 60 * 1000;
  while (task.state === 'preparing') {
    progress(`正在准备 ZIP · ${task.done} / ${task.total} 项`);
    if (Date.now() > deadline) throw new Error('素材准备耗时过长，请稍后重新打包。');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    task = await localApi<ExportStatus>(`${endpoint}/${task.id}`);
  }
  if (task.state !== 'ready') throw new Error(`打包未完成：${task.errors.join('；')}`);
  const safe = Array.from(title, (char) => char.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(char) ? '_' : char).join('').replace(/^[. ]+|[. ]+$/g, '').slice(0, 70) || '画布素材';
  const filename = `${safe}-${new Date().toISOString().replace(/[:.]/g, '-')}-${task.id.slice(0, 8)}.zip`;
  const url = `/local-api${endpoint}/${task.id}/file?name=${encodeURIComponent(filename)}`;
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  try { link.click(); } finally { link.remove(); }
  return { filename, count: task.total };
}
