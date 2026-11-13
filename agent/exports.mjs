import { randomUUID } from 'node:crypto';
import { ZipFile } from 'yazl';
import { check, identifier } from './core.mjs';

export function exportFilename(name, index, media) {
  let clean = Array.from(String(name || media.name || '素材'), (char) => char.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(char) ? '_' : char).join('').replace(/^[. ]+|[. ]+$/g, '').slice(0, 100) || '素材';
  const extensions = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/mp4': '.m4a', 'audio/ogg': '.ogg', 'audio/flac': '.flac' };
  const extension = extensions[media.mimeType] || media.name?.match(/\.[a-z0-9]{2,5}$/i)?.[0] || '.bin';
  if (!clean.toLowerCase().endsWith(extension.toLowerCase())) clean += extension;
  return `${String(index + 1).padStart(3, '0')}-${clean}`;
}

export function exportZip(entries, open) {
  const zip = new ZipFile();
  zip.on('error', (error) => zip.outputStream.destroy(error));
  const inputs = new Set();
  zip.outputStream.on('close', () => { for (const stream of inputs) stream.destroy(); });
  entries.forEach((entry, index) => zip.addReadStreamLazy(exportFilename(entry.name, index, entry.media), { compress: false }, (callback) => {
    void Promise.resolve(open(entry.media)).then((stream) => {
      if (zip.outputStream.destroyed) { stream.destroy(); return; }
      inputs.add(stream); stream.once('close', () => inputs.delete(stream)); callback(null, stream);
    }, callback);
  }));
  zip.end();
  return zip.outputStream;
}

export class ExportJobs {
  jobs = new Map();
  constructor(ensureArchived, open) { this.ensureArchived = ensureArchived; this.open = open; }
  create(projectId, items) {
    identifier(projectId);
    check(Array.isArray(items) && items.length > 0 && items.length <= 1000, '一次可打包 1–1000 项素材');
    const unique = new Map();
    for (const item of items) { identifier(item.id); unique.set(item.id, { id: item.id, name: item.name ? String(item.name).slice(0, 150) : undefined }); }
    for (const [id, job] of this.jobs) if (Date.now() - job.created > 3600000 && job.state !== 'preparing') this.jobs.delete(id);
    check([...this.jobs.values()].filter((job) => job.state === 'preparing').length < 2 && this.jobs.size < 30, '已有打包任务正在处理，请稍后重试', 429);
    const job = { id: randomUUID(), projectId, state: 'preparing', total: unique.size, done: 0, created: Date.now(), errors: [], entries: [] };
    this.jobs.set(job.id, job);
    void this.prepare(job, [...unique.values()]);
    return this.status(projectId, job.id);
  }
  async prepare(job, items) {
    for (const item of items) {
      try { const media = await this.ensureArchived(job.projectId, item.id); job.entries.push({ name: item.name || media.name || item.id, media }); }
      catch (error) { job.errors.push(`${item.name || item.id}：${error.message}`); }
      job.done++;
    }
    job.state = job.errors.length ? 'failed' : 'ready';
  }
  get(projectId, id) {
    identifier(projectId); identifier(id);
    const job = this.jobs.get(id); check(job?.projectId === projectId, '打包任务不存在或已过期，请重新打包', 404); return job;
  }
  status(projectId, id) {
    const { state, total, done, errors } = this.get(projectId, id); return { id, state, total, done, errors };
  }
  stream(projectId, id) {
    const job = this.get(projectId, id); check(job.state === 'ready', '素材尚未全部准备完成', 409);
    return exportZip(job.entries, this.open);
  }
}
