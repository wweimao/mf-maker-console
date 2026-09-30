import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../chrome-extension/background.js', import.meta.url), 'utf8');

function bridge(result = { url: 'http://192.168.100.16:9000/media/output.png?signature=fresh' }) {
  let listener;
  const reads = [];
  const downloads = [];
  const noop = () => {};
  const chrome = {
    runtime: { onInstalled: { addListener: noop }, onStartup: { addListener: noop }, onMessage: { addListener: (fn) => { listener = fn; } } },
    tabs: { query: async () => [{ id: 1, url: 'http://192.168.100.16:3000/projects/p' }] },
    scripting: { executeScript: async (options) => { reads.push(options.args[0]); return [{ result: { ok: true, data: result } }]; } },
    downloads: { download: async (options) => { downloads.push(options); return 42; } },
  };
  vm.runInNewContext(source, { chrome, URL });
  const request = (payload, origin = 'http://localhost:3000/') => new Promise((resolve) => {
    const accepted = listener({ type: 'MF_MAKER_CANVAS_REQUEST', action: 'download', payload }, { tab: { url: origin } }, resolve);
    if (!accepted) resolve(null);
  });
  return { reads, downloads, request };
}

test('download uses a fresh project-scoped URL and queues a native browser download without a save dialog', async () => {
  const mock = bridge();
  const response = await mock.request({ projectId: 'project/1', assetId: 'asset/2', name: '../图片:参考' });
  assert.equal(response.ok, true);
  assert.equal(response.data.downloadId, 42);
  assert.equal(mock.reads[0], '/projects/project%2F1/assets/asset%2F2/url');
  assert.equal(mock.downloads[0].url, 'http://192.168.100.16:9000/media/output.png?signature=fresh');
  assert.equal(mock.downloads[0].saveAs, false);
  assert.equal(mock.downloads[0].conflictAction, 'uniquify');
  assert.equal(mock.downloads[0].filename, '影流素材/_图片_参考.png');
});

test('download rejects non-web URLs, missing project identity and unrelated sender pages', async () => {
  const mock = bridge({ url: 'javascript:alert(1)' });
  assert.equal((await mock.request({ projectId: 'p', assetId: 'a' })).ok, false);
  assert.equal((await mock.request({ assetId: 'a' })).ok, false);
  assert.equal(await mock.request({ projectId: 'p', assetId: 'a' }, 'https://example.com/'), null);
  assert.equal(mock.downloads.length, 0);
});
