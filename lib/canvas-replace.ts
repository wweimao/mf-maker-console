import type { Asset } from './mf-maker-api';

type Replaceable = { id: string; data: { kind: string; title: string; projectId?: string; jobId?: string; status?: string; [key: string]: unknown } };

/** Replace the media on the existing node; its identity, position, group and edges stay intact. */
export function replaceNodeMedia<N extends Replaceable>(node: N, asset: Asset, projectId: string): N {
  if (node.data.projectId !== projectId || asset.projectId !== projectId) throw new Error('不能替换为其他项目的素材');
  if (asset.type === 'file') throw new Error('请选择图片、视频或音频');
  if (node.data.status === 'running' || node.data.agentPending || (node.data.jobId && node.data.status === 'waiting')) throw new Error('请等待任务结束后再替换素材');
  if (!['assets', 'imageGen', 'imageResult', 'videoGen', 'videoResult', 'videoUpscale'].includes(node.data.kind)) throw new Error('此节点不支持素材替换');
  const data = { ...node.data, status: 'succeeded', subtitle: `已替换：${asset.name}`, agentRequestId: undefined, agentPending: false, error: undefined, progress: undefined, jobId: undefined, cost: undefined, mediaDeleted: false };
  return { ...node, data: node.data.kind === 'assets'
    ? { ...data, title: asset.name || node.data.title, assets: [asset], outputAssetId: undefined, outputUrl: undefined, outputAssetType: undefined }
    : { ...data, outputAssetId: asset.id, outputUrl: asset.url, outputAssetType: asset.type } } as N;
}
