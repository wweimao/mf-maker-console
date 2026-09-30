import { canvasNodePayload, type AgentCanvas } from './agent-canvas.ts';
import { needsJobSync } from './canvas-jobs.ts';
import { buildUpscaleRequest } from './video-upscale.ts';

export const imageTaskCount = (value: unknown) => Math.min(4, Math.max(1, Math.trunc(Number(value) || 1)));
export function batchInputSignature(canvas: AgentCanvas, nodeId: string) {
  const node = canvas.nodes.find((item) => item.id === nodeId);
  if (node?.data.kind === 'videoUpscale') return JSON.stringify({ payload: buildUpscaleRequest(canvas, nodeId), count: 1 });
  const uiCanvas = { ...canvas, nodes: canvas.nodes.map((item) => item.data.kind === 'videoGen' ? { ...item, data: { ...item.data, videoMode: item.data.videoMode || 'first_frame' } } : item) };
  return JSON.stringify({ payload: canvasNodePayload(uiCanvas, nodeId), count: node?.data.kind === 'imageGen' ? imageTaskCount(node.data.batchCount) : 1 });
}
export function planBatchGeneration(canvas: AgentCanvas, selectedIds: string[]) {
  const selected = new Set(selectedIds);
  const generators = canvas.nodes.filter((node) => selected.has(node.id) && ['imageGen', 'videoGen', 'videoUpscale'].includes(node.data.kind));
  const generating = new Set(generators.map((node) => node.id));
  const ids: string[] = []; const skipped: string[] = [];
  const signatures: Record<string, string> = {};
  let images = 0; let videos = 0; let upscales = 0;
  for (const node of generators) {
    try {
      if (node.data.projectId !== canvas.projectId) throw new Error('节点不属于当前项目');
      if (node.data.status === 'running' || node.data.agentPending || needsJobSync({ jobId: node.data.jobId as string | undefined, status: node.data.status as string | undefined, subtitle: node.data.subtitle as string | undefined })) throw new Error('任务仍在执行');
      if (canvas.edges.some((edge) => edge.target === node.id && generating.has(edge.source))) throw new Error('上游也被选中，请先完成上游再生成此节点');
      if (node.data.kind === 'videoUpscale') { signatures[node.id] = batchInputSignature(canvas, node.id); upscales++; ids.push(node.id); continue; }
      const signature = batchInputSignature(canvas, node.id);
      const { payload } = JSON.parse(signature) as { payload: ReturnType<typeof canvasNodePayload> };
      if (!payload.prompt.trim()) throw new Error('缺少提示词');
      const p = payload.parameters;
      if (payload.type === 'video') {
        if (['first_frame', 'first_last_frame'].includes(String(p.videoMode)) && !p.firstFrameAssetId) throw new Error('缺少首帧');
        if (p.videoMode === 'first_last_frame' && !p.lastFrameAssetId) throw new Error('缺少尾帧');
        if (p.videoMode === 'multimodal' && !['referenceImageAssetIds', 'referenceVideoAssetIds', 'referenceAudioAssetIds'].some((key) => (p[key] as string[] | undefined)?.length)) throw new Error('缺少参考素材');
        videos++;
      } else images += imageTaskCount(node.data.batchCount);
      signatures[node.id] = signature;
      ids.push(node.id);
    } catch (error) { skipped.push(`${node.data.title}：${error instanceof Error ? error.message : '暂不可生成'}`); }
  }
  return { ids, images, videos, upscales, total: images + videos + upscales, skipped, signatures };
}
