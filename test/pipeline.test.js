import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { htmlRenderer, markdownRenderer, getRenderer } from '../src/report/renderers.js';
import { BudgetError, ConflictError, NotFoundError } from '../src/shared/errors.js';
import { createTestApp, ingestSample, tinyCatalog } from './helpers.js';

function budgetInvariant(app, providerKey) {
  const spent = app.store.find('aiCalls', { providerKey }).reduce((sum, c) => sum + c.costMicros, 0);
  const start = app.catalog.getProvider(providerKey).budgetMicros;
  assert.equal(app.budget.getBalance(providerKey).remaining, start - spent, 'budget must equal start minus logged spend');
  assert.equal(app.store.find('reservations', { status: 'held' }).length, 0, 'no reservation may stay held after a run');
}

describe('estimates', () => {
  it('estimates per chapter and reports affordability', () => {
    const { app } = createTestApp();
    const { manuscript } = ingestSample(app);
    const estimate = app.runs.estimate({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    assert.equal(estimate.splits, 6);
    assert.equal(estimate.calls, 6);
    assert.equal(estimate.byChapter.length, 5);
    assert.equal(estimate.byChapter.reduce((sum, c) => sum + c.micros, 0), estimate.totalMicros);
    assert.equal(estimate.affordable, true);
  });

  it('lists active models with affordability', () => {
    const { app } = createTestApp();
    const { manuscript } = ingestSample(app);
    const models = app.runs.availableModels(manuscript.id);
    assert.deepEqual(models.map((m) => m.modelKey), ['mock-lite', 'mock-pro', 'replay-lite']);
    assert.ok(models.every((m) => m.affordable));
  });

  it('rejects unknown strategies and retired models', () => {
    const { app } = createTestApp();
    const { manuscript } = ingestSample(app);
    assert.throws(() => app.runs.estimate({ manuscriptId: manuscript.id, modelKey: 'mock-lite', strategy: 'nope' }), NotFoundError);
    assert.throws(() => app.runs.estimate({ manuscriptId: manuscript.id, modelKey: 'mock-legacy' }), /not available/);
  });
});

describe('one-pass-memory run', () => {
  it('reviews every split in order and stays within the estimate', async () => {
    const { app, mock } = createTestApp();
    const { manuscript } = ingestSample(app);
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });

    assert.equal(run.status, 'completed');
    assert.deepEqual(mock.calls.map((c) => c.globalIndex), [0, 1, 2, 3, 4, 5]);
    assert.ok(run.actualMicros > 0 && run.actualMicros <= run.estimatedMicros);
    assert.equal(app.store.find('splitResults', { runId: run.id }).length, 6);
    budgetInvariant(app, 'mock');
  });

  it('carries story memory forward between calls', async () => {
    const { app } = createTestApp();
    const { manuscript } = ingestSample(app);
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    assert.ok(run.finalMemory.characters.Mira > 5);
    assert.ok(run.finalMemory.characters.Isolde > 0);
  });

  it('retries transient failures and charges for malformed responses', async () => {
    const { app, mock } = createTestApp({ failures: [{ globalIndex: 2, times: 2, kind: 'rate_limit' }, { globalIndex: 4, times: 1, kind: 'malformed' }] });
    const { manuscript } = ingestSample(app);
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    const details = app.runs.getRun(run.id);

    assert.equal(run.status, 'completed');
    assert.equal(mock.calls.length, 9);
    assert.deepEqual(details.usage, { ...details.usage, calls: 9, okCalls: 6, failedCalls: 3 });
    const malformed = app.store.findOne('aiCalls', { errorKind: 'malformed_response' });
    assert.ok(malformed.costMicros > 0, 'malformed output is still billed');
    budgetInvariant(app, 'mock');
  });

  it('fails the run on permanent errors and releases the reservation', async () => {
    const { app, mock } = createTestApp({ failures: [{ globalIndex: 3, times: 5, kind: 'server_error' }] });
    const { manuscript } = ingestSample(app);
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });

    assert.equal(run.status, 'failed');
    assert.equal(run.error.code, 'PROVIDER_ERROR');
    assert.equal(mock.callCount({ globalIndex: 4 }), 0, 'later splits must not run');
    assert.deepEqual(app.runs.getRun(run.id).jobs, { succeeded: 3, failed: 1, pending: 2 });
    assert.throws(() => app.runs.getReport(run.id), ConflictError);
    budgetInvariant(app, 'mock');
  });

  it('refuses to start when the budget cannot cover the estimate', () => {
    const { app } = createTestApp({ catalog: tinyCatalog('0.001') });
    const { manuscript } = ingestSample(app);
    assert.throws(() => app.runs.startRun({ manuscriptId: manuscript.id, modelKey: 'mock-lite' }), BudgetError);
    assert.equal(app.store.find('runs').length, 0, 'a rejected start leaves no run behind');
    assert.equal(app.store.find('jobs').length, 0);
  });

  it('only executes queued runs', async () => {
    const { app } = createTestApp();
    const { manuscript } = ingestSample(app);
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    await assert.rejects(app.runs.executeRun(run.id), ConflictError);
  });
});

describe('reports', () => {
  it('builds ordered chapters with scores, issues and cast', async () => {
    const { app } = createTestApp();
    const { manuscript } = ingestSample(app);
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    const report = app.runs.getReport(run.id);

    assert.equal(report.chapters.length, 5);
    assert.equal(report.chapters[3].summaries.length, 2, 'chapter four has two passages');
    assert.ok(report.overall.topIssues.some((i) => i.type === 'long-sentence' && i.severity === 'high'));
    assert.equal(report.overall.characters[0].name, 'Mira');
    assert.equal(report.totals.actualMicros, run.actualMicros);
  });

  it('renders markdown and escaped HTML', async () => {
    const { app } = createTestApp();
    const { manuscript } = app.manuscripts.ingest({ fileName: 'x.md', content: '# <Book>\n\n## One <b>\n\nHello "there".\n\n## Two\n\nBye.' });
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    const report = app.runs.getReport(run.id);
    assert.match(markdownRenderer.render(report), /^# Beta Reader Report: x/);
    const html = htmlRenderer.render(report);
    assert.match(html, /One &lt;b&gt;/);
    assert.doesNotMatch(html, /<b>/);
    assert.throws(() => getRenderer('pdf'), NotFoundError);
  });

  it('uses recorded responses with the replay provider', async () => {
    const { app } = createTestApp();
    app.providers.register((await import('../src/ai/providers/replayProvider.js')).ReplayProvider.fromFile(
      new URL('../fixtures/replay-responses.json', import.meta.url),
    ));
    const { manuscript } = ingestSample(app, 'ash-and-ember.md');
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'replay-lite' });
    const report = app.runs.getReport(run.id);
    assert.equal(report.title, 'Ash and Ember');
    assert.match(report.chapters[0].summaries[0], /strong hook/);
    budgetInvariant(app, 'replay');
  });
});
