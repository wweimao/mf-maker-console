import { archivedMediaUrl } from './local-agent';
import { callMakerApi } from './mf-maker-canvas-bridge';
import { normalizeAssetUrl } from './asset-url';
import type { UpscaleMetadata } from './video-upscale';

export async function probeVideoMetadata(projectId: string, assetId: string): Promise<UpscaleMetadata> {
  const local = await archivedMediaUrl(projectId, assetId);
  const url = local || normalizeAssetUrl((await callMakerApi<{ url: string }>(`/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}/url`)).url);
  if (!url) throw new Error('源视频地址读取失败');
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    const finish = (error?: Error) => {
      const metadata = { assetId, width: video.videoWidth, height: video.videoHeight, duration: Number.isFinite(video.duration) ? video.duration : 0 };
      window.clearTimeout(timer); video.onloadedmetadata = null; video.onerror = null;
      video.removeAttribute('src'); video.load();
      if (error) reject(error); else if (metadata.width < 2 || metadata.height < 2) reject(new Error('源视频没有有效尺寸')); else resolve(metadata);
    };
    const timer = window.setTimeout(() => finish(new Error('源视频尺寸读取超时，请检查素材是否可用')), 30000);
    video.preload = 'metadata'; video.muted = true;
    video.onloadedmetadata = () => finish();
    video.onerror = () => finish(new Error('源视频尺寸读取失败，请检查素材地址或 MinIO 副本'));
    video.src = url; video.load();
  });
}
