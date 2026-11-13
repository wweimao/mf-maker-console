import { createHash } from 'node:crypto';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_UPLOAD_BASE64 = Math.ceil(MAX_UPLOAD_BYTES / 3) * 4;
export const mediaTypes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac' };
export function validateUpload(input) {
  const name = input.name;
  if (typeof name !== 'string' || !name.trim() || name.length > 180 || /[\\/\x00-\x1f]/.test(name)) throw new Error('上传文件名无效');
  const ext = name.split('.').at(-1).toLowerCase(); const mimeType = mediaTypes[ext];
  if (!mimeType || (input.mimeType && input.mimeType !== mimeType)) throw new Error('仅支持图片、视频、音频文件，扩展名与 MIME 必须一致');
  if (input.filePath) throw new Error('本机路径请通过 scripts/agent.mjs 启动 CLI/MCP，不将路径直接发送到 Docker');
  if (typeof input.base64 !== 'string' || !input.base64.length || input.base64.length > MAX_UPLOAD_BASE64 || input.base64.length % 4) throw new Error('上传需要有效 base64，单文件最大 20 MiB');
  const bytes = Buffer.from(input.base64, 'base64');
  if (bytes.toString('base64') !== input.base64) throw new Error('上传需要规范 base64（不含 data: 前缀）');
  if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) throw new Error('单文件最大 20 MiB');
  const hex = bytes.subarray(0, 12).toString('hex'); const ascii = bytes.subarray(0, 32).toString('latin1');
  const valid = ext === 'png' ? hex.startsWith('89504e470d0a1a0a') : ['jpg', 'jpeg'].includes(ext) ? hex.startsWith('ffd8ff')
    : ext === 'webp' ? ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP'
    : ext === 'wav' ? ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WAVE'
    : ext === 'gif' ? /^GIF8[79]a/.test(ascii) : ext === 'webm' ? hex.startsWith('1a45dfa3')
    : ext === 'ogg' ? ascii.startsWith('OggS') : ext === 'flac' ? ascii.startsWith('fLaC')
    : ext === 'mp3' ? ascii.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 224) === 224)
    : ext === 'aac' ? bytes[0] === 255 && (bytes[1] & 246) === 240
    : ascii.slice(4, 8) === 'ftyp' && (ext !== 'avif' || /avif|avis/.test(ascii));
  if (!valid) throw new Error('文件头与素材格式不符，拒绝上传；不会读取或发送非媒体文件');
  const tags = input.tags ?? [];
  if (!Array.isArray(tags) || tags.length > 30 || tags.some(tag => typeof tag !== 'string' || !tag.trim() || tag.length > 100) || tags.join(',').length > 1000) throw new Error('标签格式无效或超过 1000 字符');
  return { name, mimeType, tags: [...new Set(tags.map(t => t.trim()))], bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}
