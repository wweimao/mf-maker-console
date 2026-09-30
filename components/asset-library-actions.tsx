'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Pencil, Plus, Tag, Trash2, X } from 'lucide-react';
import type { Asset } from '@/lib/mf-maker-api';
import { callMakerApi } from '@/lib/mf-maker-canvas-bridge';
import { assetEndpoint, assetManagementError, saveAssetTags } from '@/lib/asset-management';

export function AssetLibraryActions({ asset, x, y, projectId, referenceCount, connected, onClose, onUpdated, onDeleted }: {
  asset: Asset; x: number; y: number; projectId: string; referenceCount: number; connected: boolean;
  onClose: () => void; onUpdated: (asset: Asset) => void; onDeleted: (asset: Asset) => void;
}) {
  const [mode, setMode] = useState<'rename' | 'add' | 'delete' | null>(null);
  const [oldTag, setOldTag] = useState(asset.tags?.[0] || '');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (mode) { dialog.current?.showModal(); return; }
    menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const outside = (event: PointerEvent) => { if (!menu.current?.contains(event.target as Node)) onClose(); };
    const dismiss = () => onClose();
    window.addEventListener('pointerdown', outside);
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', dismiss, true);
    return () => { window.removeEventListener('pointerdown', outside); window.removeEventListener('resize', dismiss); window.removeEventListener('scroll', dismiss, true); };
  }, [mode, onClose]);

  async function submit() {
    if (!mode || inFlight.current || !connected || denied) return;
    inFlight.current = true; setBusy(true); setError('');
    try {
      if (mode === 'delete') {
        await callMakerApi(assetEndpoint(projectId, asset), { method: 'DELETE' });
        onDeleted(asset);
      } else {
        const result = await saveAssetTags(callMakerApi, projectId, asset, mode === 'rename' ? { kind: 'rename', oldTag, name: value } : { kind: 'add', text: value });
        onUpdated(result);
      }
      if (mounted.current) onClose();
    } catch (reason) {
      if (mounted.current) {
        const message = assetManagementError(reason);
        setError(message);
        if (message.includes('没有操作这项素材的权限')) setDenied(true);
      }
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  }

  const title = mode === 'rename' ? '重命名（标签）' : mode === 'add' ? '增加标签' : '删除素材';
  return createPortal(mode ? <dialog ref={dialog} className="asset-action-dialog" aria-labelledby="asset-action-title" onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }} onKeyDown={(event) => { event.stopPropagation(); }}>
    <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <header><h2 id="asset-action-title">{title}</h2><button type="button" disabled={busy} onClick={onClose} aria-label="关闭"><X /></button></header>
      <p className="asset-action-name" title={asset.name}>{asset.name || asset.id}</p>
      {mode === 'delete' ? <div className="asset-delete-warning"><p>将从公司项目素材库中删除此素材，不只是移除画布节点。</p><p>此操作可能无法恢复，并可能影响其他画布或任务的引用。{referenceCount > 0 ? `当前画布有 ${referenceCount} 个节点引用它；这些节点会保留并提示替换素材。` : ''}</p><p>后台将检查当前账号权限，拒绝时不会从本地列表移除。</p></div> : <>
        {mode === 'rename' && <label>选择要改名的标签<select value={oldTag} onChange={(event) => { setOldTag(event.target.value); setValue(event.target.value); }}>{(asset.tags || []).map((tag) => <option key={tag}>{tag}</option>)}</select></label>}
        <label>{mode === 'rename' ? '新标签名称' : '新增标签'}<input autoFocus value={value} onChange={(event) => setValue(event.target.value)} placeholder={mode === 'rename' ? '输入标签名称' : '多个标签用逗号分隔'} disabled={busy} /></label>
        <p className="asset-action-help">{mode === 'rename' ? '仅修改此素材的指定标签，不修改文件名或其他素材。' : '原有标签会保留，重复标签自动合并。'}</p>
        <div className="asset-action-tags">{(asset.tags || []).map((tag) => <span key={tag}>{tag}</span>)}</div>
      </>}
      {error && <p role="alert" className="asset-action-error">{error}</p>}
      <footer><button type="button" disabled={busy} onClick={onClose}>取消</button><button type="submit" disabled={busy || !connected || denied || (mode !== 'delete' && !value.trim())} className={mode === 'delete' ? 'danger' : 'primary'}>{busy ? '处理中…' : mode === 'delete' ? '确认删除此素材' : '保存标签'}</button></footer>
    </form>
  </dialog> : <div ref={menu} role="menu" tabIndex={-1} aria-label="素材操作" className="asset-context-menu" style={{ left: Math.max(8, Math.min(x, window.innerWidth - 294)), top: Math.max(8, Math.min(y, window.innerHeight - 266)) }} onContextMenu={(event) => event.preventDefault()} onKeyDown={(event) => {
    event.stopPropagation();
    if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const buttons = [...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [])];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
    if (event.key === 'Tab') onClose();
  }}>
    <header><strong>素材操作</strong><span>ESC</span></header>
    <p className="asset-menu-name" title={asset.name}>{asset.name || asset.id}</p>
    <button type="button" role="menuitem" className="canvas-menu-action" disabled={!connected || !asset.tags?.length} title={!asset.tags?.length ? '没有标签，请先增加标签' : '修改此素材的标签名称'} onClick={() => { setValue(oldTag); setMode('rename'); }}><Pencil />重命名（标签）</button>
    <button type="button" role="menuitem" className="canvas-menu-action" disabled={!connected} onClick={() => { setValue(''); setMode('add'); }}><Tag />增加标签<Plus className="asset-menu-trailing" /></button>
    <hr />
    <button type="button" role="menuitem" className="canvas-menu-action asset-menu-delete" disabled={!connected} onClick={() => setMode('delete')}><Trash2 />删除素材<span>后台校验权限</span></button>
    {!connected && <p className="asset-action-help">请先连接公司网站</p>}
  </div>, document.body);
}
