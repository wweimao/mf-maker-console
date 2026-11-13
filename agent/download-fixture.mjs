// Synthetic media only. Never reads or changes a company project/canvas.
import { randomUUID, createHash } from 'node:crypto';
import { Storage } from './storage.mjs';
import sharp from 'sharp';

const storage = new Storage();
const [action, requestedProject] = process.argv.slice(2);
if (action === 'create') {
  const projectId = `download-smoke-${randomUUID()}`;
  const assets = [];
  for (const [id, color] of [['image_a', '#408080'], ['image_b', '#804080']]) {
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: color } }).png().toBuffer();
    const objectKey = `projects/${projectId}/media/${id}/original`;
    await storage.client.putObject(storage.bucket, objectKey, bytes, bytes.length, { 'Content-Type': 'image/png' });
    await storage.put(`projects/${projectId}/media/${id}/metadata.json`, { projectId, id, objectKey, type: 'image', name: `测试-${id}`, mimeType: 'image/png', sizeBytes: bytes.length });
    assets.push({ id, bytes: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  console.log(JSON.stringify({ projectId, assets }));
} else if (action === 'cleanup' && /^download-smoke-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(requestedProject || '')) {
  const prefix = `projects/${requestedProject}/`;
  for await (const object of storage.client.listObjects(storage.bucket, prefix, true, { IncludeVersion: true })) {
    if (object.name?.startsWith(prefix)) await storage.client.removeObject(storage.bucket, object.name, { versionId: object.versionId });
  }
  console.log(JSON.stringify({ cleaned: requestedProject }));
} else throw new Error('Only create or cleanup of a random download-smoke UUID namespace is allowed');
