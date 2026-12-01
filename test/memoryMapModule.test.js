import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { before, describe, it } from 'node:test';
import { createMemoryMapModule } from '../src/memoryMap/index.js';
import { getRenderer } from '../src/report/renderers.js';
import { createTestApp } from './helpers.js';
import { STRATEGY, budgetInvariant, ingest, memoryService, oracleApp } from './support/memoryMapApp.js';
import { generateStory } from './support/story/generator.js';
import { aliasId } from './support/story/oracle.js';

const SECTION = { character: 'cast', place: 'places', item: 'items', group: 'groups', lore: 'lore', motif: 'motifs' };

describe('two-pass-memory: end to end with a perfect extractor', () => {
  const story = generateStory({ seed: 21, chapters: 12, wordsPerChapter: [400, 600], cast: 12, plants: 3, reveals: 2, deaths: 1, subplots: 3 });
  let app;
  let run;
  before(async () => {
    ({ app } = oracleApp(story));
    run = await app.runs.process({ manuscriptId: ingest(app, story).id, modelKey: 'mock-pro', strategy: STRATEGY });
  });

  it('completes both passes for every passage, within its estimate', () => {
    assert.equal(run.status, 'completed', run.error?.message);
    const details = app.runs.getRun(run.id);
    const splits = app.manuscripts.getSplits(run.manuscriptId, run.modelKey, run.splitTokens).length;
    assert.deepEqual(details.jobsByPass, { extract: { succeeded: splits }, review: { succeeded: splits } });
    assert.ok(run.actualMicros > 0 && run.actualMicros <= run.estimatedMicros);
    budgetInvariant(app);
  });

  it('stores a map that matches the story\'s ground truth', async () => {
    const { map } = memoryService(app).map(run.id);
    for (const entity of Object.values(story.bible.entities).filter((e) => e.chapters.length)) {
      assert.deepEqual(map[SECTION[entity.kind]][entity.id]?.ch, [entity.firstChapter, entity.lastChapter, entity.chapters.length], entity.id);
    }
    for (const reveal of story.bible.reveals) assert.equal(map.moved[aliasId(story.bible.entities[reveal.character])], reveal.character);
    for (const thread of Object.values(story.bible.threads)) assert.equal(map.threads[thread.id].status, thread.status, thread.id);
  });

  it('keeps run.finalMemory in the small shape reports read', () => {
    const hero = story.bible.entities[story.bible.povCharacters[0]];
    assert.equal(run.finalMemory.characters[hero.name], hero.chapters.length);
    const report = app.runs.getReport(run.id);
    assert.equal(report.overall.characters[0].name, hero.name);
  });

  it('adds a "Story memory" section to every report format', () => {
    const report = app.runs.getReport(run.id);
    const section = report.sections.find((s) => s.id === 'story-memory');
    assert.deepEqual(section.blocks.map((b) => b.heading).slice(0, 2), ['Characters', 'Places']);
    const open = Object.values(story.bible.threads).filter((t) => t.status !== 'resolved').length;
    assert.equal(section.blocks.find((b) => b.heading === 'Threads still open at the end')?.items.length ?? 0, Math.min(open, 10));
    assert.match(getRenderer('md').render(report), /## Story memory\n\n### Characters/);
    assert.match(getRenderer('html').render(report), /<h2>Story memory<\/h2>/);
    assert.match(getRenderer('txt').render(report), /STORY MEMORY\nCharacters:/);
  });
});

describe('two-pass-memory: pipeline', () => {
  const story = generateStory({ seed: 8, chapters: 10, wordsPerChapter: [300, 400] });

  it('never starts review n before extract n-1 is done, and runs calls concurrently up to the limit', async () => {
    const { app, mock } = oracleApp(story, { latencyMs: 5 });
    const run = await app.runs.process({ manuscriptId: ingest(app, story).id, modelKey: 'mock-pro', strategy: STRATEGY, options: { concurrency: 2 } });
    assert.equal(run.status, 'completed');
    const position = (at, pass, index) => mock.log.findIndex((e) => e.at === at && e.pass === pass && e.globalIndex === index);
    const splits = mock.log.filter((e) => e.at === 'start' && e.pass === 'extract').length;
    for (let n = 1; n < splits; n += 1) assert.ok(position('end', 'extract', n - 1) < position('start', 'review', n), `review ${n} started before extract ${n - 1} ended`);
    for (let n = 1; n < splits; n += 1) assert.ok(position('end', 'extract', n - 1) < position('start', 'extract', n), 'extraction is sequential');
    assert.equal(mock.inFlight.maxAll, 2, 'reviews overlap extraction, up to the concurrency limit');
  });

  it('bills and retries malformed extraction output', async () => {
    const { app } = oracleApp(story, { failures: [{ globalIndex: 1, times: 1, kind: 'malformed', pass: 'extract' }] });
    const run = await app.runs.process({ manuscriptId: ingest(app, story).id, modelKey: 'mock-pro', strategy: STRATEGY });
    assert.equal(run.status, 'completed');
    const bad = app.store.findOne('aiCalls', { errorKind: 'malformed_response' });
    assert.equal(bad.pass, 'extract');
    assert.ok(bad.costMicros > 0);
    budgetInvariant(app);
  });

  it('stops and fails the run when extraction fails for good, finishing reviews already running', async () => {
    const { app, mock } = oracleApp(story, { latencyMs: 2, failures: [{ globalIndex: 3, times: 9, kind: 'server_error', pass: 'extract' }] });
    const run = await app.runs.process({ manuscriptId: ingest(app, story).id, modelKey: 'mock-pro', strategy: STRATEGY, options: { concurrency: 4 } });
    assert.equal(run.status, 'failed');
    assert.equal(run.error.code, 'PROVIDER_ERROR');
    assert.equal(mock.log.filter((e) => e.pass === 'extract' && e.globalIndex > 3).length, 0, 'no extraction after the failure');
    const started = new Set(mock.log.filter((e) => e.at === 'start' && e.pass === 'review').map((e) => e.globalIndex));
    const ended = new Set(mock.log.filter((e) => e.at === 'end' && e.pass === 'review').map((e) => e.globalIndex));
    assert.deepEqual(ended, started, 'every review that started also finished');
    assert.equal(app.runs.getRun(run.id).jobsByPass.extract.failed, 1);
    budgetInvariant(app);
  });

  it('fails the run when a review fails for good', async () => {
    const { app } = oracleApp(story, { failures: [{ globalIndex: 2, times: 1, kind: 'bad_request', pass: 'review' }] });
    const run = await app.runs.process({ manuscriptId: ingest(app, story).id, modelKey: 'mock-pro', strategy: STRATEGY });
    assert.equal(run.status, 'failed');
    assert.equal(app.runs.getRun(run.id).jobsByPass.review.failed, 1);
    budgetInvariant(app);
  });

  it('records parts for a chapter split into several passages, and counts it once', async () => {
    const long = generateStory({ seed: 4, chapters: 4, wordsPerChapter: [300, 350], oversizedChapters: 1, oversizeFactor: 12, reveals: 0 });
    const { app } = oracleApp(long);
    const run = await app.runs.process({ manuscriptId: ingest(app, long).id, modelKey: 'mock-lite', strategy: STRATEGY });
    assert.equal(run.status, 'completed', run.error?.message);
    const { map } = memoryService(app).map(run.id);
    const splits = app.manuscripts.getSplits(run.manuscriptId, run.modelKey, run.splitTokens);
    const oversized = long.bible.chapters.find((c) => c.oversized).number;
    assert.ok(map.chs[oversized].parts > 1, `chapter ${oversized} has ${map.chs[oversized].parts} part(s)`);
    for (const [number, record] of Object.entries(map.chs)) {
      const parts = splits.filter((s) => s.chapterIndex === Number(number) - 1).length;
      assert.equal(record.parts, parts > 1 ? parts : undefined, `chapter ${number}: parts recorded only when split`);
    }
    const hero = long.bible.entities[long.bible.povCharacters[0]];
    assert.equal(map.cast[hero.id].ch[2], hero.chapters.length);
  });

  it('validates its options', () => {
    const { app } = oracleApp(story);
    const manuscriptId = ingest(app, story).id;
    const start = (options) => () => app.runs.startRun({ manuscriptId, modelKey: 'mock-pro', strategy: STRATEGY, options });
    assert.throws(start({ concurrency: 0 }), /concurrency must be a whole number from 1 to 16/);
    assert.throws(start({ concurrency: 2.5 }), /concurrency must be a whole number/);
    assert.throws(start({ speed: 'fast' }), /Unknown two-pass-memory option\(s\): speed/);
    assert.deepEqual(app.runs.startRun({ manuscriptId, modelKey: 'mock-pro', strategy: STRATEGY }).options, { concurrency: 4 });
  });

  it('runs any manuscript offline with the mock\'s own heuristic extractor', async () => {
    const { app } = createTestApp();
    const manuscript = app.manuscripts.ingest({ fileName: 'x.txt', content: story.text }).manuscript;
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite', strategy: STRATEGY });
    assert.equal(run.status, 'completed', run.error?.message);
    assert.ok(Object.keys(run.finalMemory.characters).length > 0);
  });
});

describe('two-pass-memory: estimates and budgets', () => {
  const story = generateStory({ seed: 2, chapters: 6 });

  it('prices both passes and stays above the actual cost', async () => {
    const { app } = oracleApp(story);
    const manuscriptId = ingest(app, story).id;
    const estimate = app.runs.estimate({ manuscriptId, modelKey: 'mock-pro', strategy: STRATEGY });
    assert.deepEqual(Object.keys(estimate.byPass), ['extract', 'review']);
    assert.equal(estimate.calls, estimate.splits * 2);
    assert.ok(estimate.byPass.extract.outputTokens <= estimate.splits * 1500, 'extraction output is reserved at its cap');
    const run = await app.runs.process({ manuscriptId, modelKey: 'mock-pro', strategy: STRATEGY });
    assert.ok(run.actualMicros <= estimate.totalMicros);
  });

  it('cuts its own split set, leaving room for two prompts and a map', () => {
    const { app } = oracleApp(story);
    const manuscriptId = ingest(app, story).id;
    const onePass = app.runs.estimate({ manuscriptId, modelKey: 'mock-pro' });
    const twoPass = app.runs.estimate({ manuscriptId, modelKey: 'mock-pro', strategy: STRATEGY });
    assert.ok(twoPass.splitTokens < onePass.splitTokens);
  });

  it('keeps prompts within the model context', async () => {
    const { app } = oracleApp(story);
    const run = await app.runs.process({ manuscriptId: ingest(app, story).id, modelKey: 'mock-lite', strategy: STRATEGY });
    const model = app.catalog.getModel('mock-lite');
    for (const call of app.store.find('aiCalls', { runId: run.id })) {
      assert.ok(call.inputTokens + model.maxOutputTokens <= model.contextSize, `${call.pass} call used ${call.inputTokens} input tokens`);
    }
  });

  it('accepts a replacement budget policy (the per-manuscript percentage task plugs in here)', () => {
    const { app } = oracleApp(story, { modules: [createMemoryMapModule({ budgetPolicy: () => 300 })] });
    const manuscriptId = ingest(app, story).id;
    const small = app.runs.estimate({ manuscriptId, modelKey: 'mock-pro', strategy: STRATEGY });
    const { app: app2 } = oracleApp(story);
    const normal = app2.runs.estimate({ manuscriptId: ingest(app2, story).id, modelKey: 'mock-pro', strategy: STRATEGY });
    assert.ok(small.splitTokens > normal.splitTokens, 'a smaller memory budget leaves more room for text');
  });

  it('lists too-small models as unsupported', () => {
    const { app } = oracleApp(story, { modules: [createMemoryMapModule({ config: { budget: { minimumTokens: 2000, memoryTokens: 2000 } } })] });
    const models = app.runs.availableModels(ingest(app, story).id, STRATEGY);
    assert.equal(models.find((m) => m.modelKey === 'mock-lite').supported, false);
    assert.equal(models.find((m) => m.modelKey === 'mock-pro').supported, true);
  });
});

describe('memory map module: boundaries', () => {
  it('is imported only by the app, and imports only generic parts of it', () => {
    const src = fileURLToPath(new URL('../src/', import.meta.url));
    const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.js') ? [join(dir, e.name)] : []));
    const imports = (file) => [...readFileSync(file, 'utf8').matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    const allowed = ['shared/', 'ai/prompts/templates.js', 'ai/prompts/promptBuilder.js'];
    for (const file of files(src)) {
      const rel = relative(src, file).split('\\').join('/');
      const inside = rel.startsWith('memoryMap/');
      for (const target of imports(file).filter((t) => t.startsWith('.'))) {
        const resolved = relative(src, join(file, '..', target)).split('\\').join('/');
        if (!inside && resolved.startsWith('memoryMap/')) assert.equal(rel, 'app.js', `${rel} imports the memory map module`);
        if (inside && !resolved.startsWith('memoryMap/')) assert.ok(allowed.some((a) => resolved.startsWith(a)), `${rel} imports ${resolved}`);
      }
    }
  });
});
