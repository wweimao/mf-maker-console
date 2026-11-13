import { check, identifier } from './core.mjs';
import { collectDownloadAssets } from '../lib/canvas-downloads.ts';
import { selectionWithChildren } from '../lib/canvas-groups.ts';

/** Resolve explicit project/selection to immutable asset IDs; never infer a browser canvas. */
export async function prepareMediaDownload(service, name, input) {
  const projectId = identifier(input.projectId);
  check(input.outputPath === 'host-managed', '下载到本机请通过 scripts/agent.mjs CLI/MCP 启动器调用，并提供 outputPath 绝对文件路径');
  if (name === 'download_asset') {
    const assetId = identifier(input.assetId); const media = await service.ensureArchived(projectId, assetId);
    check(media.projectId === projectId && media.id === assetId, '归档素材归属不匹配');
    const stat = await service.storage.client.statObject(service.storage.bucket, media.objectKey);
    return { state: 'ready_for_download', saved: false, projectId, assetId, assetCount: 1, download: { kind: 'asset', projectId, assetId, expectedBytes: stat.size, mimeType: media.mimeType || 'application/octet-stream' } };
  }
  check(name === 'download_zip', '下载类型无效');
  check(input.assetIds === undefined || Array.isArray(input.assetIds), 'assetIds格式无效');
  const byAssets = Array.isArray(input.assetIds) && input.assetIds.length > 0;
  const byNodes = typeof input.canvasId === 'string';
  check(byAssets !== byNodes && !(byNodes && input.assetIds !== undefined), '批量下载需明确选择 assetIds，或 canvasId + nodeIds，不能混用');
  let items; let canvasRevision;
  if (byAssets) {
    check(!input.nodeIds && input.assetIds.length <= 1000, '一次支持1–1000项素材；按素材下载不能混用nodeIds');
    items = [...new Set(input.assetIds.map(identifier))].map(id => ({ id }));
  } else {
    const canvasId = identifier(input.canvasId);
    check(Array.isArray(input.nodeIds) && input.nodeIds.length > 0 && input.nodeIds.length <= 1000, '按画布下载必须指定1–1000个nodeIds，可指定分组节点以包含成员');
    input.nodeIds.forEach(identifier);
    const saved = await service.getCanvas(projectId, canvasId); check(saved, '目标画布不存在', 404);
    check(!input.expectedRevision || input.expectedRevision === saved.revision, '画布已改变，请重新读取后确认下载范围', 409);
    canvasRevision = saved.revision;
    const selected = input.nodeIds.map(id => { const node = saved.canvas.nodes.find(n => n.id === id); check(node, `下载节点不存在：${id}`, 404); return node; });
    const nodes = selectionWithChildren(saved.canvas.nodes, selected);
    const incomplete = nodes.filter(n => ['imageGen', 'videoGen', 'videoUpscale', 'imageResult', 'videoResult'].includes(n.data.kind) && (!n.data.outputAssetId || n.data.agentPending || ['running', 'waiting', 'failed'].includes(n.data.status) || n.data.mediaDeleted));
    check(!incomplete.length, `选区有未完成、失败或已删除的结果，请缩小下载范围：${incomplete.slice(0, 10).map(n => n.data.title || n.id).join('、')}`, 409);
    items = collectDownloadAssets(nodes.map(n => ({ ...n, data: { ...n.data, projectId: n.data.projectId || projectId } })), projectId);
    check(items.length > 0, '所选节点没有可下载的图片、视频或音频');
  }
  check(service.exports, '打包服务尚未就绪', 503);
  const job = service.exports.create(projectId, items);
  return { state: 'preparing_download', saved: false, projectId, ...(byNodes ? { canvasId: input.canvasId, canvasRevision } : {}), assetCount: items.length, download: { kind: 'zip', projectId, exportId: job.id } };
}
