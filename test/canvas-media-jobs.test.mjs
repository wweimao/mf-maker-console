import test from 'node:test';
import assert from 'node:assert/strict';
import { compilePrompt, getNodeInputs, referenceMentions } from '../lib/canvas-graph.ts';
import { replaceNodeMedia } from '../lib/canvas-replace.ts';
import { jobPatch, needsJobSync, readWatchedJobs } from '../lib/canvas-jobs.ts';

const asset = (id, type = 'image', projectId = 'p') => ({ id, type, projectId, name: id, url: `https://example.test/${id}` });
const job = (status, extra = {}) => ({ id: 'job1', projectId: 'p', type: 'video', status, parameters: { billing: { costYuan: 8.2 } }, ...extra });

test('media aliases number images, videos and audio independently without rewriting the submitted prompt', () => {
  const assets = [asset('v1', 'video'), asset('i1'), asset('audio1', 'audio'), asset('i2'), asset('v2', 'video')];
  assert.deepEqual(referenceMentions(assets).map((m) => m.alias), ['视频1', '图片1', '音频1', '图片2', '视频2']);
  const prompt = '用@图片2，跟随@视频1动作和@音频1节奏 @图片1';
  assert.equal(compilePrompt(prompt, assets, []), prompt);
  assert.equal(compilePrompt(prompt, assets, [{ text: '@视频2 镜头' }]), `@视频2 镜头\n\n${prompt}`);
  for (const alias of ['@视频3', '@音频2', '@图片0']) assert.throws(() => compilePrompt(alias, assets, []), /没有连接/);
  assert.throws(() => compilePrompt('描述', assets, [{ text: '@音频4' }]), /没有连接/);
});

test('failure and cancellation clear progress, retain server error and stop monitoring', () => {
  const patch = jobPatch(job('failed', { errorMessage: 'Volcengine request failed (400): PrivacyInformation', progress: 80 }));
  assert.equal(patch.status, 'failed');
  assert.match(patch.error, /PrivacyInformation/);
  assert.equal(patch.progress, undefined);
  assert.equal(patch.cost, 8.2);
  assert.equal(needsJobSync(patch), false);
  assert.equal(jobPatch(job('cancelled')).status, 'failed');
  assert.equal(jobPatch(job('succeeded', { outputAssetId: 'output' })).outputAssetType, 'video');
  assert.equal(jobPatch(job('running')).error, undefined);
});

test('restored running jobs and interrupted status checks remain watchable regardless of elapsed time', () => {
  assert.equal(needsJobSync({ jobId: 'old', status: 'running' }), true);
  assert.equal(needsJobSync({ jobId: 'old', status: 'waiting' }), true);
  assert.equal(needsJobSync({ jobId: 'old', status: 'failed', subtitle: '读取状态失败' }), true);
  assert.equal(needsJobSync({ jobId: 'old', status: 'failed', subtitle: '生成失败' }), false);
  assert.equal(needsJobSync({ status: 'running' }), false);
});

test('reads older failed jobs through cursor pages while rejecting foreign project/type matches', async () => {
  const paths = [];
  const found = await readWatchedJobs(async (path) => {
    paths.push(path);
    return paths.length === 1 ? { items: [job('running', { projectId: 'other' }), job('running', { type: 'image' })], nextCursor: 'a/b' } : { items: [job('failed')], nextCursor: null };
  }, 'p', 'video', ['job1']);
  assert.equal(paths.length, 2);
  assert.match(paths[1], /cursor=a%2Fb/);
  assert.equal(found.get('job1').status, 'failed');
  assert.equal((await readWatchedJobs(async () => [job('failed')], 'p', 'video', ['job1'])).size, 1);
  await assert.rejects(readWatchedJobs(async () => ({ items: [], nextCursor: 'repeat' }), 'p', 'video', ['job1']), /游标重复/);
});

test('media replacement preserves node identity, group, position and downstream reference connections', () => {
  const source = { id: 'source', parentId: 'group', position: { x: 20, y: 30 }, data: { kind: 'assets', title: 'old', projectId: 'p', assets: [asset('old')] } };
  const target = { id: 'target', position: { x: 0, y: 0 }, data: { kind: 'videoGen', title: 'video', projectId: 'p' } };
  const edges = [{ id: 'ref', source: 'source', target: 'target' }];
  for (const type of ['image', 'video', 'audio']) {
    const replaced = replaceNodeMedia(source, asset('new', type), 'p');
    assert.equal(replaced.id, source.id);
    assert.equal(replaced.parentId, 'group');
    assert.deepEqual(replaced.position, source.position);
    assert.equal(getNodeInputs('target', [replaced, target], edges, 'p').assets[0].type, type);
  }
  assert.equal(source.data.assets[0].id, 'old');
});

test('replacing a generated result preserves generator settings but detaches its old job', () => {
  const source = { id: 'source', position: { x: 0, y: 0 }, data: { kind: 'imageGen', title: 'gen', projectId: 'p', status: 'failed', outputAssetId: 'old', jobId: 'old-job', cost: 9, error: 'bad', model: 'image-model', prompt: '@图片1' } };
  const replaced = replaceNodeMedia(source, asset('sound', 'audio'), 'p');
  assert.equal(replaced.data.kind, 'imageGen');
  assert.equal(replaced.data.model, 'image-model');
  assert.equal(replaced.data.prompt, '@图片1');
  assert.equal(replaced.data.jobId, undefined);
  assert.equal(replaced.data.error, undefined);
  assert.equal(replaced.data.cost, undefined);
  assert.equal(getNodeInputs('next', [replaced], [{ id: 'edge', source: 'source', target: 'next' }], 'p').assets[0].type, 'audio');
  assert.throws(() => replaceNodeMedia(source, asset('foreign', 'image', 'other'), 'p'), /跨项目|其他项目/);
  assert.throws(() => replaceNodeMedia({ ...source, data: { ...source.data, status: 'running' } }, asset('new'), 'p'), /等待任务/);
});
