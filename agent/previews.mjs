import sharp from 'sharp';
import { check, identifier } from './core.mjs';

// Native decoding is bounded too; do not trade browser exhaustion for gateway exhaustion.
sharp.cache({ memory: 16, files: 0, items: 16 });
sharp.concurrency(1);
export class MediaPreviews {
  pending = new Map();
  tail = Promise.resolve();
  constructor(storage) { this.storage = storage; }
  get(projectId, assetId, metadata, size = 384) {
    identifier(projectId); identifier(assetId);
    check([192, 384, 768].includes(size), '预览尺寸无效');
    check(metadata.projectId === projectId && metadata.objectKey === `projects/${projectId}/media/${assetId}/original`, '预览素材归属不一致');
    check(/^image\/(png|jpeg|webp|gif|avif)$/.test(metadata.mimeType || ''), '此素材不支持图片预览', 415);
    const id = `${projectId}/${assetId}/${size}`;
    if (this.pending.has(id)) return this.pending.get(id);
    check(this.pending.size < 256, '预览排队繁忙，请稍后重试', 503);
    const task = this.tail.catch(() => {}).then(() => this.render(projectId, assetId, metadata, size));
    this.tail = task.then(() => undefined, () => undefined);
    this.pending.set(id, task);
    void task.finally(() => { if (this.pending.get(id) === task) this.pending.delete(id); }).catch(() => {});
    return task;
  }
  async render(projectId, assetId, metadata, size) {
    const { client, bucket } = this.storage;
    const stat = await client.statObject(bucket, metadata.objectKey);
    check(stat.size <= 32 * 1024 * 1024, '图片过大，请查看原文件', 413);
    const version = String(stat.etag || '').replace(/[^a-zA-Z0-9_-]/g, '');
    check(version, '素材版本缺失');
    const key = `projects/${projectId}/media/${assetId}/preview-v1-${version}-${size}.webp`;
    try {
      const saved = await client.getObject(bucket, key);
      const chunks = []; for await (const chunk of saved) chunks.push(chunk);
      return Buffer.concat(chunks);
    } catch (e) { if (!['NoSuchKey', 'NotFound', 'NoSuchObject'].includes(e.code)) throw e; }
    const original = await client.getObject(bucket, metadata.objectKey);
    const chunks = []; let bytes = 0;
    for await (const chunk of original) {
      bytes += chunk.length;
      if (bytes > 32 * 1024 * 1024) { original.destroy(); check(false, '图片过大，请查看原文件', 413); }
      chunks.push(chunk);
    }
    const output = await sharp(Buffer.concat(chunks), { limitInputPixels: 64 * 1024 * 1024, sequentialRead: true, animated: false })
      .rotate().resize(size, size, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
    await client.putObject(bucket, key, output, output.length, { 'Content-Type': 'image/webp' });
    return output;
  }
}
