import { Client } from 'minio';
import { readFileSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { check, identifier } from './core.mjs';

export class Storage {
  bucket = 'mf-canvas';
  client = new Client({ endPoint: process.env.MINIO_HOST || 'minio', port: 9000, useSSL: false,
    accessKey: readFileSync('/secrets/minio-user', 'utf8').trim(), secretKey: readFileSync('/secrets/minio-password', 'utf8').trim() });
  async init() {
    if (!await this.client.bucketExists(this.bucket)) await this.client.makeBucket(this.bucket);
    await this.client.setBucketVersioning(this.bucket, { Status: 'Enabled' });
  }
  async get(key) {
    try { const stream = await this.client.getObject(this.bucket, key); let text = ''; for await (const chunk of stream) text += chunk.toString(); return JSON.parse(text); }
    catch (e) { if (['NoSuchKey', 'NotFound', 'NoSuchObject'].includes(e.code)) return null; throw e; }
  }
  async put(key, data) {
    const body = Buffer.from(JSON.stringify(data));
    await this.client.putObject(this.bucket, key, body, body.length, { 'Content-Type': 'application/json' }); return data;
  }
  async remove(key) { await this.client.removeObject(this.bucket, key); }
  async list(prefix) {
    const keys = [];
    for await (const item of this.client.listObjectsV2(this.bucket, prefix, true)) { if (item.name?.endsWith('.json')) keys.push(item.name); if (keys.length >= 10000) break; }
    return keys;
  }
  async archive(projectId, asset, url) {
    identifier(projectId); identifier(asset.id);
    check(asset.projectId === projectId && ['image', 'video', 'audio'].includes(asset.type), '不能归档其他项目或非媒体素材');
    const target = new URL(url, 'http://192.168.100.16:3000');
    // Only the configured company media hosts, never arbitrary URLs or redirects.
    const allowed = (process.env.MEDIA_ORIGINS || 'http://192.168.100.16:9000,http://192.168.100.16:3000').split(',');
    check(allowed.includes(target.origin) && !target.username && !target.password, `素材地址不在允许的公司存储地址中：${target.origin}，请配置 MEDIA_ORIGINS`);
    const response = await fetch(target, { redirect: 'error', signal: AbortSignal.timeout(300000) });
    check(response.ok && response.body, `读取公司媒体失败 (${response.status})`, 502);
    const maxBytes = 1024 * 1024 * 1024;
    const length = Number(response.headers.get('content-length')) || undefined;
    check(!length || length <= maxBytes, '单个归档素材限 1 GB');
    let received = 0;
    const limiter = new Transform({ transform(chunk, encoding, callback) {
      received += chunk.length; callback(received > maxBytes ? new Error('素材超出 1 GB') : null, chunk);
    } });
    const key = `projects/${projectId}/media/${asset.id}/original`;
    const source = Readable.fromWeb(response.body);
    source.on('error', (error) => limiter.destroy(error));
    limiter.on('error', () => source.destroy());
    await this.client.putObject(this.bucket, key, source.pipe(limiter), length, { 'Content-Type': asset.mimeType || 'application/octet-stream' });
    const { url: _url, ...metadata } = asset;
    return this.put(`projects/${projectId}/media/${asset.id}/metadata.json`, { ...metadata, objectKey: key, sizeBytes: received, archivedAt: new Date().toISOString(), localUrl: `/local-api/projects/${projectId}/media/${asset.id}/file` });
  }
}
