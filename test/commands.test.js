import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { main } from '../src/cli.js';
import { createMemoryLogger } from '../src/shared/runtime.js';
import { createServer } from '../src/http/server.js';
import { WORDS_PER_MINUTE, manuscriptStats, splitSentences, textStats } from '../src/manuscript/stats.js';
import { buildDocx } from '../src/tools/documentBuilders.js';
import { createTestApp, ingestSample, samplePath } from './helpers.js';

async function cli(args) {
  let output = '';
  const code = await main(args, { stdout: (text) => { output += text; }, logger: createMemoryLogger().logger });
  return { code, output };
}

describe('text statistics', () => {
  it('counts words, sentences, paragraphs and dialogue', () => {
    const stats = textStats('"Hello," she said. He nodded.\n\nThe end came quickly!');
    assert.equal(stats.words, 9);
    assert.equal(stats.sentences, 3);
    assert.equal(stats.paragraphs, 2);
    assert.equal(stats.longestSentenceWords, 4);
    assert.equal(stats.avgSentenceWords, 3);
    assert.equal(stats.dialoguePercent, 15);
    assert.equal(stats.readingEase, null, 'too short to score');
  });

  it('estimates reading time and handles empty text', () => {
    assert.equal(textStats(Array(WORDS_PER_MINUTE + 1).fill('w').join(' ')).readingMinutes, 2);
    assert.deepEqual(textStats(''), {
      words: 0, sentences: 0, paragraphs: 0, avgSentenceWords: 0, longestSentenceWords: 0, dialoguePercent: 0, readingEase: null, readingMinutes: 0,
    });
  });

  it('skips markdown headings and joins wrapped lines when splitting sentences', () => {
    assert.deepEqual(splitSentences('# Title\n\nOne line\ncontinues. Two!\n\n## Next\n\nThree?'), ['One line continues.', 'Two!', 'Three?']);
  });

  it('reports per-chapter stats and length outliers for a manuscript', () => {
    const { app } = createTestApp();
    const { manuscript, chapters } = ingestSample(app);
    const stats = manuscriptStats(manuscript, chapters);
    assert.equal(stats.chapters.length, 5);
    assert.equal(stats.chapters.reduce((sum, c) => sum + c.words, 0), chapters.reduce((sum, c) => sum + c.wordCount, 0));
    assert.deepEqual(stats.outliers.map((o) => o.title), ['Chapter Four: What the Tide Took']);
    assert.ok(stats.outliers[0].ratio >= 2);
  });

  it('does not report outliers for books with fewer than three chapters', () => {
    const text = '# A\n\nshort.\n\n# B\n\n' + 'long '.repeat(500);
    const { app } = createTestApp();
    const { manuscript, chapters } = app.manuscripts.ingest({ fileName: 'two.md', content: text });
    assert.deepEqual(manuscriptStats(manuscript, chapters).outliers, []);
  });
});

describe('run listing and budget summary', () => {
  it('lists runs newest first with titles and filters by status', async () => {
    const { app, clock } = createTestApp({ failures: [{ globalIndex: 0, times: 1, kind: 'bad_request' }] });
    const { manuscript } = ingestSample(app);
    const failed = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    clock.advance?.(1000);
    const { manuscript: other } = ingestSample(app, 'ash-and-ember.md');
    const done = await app.runs.process({ manuscriptId: other.id, modelKey: 'mock-lite' });

    const runs = app.runs.listRuns();
    assert.deepEqual(runs.map((r) => r.id), [done.id, failed.id]);
    assert.equal(runs[0].manuscriptTitle, other.title);
    assert.ok(runs[0].calls > 0);
    assert.deepEqual(app.runs.listRuns({ status: 'failed' }).map((r) => r.id), [failed.id]);
    assert.equal(app.runs.listRuns({ limit: 1 }).length, 1);
    assert.deepEqual(app.runs.listRuns({ manuscriptId: other.id }).map((r) => r.id), [done.id]);
  });

  it('summarizes spending and closed reservations per provider', async () => {
    const { app } = createTestApp();
    const { manuscript } = ingestSample(app);
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    const summary = app.budget.getSummary('mock');
    assert.equal(summary.spent, run.actualMicros);
    assert.equal(summary.reservations, 1);
    assert.equal(summary.heldReservations, 0);
    assert.equal(summary.held, 0);
    assert.equal(summary.remaining, app.budget.getBalance('mock').remaining);
  });
});

