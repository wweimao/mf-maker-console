import { createHash, randomUUID } from 'node:crypto';

export function check(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}
export function identifier(value) {
  check(typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value), '无效的项目、素材或任务编号');
  return value;
}
export function fingerprint(value) {
  const sort = (v) => Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v;
  return createHash('sha256').update(JSON.stringify(sort(value))).digest('hex');
}
export function validateCanvas(projectId, canvas) {
  identifier(projectId);
  check(canvas?.projectId === projectId && Array.isArray(canvas.nodes) && Array.isArray(canvas.edges), '画布数据或项目归属不正确');
  check(canvas.nodes.length <= 10000 && canvas.edges.length <= 30000, '画布超出保存上限');
  for (const node of canvas.nodes) {
    check(node.data && (!node.data.projectId || node.data.projectId === projectId), '画布含其他项目节点');
    for (const asset of node.data.assets || []) check(asset.projectId === projectId, '画布含其他项目素材');
  }
  return canvas;
}
export async function validateGeneration(type, input, read) {
  check(['image', 'video', 'video_super_resolution'].includes(type), '任务类型错误');
  const projectId = identifier(input.projectId);
  identifier(input.requestId);
  check(input.confirmPaid === true, '生成会按该项目计费，必须显式设置 confirmPaid: true');
  check(typeof input.prompt === 'string' && (type === 'video_super_resolution' ? input.prompt === '' : input.prompt.trim().length > 0 && input.prompt.length <= 50000), '提示词不能为空或过长；视频超分不使用提示词');
  const projects = await read('/projects');
  check(Array.isArray(projects) && projects.some((p) => p.id === projectId), '当前登录账号无此项目权限', 403);
  const models = await read('/generation/models');
  const model = models?.[type === 'video_super_resolution' ? 'videoSuperResolution' : type]?.find((m) => m.id === input.model);
  check(model, '所选模型未开放，请先读取 models');
  if (type === 'video_super_resolution') return validateUpscaleGeneration(input, model, read);
  check(!model.promptMaxLength || input.prompt.length <= model.promptMaxLength, '提示词超过所选模型长度上限');
  const p = { ...input.parameters };
  const common = ['resolution', 'ratio', 'referenceImageAssetIds'];
  const allowed = type === 'image' ? [...common, 'quality'] : [...common, 'videoMode', 'duration', 'generateAudio', 'firstFrameAssetId', 'lastFrameAssetId', 'referenceVideoAssetIds', 'referenceAudioAssetIds'];
  check(Object.keys(p).every((key) => allowed.includes(key)), '包含未支持的生成参数');
  p.resolution ??= type === 'image' ? model.defaultSizeOption || model.sizeOptions?.[0] : model.resolutionOptions?.[0];
  p.ratio ??= model.ratioOptions?.[0];
  const resolutions = type === 'image' ? model.sizeOptions : model.resolutionOptions;
  check(typeof p.resolution === 'string' && (!resolutions?.length || resolutions.includes(p.resolution)), '分辨率不在模型支持范围');
  check(typeof p.ratio === 'string' && (!model.ratioOptions?.length || model.ratioOptions.includes(p.ratio)), '比例不在模型支持范围');
  if (type === 'image') { p.quality ??= 'high'; check(['low', 'medium', 'high'].includes(p.quality), '图片质量无效'); }
  else {
    p.videoMode ??= 'text_to_video'; p.duration ??= model.durationRange?.default ?? 5; p.generateAudio ??= model.generateAudioDefault ?? true;
    check(['text_to_video', 'first_frame', 'first_last_frame', 'multimodal'].includes(p.videoMode), '视频模式无效');
    check(!model.videoModes?.length || model.videoModes.includes(p.videoMode), '所选模型不支持此视频模式');
    check(p.ratio !== 'adaptive' || !model.adaptiveRatioModes?.length || model.adaptiveRatioModes.includes(p.videoMode), '此视频模式不支持自适应比例');
    check(Number.isInteger(p.duration) && p.duration >= (model.durationRange?.min ?? 4) && p.duration <= (model.durationRange?.max ?? 15), '时长不在模型支持范围');
    check(typeof p.generateAudio === 'boolean', 'generateAudio 必须为布尔值');
    if (['first_frame', 'first_last_frame'].includes(p.videoMode)) check(p.firstFrameAssetId, '缺少首帧素材');
    if (p.videoMode === 'first_last_frame') check(p.lastFrameAssetId, '缺少尾帧素材');
    check(!p.firstFrameAssetId || ['first_frame', 'first_last_frame'].includes(p.videoMode), '当前模式不使用首帧');
    check(!p.lastFrameAssetId || p.videoMode === 'first_last_frame', '当前模式不使用尾帧');
  }
  const refs = { image: [], video: [], audio: [] };
  for (const [key, mediaType] of [['referenceImageAssetIds', 'image'], ['referenceVideoAssetIds', 'video'], ['referenceAudioAssetIds', 'audio']]) {
    const ids = p[key] ?? [];
    check(Array.isArray(ids) && ids.length <= 32 && new Set(ids).size === ids.length, '参考素材数量或格式错误');
    if (type === 'video' && p.videoMode !== 'multimodal') check(!ids.length, '此视频模式不使用多模态参考列表');
    refs[mediaType].push(...ids);
    const limit = type === 'image' ? model.referenceImages?.maxCount : model.videoReferenceLimits?.[`${mediaType}s`];
    check(limit === undefined || ids.length <= limit, '参考素材数量超过当前模型限制');
  }
  if (p.firstFrameAssetId) refs.image.push(p.firstFrameAssetId);
  if (p.lastFrameAssetId) refs.image.push(p.lastFrameAssetId);
  if (p.videoMode === 'multimodal') check(Object.values(refs).some((ids) => ids.length), '全能参考模式缺少参考素材');
  for (const [mediaType, ids] of Object.entries(refs)) for (const id of ids) {
    identifier(id);
    const asset = await read(`/projects/${projectId}/assets/${id}`);
    check(asset?.id === id && asset.projectId === projectId && asset.type === mediaType, '参考素材不存在、类型不匹配或属于其他项目');
  }
  for (const match of input.prompt.matchAll(/@(图片|视频|音频)(\d+)/g)) {
    const mediaType = { 图片: 'image', 视频: 'video', 音频: 'audio' }[match[1]];
    check(Number(match[2]) >= 1 && Number(match[2]) <= refs[mediaType].length, `${match[0]} 没有对应的参考素材`);
  }
  return { type, prompt: input.prompt, model: model.id, parameters: p };
}

