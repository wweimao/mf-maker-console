import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { BrowserBridge, check, identifier } from './core.mjs';
import { Storage } from './storage.mjs';
import { LocalService } from './service.mjs';
import { ExportJobs } from './exports.mjs';
import { MediaPreviews } from './previews.mjs';
import { CanvasDatabase } from './canvas-db.mjs';
import { publicErrorFields } from '../lib/generation-errors.mjs';

const token = readFileSync('/secrets/agent-token', 'utf8').trim();
const session = randomBytes(32).toString('hex');
const origin = 'http://localhost:3000';
const storage = new Storage();
const previews = new MediaPreviews(storage);
const bridge = new BrowserBridge();
const database = new CanvasDatabase(process.env.CANVAS_DATABASE || '/data/canvas.sqlite');
const service = new LocalService(storage, bridge, database);
await service.init();
const exports = new ExportJobs((projectId, assetId) => service.ensureArchived(projectId, assetId), (media) => storage.client.getObject(storage.bucket, media.objectKey));
service.exports = exports;
const equal = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(publicErrorFields(data))); };
async function body(req) {
  check(req.headers['content-type']?.split(';')[0] === 'application/json', '需要 JSON 请求', 415);
  let size = 0; const chunks = [];
  const limit = req.url === '/local-api/tools/upload_asset' || req.url === '/local-api/bridge/result' ? 30 * 1024 * 1024 : 16 * 1024 * 1024;
  for await (const part of req) { size += part.length; check(size <= limit, '请求超过大小限制', 413); chunks.push(part); }
  try { return JSON.parse(Buffer.concat(chunks).toString()); } catch { check(false, 'JSON 格式无效'); }
}
function proxy(req, res) {
  const upstream = http.request({ hostname: 'canvas', port: 3000, method: req.method, path: req.url, headers: { ...req.headers, host: 'localhost:3000' } }, (reply) => {
    const headers = { ...reply.headers };
    if (req.method === 'GET' && req.headers.accept?.includes('text/html')) headers['set-cookie'] = `mf_local_session=${session}; HttpOnly; SameSite=Strict; Path=/`;
    res.writeHead(reply.statusCode || 502, headers); reply.pipe(res);
  });
  upstream.on('error', () => { if (!res.headersSent) json(res, 502, { error: '画布服务正在启动' }); else res.destroy(); });
  req.pipe(upstream);
}
const server = http.createServer(async (req, res) => {
  try {
    const isAgent = equal(req.headers.authorization, `Bearer ${token}`);
    const host = req.headers.host;
    check(isAgent || ['localhost:3000', '127.0.0.1:3000'].includes(host), 'Host 不被允许', 403);
    const url = new URL(req.url, origin);
    if (url.pathname === '/local-api/health') return json(res, 200, { ok: true });
    if (!url.pathname.startsWith('/local-api/')) return proxy(req, res);
    const cookie = req.headers.cookie?.split(';').map((s) => s.trim()).find((s) => s.startsWith('mf_local_session='))?.slice('mf_local_session='.length);
    const sameOrigin = req.headers['sec-fetch-site'] === 'same-origin' && (!req.headers.origin || req.headers.origin === origin);
    check(isAgent || (equal(cookie, session) && sameOrigin), '仅允许本机受信任画布或带凭据的 Agent 调用', 401);
    if (url.pathname.startsWith('/local-api/tools/')) {
      check(isAgent && req.method === 'POST', 'CLI/MCP 入口需要本机 Agent 凭据', 403);
      return json(res, 200, await service.tool(url.pathname.split('/').at(-1), await body(req)));
    }
    if (url.pathname === '/local-api/status' && req.method === 'GET') return json(res, 200, await service.tool('status'));
    if (url.pathname === '/local-api/bridge/poll' && req.method === 'POST') {
      check(!isAgent, '仅画布页面可执行浏览器任务', 403);
      const input = await body(req); return json(res, 200, { commands: bridge.poll(input.clientId, input.projectId, input.canvasId, input.backgroundCanvases, input.uploads, input.metadata) });
    }
    if (url.pathname === '/local-api/bridge/result' && req.method === 'POST') {
      check(!isAgent, '仅画布页面可回报浏览器任务', 403);
      const input = await body(req); bridge.complete(input.clientId, input); return json(res, 200, { ok: true });
    }
    const dismissArchives = url.pathname.match(/^\/local-api\/projects\/([\w-]+)\/archive-errors\/dismiss$/);
    if (dismissArchives && req.method === 'POST') {
      check(isAgent, '移出失败归档需要本机 Agent 凭据', 403);
      return json(res, 200, await service.dismissArchiveErrors(dismissArchives[1], await body(req)));
    }
    const exportRoute = url.pathname.match(/^\/local-api\/projects\/([\w-]+)\/exports(?:\/([\w-]+)(\/file)?)?$/);
    if (exportRoute) {
      const [, projectId, id, file] = exportRoute;
      if (!id && req.method === 'POST') return json(res, 202, exports.create(projectId, (await body(req)).assets));
      if (id && !file && req.method === 'GET') return json(res, 200, exports.status(projectId, id));
      if (id && file && req.method === 'GET') {
        const stream = exports.stream(projectId, id);
        const requested = url.searchParams.get('name') || '';
        const clean = Array.from(requested, (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 || '<>:"/\\|?*'.includes(char) ? '_' : char).join('').replace(/^[. ]+|[. ]+$/g, '').slice(0, 120);
        const filename = clean ? clean.toLowerCase().endsWith('.zip') ? clean : `${clean}.zip` : `canvas-media-${id.slice(0, 8)}.zip`;
        const encoded = encodeURIComponent(filename).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="canvas-media-${id.slice(0, 8)}.zip"; filename*=UTF-8''${encoded}`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        await pipeline(stream, res); return;
      }
      check(false, '不支持的打包请求', 405);
    }
    const canvasChanges = url.pathname.match(/^\/local-api\/projects\/([\w-]+)\/canvases\/([\w-]+)\/(patch|changes|batch|generate)$/);
    if (canvasChanges) {
      const [, projectId, canvasId, action] = canvasChanges;
      if (['batch', 'generate'].includes(action) && req.method === 'POST') return json(res, 200, await service.tool(action === 'batch' ? 'canvas_batch' : 'canvas_generate', { ...await body(req), projectId, canvasId }));
      if (action === 'changes' && req.method === 'GET') return json(res, 200, database.changes(projectId, canvasId, url.searchParams.get('after')));
      if (action === 'patch' && req.method === 'POST') {
        const result = database.patch(projectId, canvasId, await body(req));
        service.queueCanvasMedia(projectId, database.get(projectId, canvasId)?.canvas);
        return json(res, 200, result);
      }
      check(false, '不支持的画布变更请求', 405);
    }
    const canvases = url.pathname.match(/^\/local-api\/projects\/([\w-]+)\/canvases(?:\/([\w-]+))?$/);
    if (canvases) {
      const [, projectId, canvasId] = canvases; identifier(projectId);
      if (!canvasId && req.method === 'GET') return json(res, 200, await service.listCanvases(projectId));
      if (canvasId) {
        identifier(canvasId);
        if (req.method === 'GET') return json(res, 200, await service.getCanvas(projectId, canvasId));
        if (req.method === 'PUT') return json(res, 200, await service.saveCanvas(projectId, await body(req), canvasId));
        if (req.method === 'DELETE') {
          check(isAgent, '删除空画布需要本机 Agent 凭据', 403);
          const input = await body(req);
          return json(res, 200, await service.deleteEmptyCanvas(projectId, canvasId, input.expectedRevision, input.confirmDelete));
        }
      }
      check(false, '不支持的请求方式', 405);
    }
    const deletedCanvases = url.pathname.match(/^\/local-api\/projects\/([\w-]+)\/canvas-deletions$/);
    if (deletedCanvases && req.method === 'GET') return json(res, 200, await service.deletedCanvasIds(deletedCanvases[1]));
    const match = url.pathname.match(/^\/local-api\/projects\/([\w-]+)\/(canvas|archive|archives|media\/([\w-]+)\/(file|info|preview))$/);
    check(match, '接口不存在', 404);
    const [, projectId, action, assetId, mediaAction] = match; identifier(projectId);
    if (action === 'canvas') {
      if (req.method === 'GET') return json(res, 200, await service.getCanvas(projectId));
      if (req.method === 'PUT') return json(res, 200, await service.saveCanvas(projectId, await body(req)));
    }
    if (action === 'archive' && req.method === 'POST') return json(res, 202, await service.queueArchive(projectId, (await body(req)).assetId));
    if (action === 'archives' && req.method === 'GET') return json(res, 200, await service.tool('archives', { projectId }));
    if (assetId && req.method === 'GET') {
      const metadata = await storage.get(`projects/${projectId}/media/${assetId}/metadata.json`); check(metadata, '素材尚未归档', 404);
      if (mediaAction === 'info') return json(res, 200, metadata);
      if (mediaAction === 'preview') {
        const bytes = await previews.get(projectId, assetId, metadata, Number(url.searchParams.get('size') || 384));
        res.writeHead(200, { 'Content-Type': 'image/webp', 'Content-Length': bytes.length, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
        res.end(bytes); return;
      }
      const stat = await storage.client.statObject(storage.bucket, metadata.objectKey);
      let start = 0; let end = stat.size - 1; let status = 200;
      if (req.headers.range) {
        const range = req.headers.range.match(/^bytes=(\d*)-(\d*)$/);
        check(range && (range[1] || range[2]), '不支持的 Range', 416);
        start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
        end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
        check(start <= end && start < stat.size, 'Range 超出文件范围', 416); status = 206;
      }
      const stream = await storage.client.getPartialObject(storage.bucket, metadata.objectKey, start, end - start + 1);
      const safeMedia = /^(image\/(png|jpeg|webp|gif|avif)|video\/(mp4|webm|quicktime)|audio\/[a-z0-9.+-]+)$/.test(metadata.mimeType || '');
      res.writeHead(status, { 'Content-Type': safeMedia ? metadata.mimeType : 'application/octet-stream', 'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'",
        ...(safeMedia ? {} : { 'Content-Disposition': 'attachment' }), ...(status === 206 ? { 'Content-Range': `bytes ${start}-${end}/${stat.size}` } : {}) });
      await pipeline(stream, res); return;
    }
    check(false, '不支持的请求方式', 405);
  } catch (error) { if (!res.headersSent) json(res, error.status || 500, { error: error.message, conflicts: error.conflicts }); else res.destroy(); }
});
server.requestTimeout = 180000;
server.listen(3000, '0.0.0.0', () => console.log('Local canvas gateway ready.'));
if (process.env.CANVAS_DISABLE_BACKGROUND !== '1') {
  setInterval(() => { void service.tick().catch(() => {}); }, 10000).unref();
  setInterval(() => { void service.archiveTick().catch(() => {}); }, 2000).unref();
  setInterval(() => { void service.syncNodes().catch(() => {}); }, 2000).unref();
  setInterval(() => { void service.snapshotTick(); }, 30000).unref();
  setInterval(() => { void service.databaseBackupTick(); }, 15 * 60000).unref();
  void service.databaseBackupTick();
}
