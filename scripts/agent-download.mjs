import { spawn } from 'node:child_process';
import { open, mkdir, lstat, link, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const isDownload = name => name === 'download_asset' || name === 'download_zip';
export async function prepareDownload(name, input) {
  if (!isDownload(name)) return null;
  const output = input.outputPath;
  if (typeof output !== 'string' || !path.isAbsolute(output) || /^[/\\]{2}/.test(output) || output.includes('\0') || /[/\\]$/.test(output)) throw new Error('outputPath 必须是本机绝对文件路径，不能是目录、相对路径或网络共享路径');
  const filename = path.basename(output);
  if (!filename || ['.', '..'].includes(filename) || /[<>:"|?*]/.test(filename) || /[. ]$/.test(filename) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(filename)) throw new Error('下载文件名无效');
  if (name === 'download_zip' && !filename.toLowerCase().endsWith('.zip')) throw new Error('ZIP下载的outputPath必须以.zip结尾');
  const outputPath = path.resolve(output);
  try { await lstat(outputPath); throw new Error('目标文件或目录已存在，请指定新文件名；下载不会覆盖已有文件'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const timeoutSeconds = input.timeoutSeconds ?? 600;
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 10 || timeoutSeconds > 1800) throw new Error('timeoutSeconds需为10–1800秒');
  return { name, outputPath, timeoutSeconds, backendInput: { ...input, outputPath: 'host-managed' } };
}

export function dockerDownload(cwd, descriptor, timeoutSeconds, signal) {
  const child = spawn('docker', ['compose', 'exec', '-T', 'gateway', 'node', 'download-stream.mjs'], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
  child.stdin.on('error', () => {});
  const stop = () => { child.kill(); };
  if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => { signal?.removeEventListener('abort', stop); if (code === 0 && !signal?.aborted) resolve(); else reject(new Error(signal?.aborted ? '下载已取消或超时' : stderr.trim() || `下载进程退出 (${code})`)); });
  });
  child.stdin.end(JSON.stringify({ download: descriptor, timeoutSeconds }));
  return { stream: child.stdout, done, cancel: stop };
}

/** Stream to a private partial file, verify length/hash, then publish without replacing anything. */
export async function savePreparedDownload(prepared, manifest, cwd, { transport = dockerDownload, signal } = {}) {
  if (!manifest?.download || manifest.saved !== false || manifest.projectId !== prepared.backendInput.projectId || manifest.download.projectId !== manifest.projectId) throw new Error('下载响应的项目或格式无效');
  const descriptor = manifest.download;
  if (prepared.name === 'download_asset' && (descriptor.kind !== 'asset' || descriptor.assetId !== prepared.backendInput.assetId)) throw new Error('下载素材与请求不一致');
  if (prepared.name === 'download_zip' && (descriptor.kind !== 'zip' || (prepared.backendInput.canvasId && manifest.canvasId !== prepared.backendInput.canvasId))) throw new Error('ZIP下载目标与请求不一致');
  const deadline = AbortSignal.timeout(prepared.timeoutSeconds * 1000);
  const controller = new AbortController();
  const abort = AbortSignal.any([controller.signal, deadline, ...(signal ? [signal] : [])]);
  abort.throwIfAborted();
  const directory = path.dirname(prepared.outputPath); await mkdir(directory, { recursive: true });
  const temporary = path.join(directory, `.mf-download-${randomUUID()}.part`);
  const handle = await open(temporary, 'wx', 0o600);
  let transfer; let published = false; let bytes = 0;
  const hash = createHash('sha256');
  try {
    transfer = transport(cwd, descriptor, prepared.timeoutSeconds, abort);
    const counter = new Transform({ transform(chunk, _encoding, callback) { bytes += chunk.length; hash.update(chunk); callback(null, chunk); } });
    // Attach both rejection handlers immediately, so an early spawn/network failure never goes unhandled.
    const output = new Writable({ write(chunk, _encoding, callback) {
      void (async () => {
        let offset = 0;
        while (offset < chunk.length) { const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset, null); if (!bytesWritten) throw new Error('写入下载文件失败'); offset += bytesWritten; }
      })().then(() => callback(), callback);
    } });
    const writing = pipeline(transfer.stream, counter, output, { signal: abort });
    try { await Promise.all([writing, transfer.done]); }
    catch (error) { controller.abort(); transfer.cancel(); await Promise.allSettled([writing, transfer.done]); throw error; }
    if (!bytes || descriptor.expectedBytes !== undefined && bytes !== descriptor.expectedBytes) throw new Error('下载字节数不完整，未保存为成品文件');
    await handle.sync(); await handle.close();
    abort.throwIfAborted();
    // Hard-link publication is atomic and fails if another Agent already wrote this path.
    await link(temporary, prepared.outputPath); published = true;
    return { state: 'completed', saved: true, projectId: manifest.projectId, ...(manifest.assetId ? { assetId: manifest.assetId } : {}), ...(manifest.canvasId ? { canvasId: manifest.canvasId, canvasRevision: manifest.canvasRevision } : {}), assetCount: manifest.assetCount, outputPath: prepared.outputPath, bytes, sha256: hash.digest('hex') };
  } finally {
    if (!published) transfer?.cancel();
    await handle.close().catch(() => {});
    await unlink(temporary).catch(() => {});
  }
}
