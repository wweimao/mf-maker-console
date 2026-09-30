'use client';
import type { Asset, GenerationModel } from '@/lib/mf-maker-api';
import { useMakerMedia } from './maker-media';
import { upscaleGeometry, upscaleModels, upscaleRatios, upscaleScenes, type UpscaleMetadata } from '@/lib/video-upscale';

type Props = { nodeId: string; data: Record<string, unknown> & { assets?: Asset[]; availableModels?: GenerationModel[] }; busy?: boolean };
const patch = (nodeId: string, data: Record<string, unknown>) => window.dispatchEvent(new CustomEvent('mf-canvas-patch', { detail: { nodeId, patch: data } }));
const text = (value: unknown, fallback: string) => typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;

export function VideoUpscaleMetadata({ nodeId, data }: Props) {
  const source = data.assets?.filter((a) => a.type === 'video')[0];
  const media = useMakerMedia(source?.projectId, source?.id, source?.url, true);
  const known = data.upscaleSourceMetadata as UpscaleMetadata | undefined;
  if (!source || known?.assetId === source.id) return null;
  return <div className="nodrag nopan text-xs text-slate-300">
    {media.error ? <button type="button" onClick={media.retry}>源视频尺寸读取失败，点击重试</button> : <span>正在读取源视频尺寸…</span>}
    {media.url && <video key={`${source.id}/${media.version}`} className="hidden" src={media.url} preload="metadata" muted onError={media.onError} onLoadedMetadata={(e) => {
      const v = e.currentTarget;
      patch(nodeId, { upscaleSourceMetadata: { assetId: source.id, width: v.videoWidth, height: v.videoHeight, duration: Number.isFinite(v.duration) ? v.duration : 0 } });
    }} />}
  </div>;
}

export function VideoUpscaleControls({ nodeId, data, busy }: Props) {
  const source = data.assets?.filter((a) => a.type === 'video')[0];
  const media = useMakerMedia(source?.projectId, source?.id, source?.url, true);
  const metadata = data.upscaleSourceMetadata as UpscaleMetadata | undefined;
  const model = text(data.model, upscaleModels[0]);
  let geometry: ReturnType<typeof upscaleGeometry> | undefined; let error = '';
  try { if (metadata?.assetId === source?.id && metadata) geometry = upscaleGeometry(data, metadata); }
  catch (e) { error = e instanceof Error ? e.message : '裁切参数无效'; }
  const select = (field: string, label: string, value: string, options: string[][], number = false) => <label className="flex min-w-28 flex-1 flex-col gap-1 text-xs text-slate-300"><span>{label}</span><select aria-label={label} className="h-9 rounded-lg border border-white/15 bg-[#252a32] px-2 text-white" disabled={busy} value={value} onChange={(e) => patch(nodeId, { [field]: number ? Number(e.target.value) : e.target.value, ...(field === 'resolution' && e.target.value === '720p' ? { outputResolution: '1080p' } : {}) })}>{options.map(([key, title]) => <option key={key} value={key}>{title}</option>)}</select></label>;
  const slider = (field: string, label: string, fallback: number, min = 0, max = 100) => <label className="flex min-w-32 flex-1 flex-col gap-1 text-xs text-slate-300"><span>{label} · {Number(data[field] ?? fallback)}</span><input aria-label={label} disabled={busy} type="range" min={min} max={max} step={1} value={Number(data[field] ?? fallback)} onChange={(e) => patch(nodeId, { [field]: Number(e.target.value) })} /></label>;
  return <div className="space-y-3">
    <p className="text-xs text-slate-300">{source ? `源视频：${source.name}` : '从左侧连接一个视频素材或已生成的视频。'}{metadata?.assetId === source?.id && metadata ? ` · ${metadata.width} × ${metadata.height}` : ''}</p>
    {media.url && geometry && <div className="relative mx-auto max-w-64 overflow-hidden rounded-lg bg-black" style={{ aspectRatio: `${geometry.workingWidth}/${geometry.workingHeight}` }}>
      <video className="h-full w-full object-contain" src={media.url} muted preload="metadata" onError={media.onError} />
      <div className="pointer-events-none absolute border-2 border-sky-300" style={{ left: `${100 * geometry.crop.x / geometry.workingWidth}%`, top: `${100 * geometry.crop.y / geometry.workingHeight}%`, width: `${100 * geometry.crop.width / geometry.workingWidth}%`, height: `${100 * geometry.crop.height / geometry.workingHeight}%`, boxShadow: '0 0 0 999px #0007' }} />
    </div>}
    <div className="flex flex-wrap gap-2">
      {select('model', '超分模型', model, (data.availableModels || []).filter((m) => upscaleModels.includes(m.id)).map((m) => [m.id, m.label]))}
      {select('resolution', '裁切分辨率', text(data.resolution, '480p'), [['480p', '480p'], ['720p', '720p']])}
      {select('ratio', '裁切比例', text(data.ratio, 'source'), [['source', '匹配源视频'], ...upscaleRatios.map((r) => [r, r])])}
      {select('outputResolution', '超分清晰度', text(data.outputResolution, '720p'), (data.resolution === '720p' ? ['1080p'] : ['720p', '1080p']).map((r) => [r, r]))}
      {select('outputBitrate', '码率', text(data.outputBitrate, 'medium'), [['low', '低'], ['medium', '中'], ['high', '高']])}
      {model === upscaleModels[1] && select('scene', '增强场景', text(data.scene, 'common'), upscaleScenes)}
      {model !== upscaleModels[0] && select('enhanceStyle', '增强风格', text(data.enhanceStyle, 'hd'), [['hd', '高清'], ['natural', '自然']])}
      {model === upscaleModels[2] && select('bitDepth', '输出色深', text(data.bitDepth, '8'), [['8', '8 bit'], ['10', '10 bit'], ['12', '12 bit']], true)}
    </div>
    <div className="flex flex-wrap gap-3">{slider('outputFps', '输出 FPS', 30, 30, 60)}{slider('upscaleZoom', '裁切放大', 0)}{slider('cropX', '横向位置', 50)}{slider('cropY', '纵向位置', 50)}</div>
    <p className="text-xs text-slate-400">蓝框为保留范围；默认居中匹配源视频。超分费用计入当前项目。</p>
    {error && <p className="text-xs text-rose-300">{error}</p>}
    <button type="button" className="w-full rounded-lg bg-sky-200 py-2 text-sm font-medium text-slate-950 disabled:opacity-40" disabled={busy || !geometry || !(data.availableModels || []).some((m) => m.id === model)} onClick={() => window.dispatchEvent(new CustomEvent('mf-canvas-run', { detail: { nodeId } }))}>{busy ? '超分任务处理中…' : '开始视频超分'}</button>
  </div>;
}
