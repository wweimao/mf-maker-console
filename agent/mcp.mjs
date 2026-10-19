import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { callTool } from './client.mjs';

export function makeServer(call = callTool) {
  const server = new McpServer({ name: 'mf-canvas-local', version: '1.3.0' }, { instructions: '影流节点创作：用户用中文项目名和画布名表达目标，不要求用户提供 ID。先读 projects 实时匹配项目名，再读该项目 canvases 匹配画布名；向用户确认项目+画布后才修改，歧义时停下询问。操作始终传显式 projectId、canvasId、最新 revision 与稳定 requestId，不以用户当前观看的画布为目标。用 canvas_create_node、canvas_connect、canvas_update_node 搭节点，canvas_generate 执行，结果回到原节点。视频超清使用 kind=videoUpscale，连接一个同项目已完成的视频；从 models.videoSuperResolution 选模型，jobs 的任务类型为 video_super_resolution，不使用普通 videoGen 或重新生视频代替超分。只有用户明确要求不使用节点时才直接 generate_image/video。projectId 决定费用归属，confirmPaid=true 仅限已授权生成。unknown 时绝不换 ID 重试。Chrome 必须打开同项目，不能擅自删除用户节点。' });
  const id = z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/);
  const project = { projectId: id.describe('费用、任务及素材归属的公司项目编号') };
  const generation = { ...project, requestId: id.describe('本次逻辑请求的唯一编号，重试必须复用'), confirmPaid: z.literal(true).describe('用户已授权本项目付费生成'), model: z.string(), prompt: z.string().min(1), parameters: z.record(z.unknown()).default({}) };
  const mutation = { ...project, canvasId: id.optional().describe('已确认的目标画布编号，不是用户当前观看的画布'), requestId: id, expectedRevision: z.string().describe('最新 canvas_read 返回的 revision') };
  const fields = { title: z.string().max(200).optional(), prompt: z.string().max(50000).optional(), parameters: z.object({ model: z.string().optional(), resolution: z.string().optional(), ratio: z.string().optional(), quality: z.enum(['low', 'medium', 'high']).optional(), videoMode: z.enum(['text_to_video', 'first_frame', 'first_last_frame', 'multimodal']).optional(), duration: z.number().int().optional(), generateAudio: z.boolean().optional(), outputResolution: z.enum(['720p', '1080p']).optional(), outputFps: z.number().int().min(30).max(60).optional(), outputBitrate: z.enum(['low', 'medium', 'high']).optional(), upscaleZoom: z.number().min(0).max(100).optional(), cropX: z.number().min(0).max(100).optional(), cropY: z.number().min(0).max(100).optional(), enhanceStyle: z.enum(['hd', 'natural']).optional(), scene: z.enum(['common', 'ugc', 'short_series', 'aigc', 'old_film']).optional(), bitDepth: z.union([z.literal(8), z.literal(10), z.literal(12)]).optional() }).strict().optional(), position: z.object({ x: z.number(), y: z.number() }).optional() };
  const definitions = [
    ['status', '查看 MinIO 和浏览器连接状态。', {}],
    ['projects', '读取当前已登录账号可访问项目。', {}],
    ['models', '读取公司当前开放的图片、视频和视频超分模型及参数范围。超分模型位于 videoSuperResolution。', {}],
    ['assets', '按项目、类型和精确标签分页查找素材；返回项的 id 可作为 assetId。使用 nextCursor 读完后再选择，多个同标签候选不可随意取第一项。', { ...project, type: z.enum(['image', 'video', 'audio']).optional(), q: z.string().optional(), tag: z.string().optional(), cursor: z.string().optional() }],
    ['generate_image', '提交一张图片生成；有费用。只接受 resolution/ratio/quality/referenceImageAssetIds 参数。不会自动重试。', generation],
    ['generate_video', '提交一个视频生成；有费用。支持 text_to_video/first_frame/first_last_frame/multimodal 和各类型参考。不会自动重试。', generation],
    ['request_status', '读取本地请求和后台任务状态。unknown 表示提交结果不确定，切勿重新计费。', { ...project, requestId: id }],
    ['jobs', '分页读取公司项目生成任务及失败原因。视频超分用 type=video_super_resolution。', { ...project, type: z.enum(['image', 'video', 'video_super_resolution']), cursor: z.string().optional() }],
    ['archive_asset', '排队将同项目公司图片/视频/音频存为 MinIO 副本，不删除原件。', { ...project, assetId: id }],
    ['archives', '查看项目归档列表、媒体本地地址，以及待归档/失败原因。', project],
    ['canvases', '列出公司项目下的画布及 Agent 当前预设目标。', project],
    ['canvas_set_target', '设置该项目的 Agent 默认目标画布。仅改变 Agent 目标，不切换用户正在看的画布。', { ...project, canvasId: id }],
    ['canvas_get', '读取 MinIO 中指定画布的数据与修订号；省略 canvasId 时读取 Agent 预设目标。', { ...project, canvasId: id.optional() }],
    ['canvas_read', '读取目标画布的节点、连线、参考编号、canvasId 与 revision；省略 canvasId 时读取 Agent 预设目标。', { ...project, canvasId: id.optional() }],
    ['canvas_create_node', '在指定画布新建文本、图片生成、视频生成、视频超分(videoUpscale)或素材节点。不计费。超分连接一个已完成的同项目视频；素材节点需指定同项目 assetId；nodeId 应使用新稳定编号。', { ...mutation, ...fields, nodeId: id, kind: z.enum(['prompt', 'imageGen', 'videoGen', 'videoUpscale', 'assets']), assetId: id.optional() }],
    ['canvas_update_node', '修改节点标题、提示词、参数或位置。参考素材通过连线，不在参数里填 ID。执行中的节点拒绝改写。', { ...mutation, ...fields, nodeId: id }],
    ['canvas_connect', '连接参考/文本/生成结果节点到下游生成节点；顺序决定 @ 编号。disconnect=true 只移除该连线，不删除素材。', { ...mutation, source: id, target: id, disconnect: z.boolean().optional() }],
    ['canvas_generate', '按实时节点参数和连线生成图片、视频或提交视频超分，有费用。超分会只读获取源视频尺寸，计算裁切，不需要提示词。提交前锁定节点，进度/失败/结果更新同一节点，保留布局。', { ...mutation, nodeId: id, confirmPaid: z.literal(true) }],
  ];
  for (const [name, description, inputSchema] of definitions) server.registerTool(name, {
    description, inputSchema, annotations: { readOnlyHint: ['status', 'projects', 'models', 'assets', 'jobs', 'request_status', 'archives', 'canvases', 'canvas_get', 'canvas_read'].includes(name), destructiveHint: false, idempotentHint: true, openWorldHint: !['status', 'archives', 'canvases', 'canvas_get', 'request_status'].includes(name) },
  }, async (input) => {
    try { const result = await call(name, input); return { content: [{ type: 'text', text: JSON.stringify(result) }], ...(['unknown', 'rejected'].includes(result?.state) ? { isError: true } : {}) }; }
    catch (error) { return { isError: true, content: [{ type: 'text', text: error.message }] }; }
  });
  return server;
}
if (process.argv[1]?.endsWith('/mcp.mjs') || process.argv[1]?.endsWith('\\mcp.mjs')) await makeServer().connect(new StdioServerTransport());
