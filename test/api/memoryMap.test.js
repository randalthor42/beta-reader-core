import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createServer } from '../../src/http/server.js';
import { JsonFileStore } from '../../src/storage/jsonFileStore.js';
import { createTestApp } from '../helpers.js';
import { STRATEGY, ingest, oracleApp } from '../support/memoryMapApp.js';
import { uploadBody } from '../support/story/formats.js';
import { generateStory } from '../support/story/generator.js';

describe('two-pass-memory over HTTP', () => {
  const story = generateStory({ seed: 30, chapters: 8, wordsPerChapter: [300, 400], reveals: 1 });
  let server;
  let base;
  let app;
  let mock;
  before(async () => {
    ({ app, mock } = oracleApp(story, { latencyMs: 15 }));
    server = createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((resolve) => server.close(resolve)));
  const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const get = async (path) => {
    const response = await fetch(`${base}${path}`);
    return { status: response.status, body: await response.json() };
  };

  it('runs a generated upload and serves the map while the run is still going', async () => {
    const { manuscript } = await (await post('/manuscripts', uploadBody(story, 'docx'))).json();
    const estimate = await (await post(`/manuscripts/${manuscript.id}/estimate`, { modelKey: 'mock-pro', strategy: STRATEGY })).json();
    assert.equal(estimate.calls, estimate.splits * 2);
    const started = await post('/runs', { manuscriptId: manuscript.id, modelKey: 'mock-pro', strategy: STRATEGY, options: { concurrency: 3 } });
    assert.equal(started.status, 202);
    const { id } = await started.json();

    let live = null;
    let run;
    for (let i = 0; i < 400; i += 1) {
      run = (await get(`/runs/${id}`)).body;
      if (run.status === 'completed' || run.status === 'failed') break;
      const memory = await get(`/runs/${id}/memory`);
      if (memory.status === 200 && memory.body.deltas > 0 && memory.body.deltas < estimate.splits) live ??= memory.body;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(run.status, 'completed');
    assert.ok(live, 'a partial map was served during the run');
    assert.equal(live.status, 'running');
    assert.deepEqual(Object.keys(run.jobsByPass).sort(), ['extract', 'review']);

    const final = (await get(`/runs/${id}/memory`)).body;
    assert.deepEqual(final.span, [1, 8]);
    for (const entity of Object.values(story.bible.entities).filter((e) => e.kind === 'character' && e.chapters.length)) {
      assert.deepEqual(final.map.cast[entity.id]?.ch, [entity.firstChapter, entity.lastChapter, entity.chapters.length], entity.id);
    }
    const early = (await get(`/runs/${id}/memory?through=3`)).body;
    assert.deepEqual(early.map.span, [1, 3]);
    const view = (await get(`/runs/${id}/memory/view?through=5&budget=600`)).body;
    assert.ok(view.tokens <= 600 && view.view.span[1] === 5);
    const deltas = (await get(`/runs/${id}/memory/deltas`)).body.deltas;
    assert.equal(deltas.length, estimate.splits);
    assert.ok(deltas.every((d) => Array.isArray(d.warnings) && d.promptVersion === 'memory-extract-v1'));
    assert.match(await (await fetch(`${base}/runs/${id}/report?format=md`)).text(), /## Story memory/);
    assert.ok(mock.log.length > 0);
  });

  it('answers 409 for runs without a map, 400 for bad queries and 404 for unknown runs', async () => {
    const { manuscript } = await (await post('/manuscripts', uploadBody(story, 'txt'))).json();
    const { id } = await (await post('/runs', { manuscriptId: manuscript.id, modelKey: 'mock-pro' })).json();
    const conflict = await get(`/runs/${id}/memory`);
    assert.equal(conflict.status, 409);
    assert.match(conflict.body.error.message, /uses one-pass-memory; it has no memory map/);
    const twoPass = (await (await post('/runs', { manuscriptId: manuscript.id, modelKey: 'mock-pro', strategy: STRATEGY })).json()).id;
    assert.equal((await get(`/runs/${twoPass}/memory?through=0`)).status, 400);
    assert.equal((await get(`/runs/${twoPass}/memory/view?budget=lots`)).status, 400);
    assert.equal((await get('/runs/run_9999/memory')).status, 404);
    assert.equal((await post('/runs', { manuscriptId: manuscript.id, modelKey: 'mock-pro', strategy: STRATEGY, options: { concurrency: 99 } })).status, 400);
  });
});

describe('memory map module: plugging in and out', () => {
  it('disappears completely when unplugged', async () => {
    const { app } = createTestApp({ modules: [] });
    assert.deepEqual(app.strategies.list().map((s) => s.name), ['one-pass-memory']);
    const server = createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await fetch(`${base}/runs/run_0001/memory`)).status, 404);
    assert.deepEqual((await (await fetch(`${base}/strategies`)).json()).map((s) => s.name), ['one-pass-memory']);
    await new Promise((resolve) => server.close(resolve));
  });

  it('keeps its stored data through a restart without the module', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mm-plug-'));
    after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'store.json');
    const story = generateStory({ seed: 6, chapters: 3, wordsPerChapter: [200, 300], reveals: 0 });

    const first = createTestApp({ store: new JsonFileStore(path) }).app;
    const run = await first.runs.process({ manuscriptId: ingest(first, story).id, modelKey: 'mock-pro', strategy: STRATEGY });
    const deltas = first.store.find('memoryDeltas', { runId: run.id }).length;

    const without = createTestApp({ store: new JsonFileStore(path), modules: [] }).app;
    await without.runs.process({ manuscriptId: ingest(without, story).id, modelKey: 'mock-pro' });

    const again = createTestApp({ store: new JsonFileStore(path) }).app;
    assert.equal(again.store.find('memoryDeltas', { runId: run.id }).length, deltas);
    const server = createServer(again);
    await new Promise((resolve) => server.listen(0, resolve));
    const response = await fetch(`http://127.0.0.1:${server.address().port}/runs/${run.id}/memory`);
    assert.equal(response.status, 200);
    await new Promise((resolve) => server.close(resolve));
  });
});
