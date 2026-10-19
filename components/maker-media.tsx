'use client';
/* eslint-disable @next/next/no-img-element */
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { ImgHTMLAttributes } from 'react';
import { callMakerApi } from '@/lib/mf-maker-canvas-bridge';
import { createAssetUrlResolver, normalizeAssetUrl } from '@/lib/asset-url';
import { archivedMediaUrl } from '@/lib/local-agent';
import { useVisibleMedia } from './visible-media';

export const MediaConnectionContext = createContext(false);
const resolveUrl = createAssetUrlResolver((path) => callMakerApi<{ url: string }>(path));

export function useMakerMedia(projectId?: string, assetId?: string, originalUrl?: string, refreshOnMount = false, enabled = true, previewSize = 384) {
  const connected = useContext(MediaConnectionContext);
  const [url, setUrl] = useState(() => normalizeAssetUrl(originalUrl));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [previewFailed, setPreviewFailed] = useState('');
  const control = useRef({ epoch: 0, busy: false, attempts: 0 });

  async function refresh(force = true) {
    if (!enabled) return;
    const state = control.current;
    if (state.busy) return;
    if (!projectId || !assetId) { setError('素材编号缺失，请从素材库重新添加'); return; }
    const epoch = state.epoch;
    state.busy = true;
    state.attempts += 1;
    setLoading(true);
    setError('');
    try {
      const local = await archivedMediaUrl(projectId, assetId);
      if (control.current.epoch !== epoch) return;
      if (local) { setUrl(local); setVersion((current) => current + 1); return; }
      if (!connected) {
        const fallback = normalizeAssetUrl(originalUrl);
        if (fallback) { setUrl(fallback); return; }
        throw new Error('素材尚未归档，请保持公司网站已登录，并启用本地连接插件');
      }
      const fresh = await resolveUrl(projectId, assetId, force);
      if (control.current.epoch !== epoch) return;
      setUrl(fresh);
      setVersion((current) => current + 1);
    } catch (reason) {
      if (control.current.epoch === epoch) setError(reason instanceof Error ? reason.message : '素材地址读取失败');
    } finally {
      if (control.current.epoch === epoch) { state.busy = false; setLoading(false); }
    }
  }

  useEffect(() => {
    control.current = { epoch: control.current.epoch + 1, busy: false, attempts: 0 };
    if (!enabled) return;
    const timer = window.setTimeout(() => {
      setUrl(normalizeAssetUrl(originalUrl));
      setError('');
      setLoading(false);
      if (projectId && assetId && (refreshOnMount || !originalUrl)) void refresh(false);
    }, 0);
    return () => { window.clearTimeout(timer); control.current.epoch += 1; };
    // The input identity owns this lifecycle, not the per-render refresh function.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, assetId, originalUrl, connected, refreshOnMount, enabled]);

  function onError() {
    if (control.current.busy) return;
    if (control.current.attempts < 2 && assetId && projectId) void refresh();
    else setError(connected ? '素材暂时无法加载，请重试或在公司网站查看素材是否仍可用' : '请保持公司网站已登录，并启用本地连接插件');
  }
  const preview = url.startsWith('/local-api/projects/') && url.endsWith('/file') ? `${url.slice(0, -4)}preview?size=${previewSize}` : '';
  const previewUrl = preview && previewFailed !== preview ? preview : '';
  return { url: enabled ? url : '', previewUrl: enabled ? previewUrl : '', loading: enabled && loading, error: enabled ? error : '', version, onError, onPreviewError: () => { if (previewUrl) setPreviewFailed(previewUrl); else onError(); }, retry: () => { control.current.attempts = 0; setPreviewFailed(''); void refresh(); } };
}

export function MakerImage({ projectId, assetId, src, alt = '', className, ...props }: Omit<ImgHTMLAttributes<HTMLImageElement>, 'onError'> & { projectId?: string; assetId?: string }) {
  const { active, ref } = useVisibleMedia<HTMLElement>();
  const media = useMakerMedia(projectId, assetId, typeof src === 'string' ? src : undefined, true, active);
  if (media.error || media.loading || !media.url) return <span ref={ref} className={`media-thumbnail-placeholder ${className ?? ''}`} title={media.error || '正在读取图片'}>{media.error ? '图片暂不可用' : active ? '读取中…' : ''}</span>;
  return <img {...props} ref={ref} key={media.version} src={media.previewUrl || media.url} alt={alt} className={className} decoding="async" loading="lazy" onError={media.onPreviewError} />;
}

export function LibraryVideo({ src, className }: { src: string; className?: string }) {
  const { active, ref } = useVisibleMedia<HTMLDivElement>();
  return <div ref={ref} className={className}>{active ? <video className="h-full w-full object-cover" src={src} muted preload="metadata" /> : <span className="grid h-full place-items-center text-xs text-slate-400">视频</span>}</div>;
}
