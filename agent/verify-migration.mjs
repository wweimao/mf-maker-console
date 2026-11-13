// Read-only against MinIO. The SQLite database is isolated and removed after verification.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from './storage.mjs';
import { CanvasDatabase } from './canvas-db.mjs';
import { serializeCanvas } from './canvas-document.mjs';

const directory = await mkdtemp(join(tmpdir(), 'canvas-migration-check-'));
const database = new CanvasDatabase(join(directory, 'check.sqlite'));
try {
  const storage = new Storage();
  let canvases = 0; let nodes = 0; let edges = 0; let groups = 0; let records = 0;
  for (const key of await storage.list('projects/')) {
    const match = key.match(/^projects\/([\w-]+)\/(?:canvas\.json|canvases\/([\w-]+)\.json)$/);
    if (match) {
      const source = await storage.get(key);
      let migrated;
      try { migrated = database.import(match[1], match[2] || 'default', source); }
      catch (error) {
        const ids = new Set(source.canvas.nodes.map(n => n.id)); const seen = new Set();
        console.error(JSON.stringify({ key, error: error.message, duplicateEdges: source.canvas.edges.filter(e => { const duplicate = seen.has(e.id); seen.add(e.id); return duplicate; }).length, danglingEdges: source.canvas.edges.filter(e => !ids.has(e.source) || !ids.has(e.target)).length, selfEdges: source.canvas.edges.filter(e => e.source === e.target).length })); throw error;
      }
      assert.equal(serializeCanvas(source.canvas), serializeCanvas(migrated.canvas), `Canonical content differs: ${key}`);
      assert.equal(source.title || '未命名画布', migrated.title);
      canvases++; nodes += migrated.canvas.nodes.length; edges += migrated.canvas.edges.length; groups += migrated.canvas.nodes.filter(n => n.data.kind === 'group').length;
    } else if (/^projects\/[\w-]+\/(requests|uploads|management)\/[\w-]+\.json$/.test(key)) {
      const source = await storage.get(key); database.putRecord(key, source); assert.deepEqual(database.getRecord(key), source); records++;
    }
  }
  assert.equal(database.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  console.log(JSON.stringify({ verified: true, source: 'MinIO read-only', canvases, nodes, edges, groups, records }));
} finally { database.close(); await rm(directory, { recursive: true, force: true }); }
