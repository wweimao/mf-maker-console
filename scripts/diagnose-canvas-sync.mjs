import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { serializeCanvas, describeCanvasDifference } from '../agent/canvas-document.mjs';
const [projectId, canvasId = 'default'] = process.argv.slice(2);
if (!/^[\w-]{1,120}$/.test(projectId || '') || !/^[\w-]{1,120}$/.test(canvasId)) throw new Error('需要项目 ID 和画布 ID');
function read(tool) {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./agent.mjs', import.meta.url)), tool, '--json', JSON.stringify({ projectId, canvasId })], { encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
  return JSON.parse(r.stdout);
}
const live = read('canvas_read');
live.nodes = live.nodes.map(({ references: _references, ...node }) => node);
const stored = read('canvas_get');
console.log(JSON.stringify({ projectId, canvasId, localNodes: live.nodes.length, storedNodes: stored?.canvas?.nodes.length, equivalent: stored ? serializeCanvas(live) === serializeCanvas(stored.canvas) : false, differences: stored ? describeCanvasDifference(live, stored.canvas) : ['暂无存储版本'] }, null, 2));