describe('CLI commands', () => {
  const dir = mkdtempSync(join(tmpdir(), 'beta-reader-cmd-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('prints stats as a table and as JSON without needing a model', async () => {
    const table = await cli(['stats', samplePath('the-lantern-keeper.txt')]);
    assert.equal(table.code, 0);
    assert.match(table.output, /2454 words/);
    assert.match(table.output, /Note: "Chapter Four: What the Tide Took" is 2\.\d+x the median/);
    const json = JSON.parse((await cli(['stats', samplePath('ash-and-ember.md'), '--json'])).output);
    assert.ok(json.chapters.length >= 2);
    assert.equal(typeof json.overall.readingEase, 'number');
  });

  it('reads docx manuscripts from disk', async () => {
    const file = join(dir, 'book.docx');
    writeFileSync(file, buildDocx({ title: 'Disk Book', chapters: [
      { title: 'One', paragraphs: ['First words here.'] },
      { title: 'Two', paragraphs: ['Second words here.'] },
    ] }));
    const { output } = await cli(['stats', file]);
    assert.match(output, /^Disk Book: 10 words, 2 sentences/);
  });

  it('lists stored runs and filters them', async () => {
    const store = join(dir, 'runs.json');
    await cli(['run', samplePath('ash-and-ember.md'), '--model', 'mock-lite', '--store', store, '--out', join(dir, 'r.md')]);
    const listed = await cli(['runs', '--store', store]);
    assert.match(listed.output, /^ID\s+STATUS/);
    assert.match(listed.output, /run_0001\s+completed\s+mock-lite/);
    assert.equal((await cli(['runs', '--store', store, '--status', 'failed'])).output, 'No failed runs.\n');
    assert.equal(JSON.parse((await cli(['runs', '--store', store, '--json'])).output)[0].id, 'run_0001');
  });

  it('explains how to persist runs when the store is empty', async () => {
    assert.match((await cli(['runs'])).output, /No runs stored/);
  });

  it('rejects a bad --limit', async () => {
    await assert.rejects(cli(['runs', '--limit', 'zero']), /--limit must be a positive whole number/);
  });

  it('prints budgets as a table and as JSON', async () => {
    const table = await cli(['budgets']);
    assert.match(table.output, /^PROVIDER\s+REMAINING/);
    assert.match(table.output, /\nmock\s+\$25\.0000/);
    const json = JSON.parse((await cli(['budgets', '--json'])).output);
    assert.deepEqual(json.map((b) => b.providerKey), ['mock', 'replay']);
  });

  it('lists the new commands and formats in --help', async () => {
    const { output } = await cli(['--help']);
    for (const word of ['runs', 'budgets', 'stats', 'csv', 'txt', '--status', '--json']) assert.ok(output.includes(word), word);
  });
});

describe('HTTP routes for runs and stats', () => {
  let server;
  let base;
  let app;
  before(async () => {
    ({ app } = createTestApp());
    server = createServer(app, { maxBodyBytes: 64 * 1024 });
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((resolve) => server.close(resolve)));

  it('serves manuscript stats', async () => {
    const { manuscript } = ingestSample(app);
    const response = await fetch(`${base}/manuscripts/${manuscript.id}/stats`);
    assert.equal(response.status, 200);
    const stats = await response.json();
    assert.equal(stats.chapters.length, 5);
    assert.equal((await fetch(`${base}/manuscripts/ms_9999/stats`)).status, 404);
  });

  it('lists runs with filters and validates the limit', async () => {
    const { manuscript } = ingestSample(app);
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    const runs = await (await fetch(`${base}/runs?status=completed`)).json();
    assert.ok(runs.some((r) => r.id === run.id));
    assert.deepEqual(await (await fetch(`${base}/runs?status=failed`)).json(), []);
    assert.equal((await fetch(`${base}/runs?limit=0`)).status, 400);
  });

  it('includes spending in the budgets endpoint', async () => {
    const budgets = await (await fetch(`${base}/budgets`)).json();
    assert.ok(budgets.every((b) => typeof b.spent === 'number' && typeof b.reservations === 'number'));
  });
});
