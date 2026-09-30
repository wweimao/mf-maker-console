import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUpscaleRequest, upscaleGeometry, upscaleModels } from '../lib/video-upscale.ts';
import { planBatchGeneration } from '../lib/canvas-batch.ts';
import { jobPatch, readWatchedJobs } from '../lib/canvas-jobs.ts';

const canvas = () => ({ projectId: 'p', nodes: [
  { id: 'source', position: { x: 0, y: 0 }, data: { kind: 'videoGen', title: '源视频', projectId: 'p', outputAssetId: 'v', status: 'succeeded' } },
  { id: 'upscale', position: { x: 400, y: 0 }, data: { kind: 'videoUpscale', title: '超分', projectId: 'p', model: upscaleModels[0], resolution: '480p', ratio: 'source', upscaleSourceMetadata: { assetId: 'v', width: 1280, height: 720, duration: 5 } } },
], edges: [{ id: 'edge', source: 'source', target: 'upscale' }] });
test('upscale submits verified company fields with even crop and one same-project video', () => {
  const payload = buildUpscaleRequest(canvas(), 'upscale');
  assert.equal(payload.type, 'video_super_resolution'); assert.equal(payload.prompt, '');
  assert.equal(payload.sourceAssetId, 'v'); assert.equal(payload.parameters.sourceVideoAssetId, 'v');
  assert.deepEqual(payload.parameters.crop, { x: 0, y: 0, width: 854, height: 480 });
  assert.equal(payload.parameters.outputFps, 30); assert.equal(payload.parameters.outputResolution, '720p');
  assert.ok(payload.parameters.sourceScale > 0 && payload.parameters.sourceScale <= 1);
  assert.equal(payload.parameters.enhanceInput, undefined);
});
test('upscale rejects changed or missing reference, cross-project source, unfinished source and too-small frames', () => {
  for (const change of [c => {c.nodes[0].data.outputAssetId = 'new';}, c => {c.edges = [];}, c => {c.nodes[0].data.projectId = 'other';}, c => {c.nodes[0].data.status = 'running';}, c => {c.nodes[1].data.upscaleSourceMetadata.width = 200;}]) {
    const c = canvas(); change(c); assert.throws(() => buildUpscaleRequest(c, 'upscale'));
  }
});
test('model-specific options and crop controls cannot leak invalid parameters', () => {
  const c = canvas(); const d = c.nodes[1].data;
  d.model = upscaleModels[1]; d.scene = 'aigc'; d.enhanceStyle = 'natural'; d.bitDepth = 12;
  let p = buildUpscaleRequest(c, 'upscale').parameters;
  assert.equal(p.scene, 'aigc'); assert.equal(p.enhanceStyle, 'natural'); assert.equal(p.bitDepth, undefined);
  d.model = upscaleModels[2]; p = buildUpscaleRequest(c, 'upscale').parameters;
  assert.equal(p.scene, undefined); assert.equal(p.bitDepth, 12);
  d.outputFps = 99; assert.throws(() => buildUpscaleRequest(c, 'upscale'), /FPS/);
  const g = upscaleGeometry({ resolution: '480p', ratio: '1:1', upscaleZoom: 100, cropX: 100, cropY: 100 }, d.upscaleSourceMetadata);
  assert.deepEqual(g.crop, {x: 800, y: 240, width: 480, height: 480});
});
test('upscale is counted separately in batches and its terminal result is video media', async () => {
  const c = canvas(); const plan = planBatchGeneration(c, ['upscale']);
  assert.equal(plan.upscales, 1); assert.equal(plan.total, 1); assert.equal(plan.videos, 0);
  const job = { id: 'j', projectId: 'p', type: 'video_super_resolution', status: 'succeeded', outputAssetId: 'result' };
  const found = await readWatchedJobs(async path => { assert.match(path, /type=video_super_resolution/); return [job]; }, 'p', 'video_super_resolution', ['j']);
  assert.equal(jobPatch(found.get('j')).outputAssetType, 'video');
  assert.equal(jobPatch({ ...job, status: 'failed', errorMessage: '源视频不可用' }).status, 'failed');
});
