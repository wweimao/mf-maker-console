import { randomBytes } from 'node:crypto';
import { mkdirSync, existsSync, writeFileSync, chownSync, chmodSync } from 'node:fs';

// Bootstrap once into Docker volumes. Never log credentials or bake them into images.
for (const dir of ['/secrets', '/minio-data']) {
  mkdirSync(dir, { recursive: true }); chownSync(dir, 1000, 1000); chmodSync(dir, 0o700);
}
for (const [name, value] of Object.entries({ 'minio-user': 'mfcanvas', 'minio-password': randomBytes(32).toString('hex'), 'agent-token': randomBytes(32).toString('hex') })) {
  const path = `/secrets/${name}`;
  if (!existsSync(path)) writeFileSync(path, value, { mode: 0o600, flag: 'wx' });
  chownSync(path, 1000, 1000); chmodSync(path, 0o600);
}
console.log('Local storage credentials ready (values hidden).');
