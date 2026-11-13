import test from 'node:test';
import assert from 'node:assert/strict';
import { publicGenerationError, publicErrorFields } from '../lib/generation-errors.mjs';
import { jobPatch } from '../lib/canvas-jobs.ts';
import { MfMakerApi } from '../lib/mf-maker-api.ts';
import { requestMakerBridge } from '../lib/mf-maker-canvas-bridge.ts';

void test('review errors show image/text/generic wording, non-review operational failures stay actionable', () => {
  for (const [raw, expected] of [
    ['InputImageSensitiveContentDetected: rejected', '图片错误'],
    ['OutputImage content_filter', '图片错误'],
    ['InputTextSensitiveContentDetected', '文本错误'],
    ['prompt moderation rejected', '文本错误'],
    ['参考图未通过审核（后台详情）', '图片错误'],
    ['提示词审核失败（后台详情）', '文本错误'],
    ['PrivacyInformation', '生成错误'],
    ['image and text moderation failed', '生成错误'],
    ['审核未通过', '生成错误'],
    ['DataInspectionFailed: input image', '图片错误'],
    ['TextSafetyViolation', '文本错误'],
    ['图片内容不合规', '图片错误'],
    ['视频内容审核失败', '生成错误'],
    ['Timeout (504)', 'Timeout (504)'],
    ['所选模型未开放', '所选模型未开放'],
    ['图片读取失败', '图片读取失败'],
    ['本次操作依赖的节点已改变', '本次操作依赖的节点已改变'],
  ]) assert.equal(publicGenerationError(raw), expected);
});
void test('nested CLI/MCP diagnostics are sanitized without touching prompts, states, billing or original records', () => {
  const original = { state: 'rejected', error: { code: 'InputTextSensitiveContentDetected', message: 'text moderation refused', details: ['审核详情'] },
    job: { status: 'failed', errorMessage: 'image moderation failed', statusMessage: '图片审核未通过', parameters: { billing: { costYuan: 2 } }, prompt: '审核 text image' },
    canvas: { nodes: [{ data: { status: 'failed', error: '审核未通过', prompt: '审核', title: '图片审核' } }] } };
  const copy = structuredClone(original); const result = publicErrorFields(original);
  assert.deepEqual(original, copy); assert.equal(result.error.code, '文本错误'); assert.equal(result.error.message, '文本错误');
  assert.deepEqual(result.error.details, ['生成错误']); assert.equal(result.state, 'rejected');
  assert.equal(result.job.status, 'failed'); assert.equal(result.job.errorMessage, '图片错误'); assert.equal(result.job.statusMessage, '图片错误');
  assert.equal(result.job.prompt, original.job.prompt); assert.deepEqual(result.job.parameters, original.job.parameters);
  assert.equal(result.canvas.nodes[0].data.error, '生成错误'); assert.equal(result.canvas.nodes[0].data.title, '图片审核');
});
void test('failed tasks remain failed, unknown stays unknown, active review stages are not presented as a failure', () => {
  const patch = jobPatch({ id: 'job', status: 'failed', type: 'image', errorMessage: 'InputTextSensitiveContentDetected' });
  assert.equal(patch.status, 'failed'); assert.equal(patch.error, '文本错误');
  const running = jobPatch({ id: 'job', status: 'running', statusMessage: '内容审核中', progress: 30 });
  assert.equal(running.status, 'running'); assert.equal(running.subtitle, '任务处理中'); assert.equal(running.progress, 30);
  assert.equal(publicErrorFields({ state: 'unknown', error: '审核服务超时' }).state, 'unknown');
});
void test('frontend API sanitizes both HTTP rejection and history task responses', async () => {
  const savedFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({ error: { message: 'InputTextSensitiveContentDetected' } }, { status: 400 });
    await assert.rejects(new MfMakerApi().listProjects(), { message: '文本错误' });
    globalThis.fetch = async () => Response.json([{ status: 'failed', errorMessage: 'image moderation failed', prompt: '审核这个图片' }]);
    const result = await new MfMakerApi().listProjects(); assert.equal(result[0].errorMessage, '图片错误'); assert.equal(result[0].prompt, '审核这个图片');
  } finally { globalThis.fetch = savedFetch; }
});

void test('logged-in Chrome bridge masks task and submission errors but never rewrites outgoing prompts', async () => {
  const savedWindow = globalThis.window; const listeners = new Set(); const requests = []; let failed = false;
  const fakeWindow = { location: { origin: 'http://localhost:3000' }, setTimeout, clearTimeout,
    addEventListener: (_name, listener) => listeners.add(listener), removeEventListener: (_name, listener) => listeners.delete(listener),
    postMessage: message => {
      requests.push(message);
      queueMicrotask(() => { for (const listener of listeners) listener({ source: fakeWindow, origin: fakeWindow.location.origin, data: {
        source: 'mf-maker-canvas', direction: 'response', requestId: message.requestId, ok: !failed,
        error: failed ? 'InputImageSensitiveContentDetected' : undefined,
        data: { status: 'failed', errorMessage: 'text moderation failed', prompt: '审核台词' },
      } }); });
    } };
  globalThis.window = fakeWindow;
  try {
    const result = await requestMakerBridge({ action: 'api', path: '/projects/p/generation-jobs', init: { body: '{"prompt":"审核台词"}' } });
    assert.equal(result.status, 'failed'); assert.equal(result.errorMessage, '文本错误'); assert.equal(result.prompt, '审核台词');
    assert.equal(requests[0].init.body, '{"prompt":"审核台词"}');
    failed = true; await assert.rejects(requestMakerBridge({ action: 'api' }), { message: '图片错误' }); assert.equal(listeners.size, 0);
  } finally { if (savedWindow === undefined) delete globalThis.window; else globalThis.window = savedWindow; }
});