async function validateUpscaleGeneration(input, model, read) {
  const p = { ...input.parameters };
  const modelIds = ['mediakit:enhance-video-generative', 'mediakit:enhance-video', 'mediakit:enhance-video-professional'];
  check(modelIds.includes(model.id), '当前视频超分模型尚未适配');
  const allowed = ['sourceVideoAssetId', 'crop', 'sourceScale', 'resolution', 'ratio', 'outputResolution', 'outputFps', 'outputBitrate', ...(model.id === modelIds[1] ? ['enhanceStyle', 'scene'] : model.id === modelIds[2] ? ['enhanceStyle', 'bitDepth'] : [])];
  check(Object.keys(p).every(key => allowed.includes(key)), '包含未支持的超分参数');
  const sourceAssetId = identifier(input.sourceAssetId);
  check(p.sourceVideoAssetId === sourceAssetId, '视频超分来源编号不一致');
  const asset = await read(`/projects/${input.projectId}/assets/${sourceAssetId}`);
  check(asset?.id === sourceAssetId && asset.projectId === input.projectId && asset.type === 'video', '源视频不存在、类型不匹配或属于其他项目');
  check(['480p', '720p'].includes(p.resolution), '裁切分辨率须为 480p 或 720p');
  check(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'].includes(p.ratio), '裁切比例无效');
  check((p.resolution === '480p' ? ['720p', '1080p'] : ['1080p']).includes(p.outputResolution), '超分输出分辨率与裁切分辨率不匹配');
  check(Number.isInteger(p.outputFps) && p.outputFps >= 30 && p.outputFps <= 60, '超分帧率须在 30–60 FPS 之间');
  check(['low', 'medium', 'high'].includes(p.outputBitrate), '超分码率无效');
  check(typeof p.sourceScale === 'number' && Number.isFinite(p.sourceScale) && p.sourceScale > 0 && p.sourceScale <= 1, '源视频缩放无效');
  const crop = p.crop;
  check(crop && typeof crop === 'object' && !Array.isArray(crop) && Object.keys(crop).length === 4 && ['x', 'y', 'width', 'height'].every(key => Number.isSafeInteger(crop[key]) && crop[key] % 2 === 0 && crop[key] >= (['width', 'height'].includes(key) ? 2 : 0)), '视频裁切须为非负偶数坐标和正偶数尺寸');
  const [rw, rh] = p.ratio.split(':').map(Number); const short = p.resolution === '480p' ? 480 : 720;
  const even = n => Math.round(n / 2) * 2;
  check(crop.width === (rw >= rh ? even(short * rw / rh) : short) && crop.height === (rw >= rh ? short : even(short * rh / rw)), '裁切尺寸与比例、分辨率不一致');
  if (model.id !== modelIds[0]) check(['hd', 'natural'].includes(p.enhanceStyle), '增强风格无效');
  if (model.id === modelIds[1]) check(['common', 'ugc', 'short_series', 'aigc', 'old_film'].includes(p.scene), '增强场景无效');
  if (model.id === modelIds[2]) check([8, 10, 12].includes(p.bitDepth), '输出色深无效');
  return { type: 'video_super_resolution', prompt: '', model: model.id, sourceAssetId, parameters: p };
}

/** Commands are claimed once; even a lost response never replays a paid POST. */
export class BrowserBridge {
  commands = new Map();
  clients = new Map();
  canvasOwners = new Map();
  lastSeen = 0;
  get connected() { return Date.now() - this.lastSeen < 15000; }
  hasUpload() { return [...this.clients.values()].some(c => c.uploads && Date.now() - c.seen < 15000); }
  hasCanvas(projectId) { return [...this.clients.values()].some((c) => (c.projectId === projectId || c.backgroundCanvases) && Date.now() - c.seen < 15000); }
  canvasOwner(projectId, canvasId) {
    const key = JSON.stringify([projectId, canvasId]);
    const rank = (client) => client.projectId === projectId && client.canvasId === canvasId ? 0 : client.projectId === projectId ? 1 : 2;
    const candidates = [...this.clients].filter(([, c]) => Date.now() - c.seen < 15000 && (c.projectId === projectId || c.backgroundCanvases));
    const best = Math.min(...candidates.map(([, c]) => rank(c)));
    const previousId = this.canvasOwners.get(key);
    const previous = candidates.find(([id]) => id === previousId);
    const chosen = previous && rank(previous[1]) === best ? previousId : candidates.find(([, c]) => rank(c) === best)?.[0];
    if (chosen) this.canvasOwners.set(key, chosen);
    else this.canvasOwners.delete(key);
    return chosen;
  }
  request(path, init) {
    check(this.connected, '请在已安装插件的 Chrome 中打开并保持本地画布、公司网站登录页面', 503);
    check(this.commands.size < 80, '浏览器请求队列已满，请稍候', 429);
    const canvasProject = path.startsWith('/local-canvas/') ? path.slice('/local-canvas/'.length) : null;
    const uploadProject = path.startsWith('/local-upload/') ? identifier(path.slice('/local-upload/'.length)) : null;
    const metadataRequest = path.startsWith('/local-metadata/');
    if (metadataRequest) check([...this.clients.values()].some(c => c.metadata && Date.now() - c.seen < 15000), '请刷新画布以启用视频尺寸读取', 409);
    if (uploadProject) check(this.hasUpload(), '请刷新本地画布，以启用 Agent 上传接口', 409);
    const canvasId = canvasProject ? identifier(JSON.parse(init?.body || '{}').canvasId) : null;
    if (canvasProject) check(this.hasCanvas(canvasProject), '请刷新并保持新版 Chrome 本地画布打开，或打开指定项目', 409);
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        this.commands.delete(id);
        reject(Object.assign(new Error(init?.method === 'POST' ? '提交响应丢失，结果未知；请核对后台任务，勿用新 requestId 自动重试' : '浏览器连接超时'), { status: 504, uncertain: true }));
      }, init?.method === 'POST' ? 120000 : 45000);
      this.commands.set(id, { id, path, init, canvasProject, canvasId, uploadProject, metadataRequest, resolve, reject, timer, owner: null });
    });
  }
  poll(clientId, projectId, canvasId = 'default', backgroundCanvases = false, uploads = false, metadata = false) {
    identifier(clientId); this.lastSeen = Date.now();
    if (projectId) { identifier(projectId); identifier(canvasId); this.clients.set(clientId, { projectId, canvasId, backgroundCanvases: backgroundCanvases === true, uploads: uploads === true, metadata: metadata === true, seen: Date.now() }); }
    for (const [id, client] of this.clients) if (Date.now() - client.seen > 120000) this.clients.delete(id);
    for (const [key, owner] of this.canvasOwners) if (!this.clients.has(owner)) this.canvasOwners.delete(key);
    const result = [];
    const capacity = Math.max(0, 4 - [...this.commands.values()].filter((command) => command.owner === clientId).length);
    for (const command of this.commands.values()) if (!command.owner && (!command.metadataRequest || this.clients.get(clientId)?.metadata) && (!command.uploadProject || this.clients.get(clientId)?.uploads) && (!command.canvasProject || this.canvasOwner(command.canvasProject, command.canvasId) === clientId) && result.length < capacity) {
      command.owner = clientId; result.push({ id: command.id, path: command.path, init: command.init });
    }
    return result;
  }
  complete(clientId, result) {
    const command = this.commands.get(result.id);
    if (!command || command.owner !== clientId) return;
    this.commands.delete(result.id); clearTimeout(command.timer);
    if (result.ok) command.resolve(result.data);
    else command.reject(Object.assign(new Error(String(result.error || '公司网站请求失败').slice(0, 2000)), { uncertain: result.uncertain === true }));
  }
}
