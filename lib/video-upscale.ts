import type { AgentCanvas } from './agent-canvas';
import { getNodeInputs } from './canvas-graph.ts';

// Verified against the company's video-super-resolution form on 2026-09-28.
export const upscaleRatios = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];
export const upscaleModels = ['mediakit:enhance-video-generative', 'mediakit:enhance-video', 'mediakit:enhance-video-professional'];
export const upscaleScenes = [['common', '通用'], ['ugc', 'UGC 短视频'], ['short_series', '短剧'], ['aigc', 'AIGC'], ['old_film', '老片修复']];
export type UpscaleMetadata = { assetId: string; width: number; height: number; duration: number };
const even = (n: number) => Math.round(n / 2) * 2;
const floorEven = (n: number) => Math.floor(n / 2) * 2;
function requireValue(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
function stringValue(value: unknown, fallback: string) { if (value === undefined || value === '') return fallback; requireValue(typeof value === 'string', '视频超分参数格式无效'); return value; }
function percent(value: unknown, fallback: number) {
  const n = Number(value ?? fallback);
  requireValue(Number.isFinite(n) && n >= 0 && n <= 100, '裁切位置或缩放参数无效');
  return n / 100;
}
export function upscaleGeometry(data: Record<string, unknown>, meta: UpscaleMetadata) {
  requireValue(Number.isFinite(meta.width) && Number.isFinite(meta.height) && meta.width >= 2 && meta.height >= 2, '等待源视频尺寸读取完成');
  const resolution = stringValue(data.resolution, '480p');
  requireValue(['480p', '720p'].includes(resolution), '裁切分辨率须为 480p 或 720p');
  const ratio = !data.ratio || data.ratio === 'source' ? upscaleRatios.reduce((best, value) => {
    const aspect = (s: string) => { const [w, h] = s.split(':').map(Number); return w / h; };
    return Math.abs(aspect(value) - meta.width / meta.height) < Math.abs(aspect(best) - meta.width / meta.height) ? value : best;
  }) : stringValue(data.ratio, '16:9');
  requireValue(upscaleRatios.includes(ratio), '裁切比例无效');
  const [rw, rh] = ratio.split(':').map(Number); const short = resolution === '480p' ? 480 : 720;
  const width = rw >= rh ? even(short * rw / rh) : short;
  const height = rw >= rh ? short : even(short * rh / rw);
  requireValue(width <= meta.width && height <= meta.height, '源视频尺寸小于裁切范围，请改用 480p 或调整比例');
  const fit = Math.max(width / meta.width, height / meta.height);
  const sourceScale = fit + (1 - fit) * percent(data.upscaleZoom, 0);
  const workingWidth = even(meta.width * sourceScale); const workingHeight = even(meta.height * sourceScale);
  const crop = { x: floorEven((workingWidth - width) * percent(data.cropX, 50)), y: floorEven((workingHeight - height) * percent(data.cropY, 50)), width, height };
  return { resolution, ratio, sourceScale, crop, workingWidth, workingHeight };
}
export function buildUpscaleRequest(canvas: AgentCanvas, nodeId: string) {
  const node = canvas.nodes.find((n) => n.id === nodeId);
  requireValue(node?.data.kind === 'videoUpscale' && node.data.projectId === canvas.projectId, '视频超分节点项目不一致');
  const sources = canvas.edges.filter((e) => e.target === nodeId).map((e) => canvas.nodes.find((n) => n.id === e.source));
  requireValue(!sources.some((n) => n?.data.mediaDeleted || n?.data.agentPending || n?.data.status === 'running' || n?.data.projectId !== canvas.projectId), '上游视频已删除、仍在生成或属于其他项目');
  const videos = getNodeInputs(nodeId, canvas.nodes, canvas.edges, canvas.projectId).assets.filter((a) => a.type === 'video');
  requireValue(videos.length === 1, '视频超分需要连接且只连接一个源视频');
  const source = videos[0]; const meta = node.data.upscaleSourceMetadata as UpscaleMetadata | undefined;
  requireValue(meta?.assetId === source.id, '等待当前源视频尺寸读取完成');
  const { resolution, ratio, sourceScale, crop } = upscaleGeometry(node.data, meta);
  const model = stringValue(node.data.model, upscaleModels[0]);
  requireValue(upscaleModels.includes(model), '当前视频超分模型尚未适配');
  const outputResolution = stringValue(node.data.outputResolution, resolution === '480p' ? '720p' : '1080p');
  requireValue((resolution === '480p' ? ['720p', '1080p'] : ['1080p']).includes(outputResolution), '超分输出分辨率与裁切分辨率不匹配');
  const outputFps = Number(node.data.outputFps ?? 30); const outputBitrate = stringValue(node.data.outputBitrate, 'medium');
  requireValue(Number.isInteger(outputFps) && outputFps >= 30 && outputFps <= 60, '超分帧率须在 30–60 FPS 之间');
  requireValue(['low', 'medium', 'high'].includes(outputBitrate), '超分码率无效');
  const parameters: Record<string, unknown> = { sourceVideoAssetId: source.id, crop, sourceScale, resolution, ratio, outputResolution, outputFps, outputBitrate };
  if (model !== upscaleModels[0]) {
    const enhanceStyle = stringValue(node.data.enhanceStyle, 'hd');
    requireValue(['hd', 'natural'].includes(enhanceStyle), '增强风格无效'); parameters.enhanceStyle = enhanceStyle;
    if (model === upscaleModels[1]) {
      const scene = stringValue(node.data.scene, 'common'); requireValue(upscaleScenes.some(([value]) => value === scene), '增强场景无效'); parameters.scene = scene;
    } else {
      const bitDepth = Number(node.data.bitDepth ?? 8); requireValue([8, 10, 12].includes(bitDepth), '输出色深无效'); parameters.bitDepth = bitDepth;
    }
  }
  return { type: 'video_super_resolution' as const, prompt: '', model, sourceAssetId: source.id, parameters };
}
