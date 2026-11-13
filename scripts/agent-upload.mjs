import { open } from 'node:fs/promises';
import path from 'node:path';
import { MAX_UPLOAD_BYTES, validateUpload } from '../agent/uploads.mjs';

/** File access happens on the host, never by giving the container a broad disk mount. */
export async function prepareUpload(name, input) {
  if (name !== 'upload_asset' || !input.filePath) return input;
  if (input.base64 || !path.isAbsolute(input.filePath) || /^[/\\]{2}/.test(input.filePath)) throw new Error('filePath 需要本机绝对文件路径，且不能同时提供 base64');
  const handle = await open(input.filePath, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_UPLOAD_BYTES) throw new Error('上传需要普通媒体文件，单文件最大 20 MiB');
    const bytes = Buffer.alloc(stat.size + 1); let size = 0;
    while (size < bytes.length) { const result = await handle.read(bytes, size, bytes.length - size, null); if (!result.bytesRead) break; size += result.bytesRead; }
    if (size !== stat.size) throw new Error('上传期间文件发生变化，请重试');
    const { filePath: _filePath, ...rest } = input;
    const result = { ...rest, name: input.name || path.basename(input.filePath), base64: bytes.subarray(0, size).toString('base64') };
    validateUpload(result); return result;
  } finally { await handle.close(); }
}

export async function transformMcpMessage(message) {
  if (message.method !== 'tools/call' || message.params?.name !== 'upload_asset') return message;
  return { ...message, params: { ...message.params, arguments: await prepareUpload('upload_asset', message.params.arguments || {}) } };
}
