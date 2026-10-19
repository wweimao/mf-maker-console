import type { AgentCanvas } from './agent-canvas';
import { getNodeInputs } from './canvas-graph.ts';
import type { UpscaleMetadata } from './video-upscale';

/** Runtime-only metadata: never let an Agent supply fabricated source dimensions. */
export async function hydrateAgentUpscale(canvas: AgentCanvas, nodeId: string, probe: (projectId: string, assetId: string) => Promise<UpscaleMetadata>): Promise<AgentCanvas> {
  const node = canvas.nodes.find(n => n.id === nodeId);
  if (node?.data.kind !== 'videoUpscale') return canvas;
  const sources = canvas.edges.filter(e => e.target === nodeId).map(e => canvas.nodes.find(n => n.id === e.source));
  if (sources.some(n => !n || n.data.projectId !== canvas.projectId || n.data.mediaDeleted || n.data.agentPending || n.data.status === 'running')) throw new Error('上游视频已删除、仍在生成或属于其他项目');
  const videos = getNodeInputs(nodeId, canvas.nodes, canvas.edges, canvas.projectId).assets.filter(a => a.type === 'video');
  if (videos.length !== 1 || videos[0].projectId !== canvas.projectId) throw new Error('视频超分需要连接且只连接一个同项目源视频');
  const metadata = await probe(canvas.projectId, videos[0].id);
  if (metadata.assetId !== videos[0].id || !Number.isFinite(metadata.width) || !Number.isFinite(metadata.height) || metadata.width < 2 || metadata.height < 2) throw new Error('源视频尺寸读取失败，不能提交超分');
  return { ...canvas, nodes: canvas.nodes.map(n => n.id === nodeId ? { ...n, data: { ...n.data, upscaleSourceMetadata: metadata } } : n) };
}
