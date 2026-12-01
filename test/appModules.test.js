import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MockProvider, parseFailureSpecs } from '../src/ai/providers/mockProvider.js';
import { ReplayProvider, contentHash } from '../src/ai/providers/replayProvider.js';
import { CONTENT_END, CONTENT_START } from '../src/ai/prompts/templates.js';
import { getRenderer } from '../src/report/renderers.js';
import { createTestApp, ingestSample } from './helpers.js';
import { echoModule } from './support/echoModule.js';

describe('app modules', () => {
  it('plug a collection, template, strategy, report section and provider task into the app', async () => {
    const registered = [];
    const { app } = createTestApp({ modules: [echoModule({ registered })] });
    assert.equal(registered[0], app, 'register() receives the built app');
    assert.ok(app.strategies.list().some((s) => s.name === 'two-pass-echo'));

    const { manuscript } = ingestSample(app);
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-pro', strategy: 'two-pass-echo', options: { loud: true } });
    assert.equal(run.status, 'completed');
    assert.deepEqual(run.options, { loud: true });
    const echoes = app.store.find('echoes', { runId: run.id });
    assert.equal(echoes.length, app.runs.getRun(run.id).jobsByPass.echo.succeeded);
    assert.ok(echoes.every((e) => e.length > 0 && e.loud));

    const report = app.runs.getReport(run.id);
    assert.deepEqual(report.sections.map((s) => s.title), ['Echoes']);
    assert.match(getRenderer('md').render(report), /## Echoes\n\n### Passages\n\n- run_0001 echoed every passage/);
    assert.match(getRenderer('html').render(report), /<h2>Echoes<\/h2>/);
    assert.match(getRenderer('txt').render(report), /ECHOES\nPassages:\n {2}- run_0001 echoed every passage/);
  });

  it('leave the app exactly as before when there are none', async () => {
    const { app } = createTestApp({ modules: [] });
    assert.deepEqual(app.strategies.list().map((s) => s.name), ['one-pass-memory']);
    const { manuscript } = ingestSample(app);
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    assert.equal(app.runs.getReport(run.id).sections, undefined);
  });

  it('refuse duplicate names, templates and strategies', () => {
    assert.throws(() => createTestApp({ modules: [echoModule(), echoModule()] }), /App module echo is registered twice/);
    const clash = { name: 'clash', templates: { 'beta-reader-v1': { task: 'review', system: '', user: '' } } };
    assert.throws(() => createTestApp({ modules: [clash] }), /Prompt template beta-reader-v1 from module clash already exists/);
    const twin = { name: 'twin', strategies: () => [{ name: 'one-pass-memory' }] };
    assert.throws(() => createTestApp({ modules: [twin] }), /Strategy one-pass-memory is registered twice/);
  });
});

describe('strategy seams', () => {
  it('give each split budget its own split set (known issue 5)', async () => {
    const { app } = createTestApp({ modules: [echoModule()] });
    const { manuscript } = ingestSample(app);
    const onePass = app.runs.estimate({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    const echo = app.runs.estimate({ manuscriptId: manuscript.id, modelKey: 'mock-lite', strategy: 'two-pass-echo' });
    assert.ok(echo.splitTokens < onePass.splitTokens, 'the larger memory budget leaves less room per split');
    assert.ok(echo.splits > onePass.splits);

    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite', strategy: 'two-pass-echo' });
    assert.equal(run.splitTokens, echo.splitTokens);
    assert.equal(app.runs.getReport(run.id).totals.splits, echo.splits, 'the report uses the run\'s own split set');
    assert.equal(app.runs.getRun(run.id).jobs.succeeded, echo.splits * 2);
  });

  it('price every pass and report it per pass', () => {
    const { app } = createTestApp({ modules: [echoModule()] });
    const { manuscript } = ingestSample(app);
    const quiet = app.runs.estimate({ manuscriptId: manuscript.id, modelKey: 'mock-pro', strategy: 'two-pass-echo' });
    const loud = app.runs.estimate({ manuscriptId: manuscript.id, modelKey: 'mock-pro', strategy: 'two-pass-echo', options: { loud: true } });
    assert.deepEqual(Object.keys(quiet.byPass), ['echo', 'review']);
    assert.equal(quiet.byPass.echo.calls + quiet.byPass.review.calls, quiet.calls);
    assert.equal(quiet.byPass.echo.micros + quiet.byPass.review.micros, quiet.totalMicros);
    assert.equal(loud.byPass.echo.outputTokens, quiet.byPass.echo.outputTokens * 2, 'options reach plan()');
  });

  it('validate strategy options', () => {
    const { app } = createTestApp({ modules: [echoModule()] });
    const { manuscript } = ingestSample(app);
    const start = (strategy, options) => () => app.runs.startRun({ manuscriptId: manuscript.id, modelKey: 'mock-lite', strategy, options });
    assert.throws(start('two-pass-echo', { loud: 'yes' }), /loud must be true or false/);
    assert.throws(start('two-pass-echo', { speed: 3 }), /Unknown options: speed/);
    assert.throws(start('one-pass-memory', { loud: true }), /Strategy one-pass-memory takes no options/);
    assert.equal(app.store.find('runs').length, 0, 'rejected options leave no run behind');
  });

  it('list too-small models as unsupported instead of failing the list', () => {
    const { app } = createTestApp({ memoryBudgetTokens: 1500 });
    const { manuscript } = ingestSample(app);
    const models = app.runs.availableModels(manuscript.id);
    const lite = models.find((m) => m.modelKey === 'mock-lite');
    assert.equal(lite.supported, false);
    assert.match(lite.reason, /leaves only -?\d+ tokens for manuscript text/);
    assert.ok(models.find((m) => m.modelKey === 'mock-pro').supported);
  });
});

describe('provider seams', () => {
  const model = { key: 'm', maxOutputTokens: 1000 };
  const prompt = (task, text) => ({ task, system: '', user: `${CONTENT_START}\n${text}\n${CONTENT_END}`, inputTokens: 10 });

  it('mock: learns tasks, caps output and fails calls of one pass only', async () => {
    const mock = new MockProvider({ failures: parseFailureSpecs(['0:1:timeout:extract']) });
    await assert.rejects(mock.complete({ model, prompt: prompt('extract', 'x'), meta: { globalIndex: 0, pass: 'extract' } }), /does not support task "extract"|Simulated timeout/);
    mock.registerTask('extract', () => 'y'.repeat(400));
    const answer = await mock.complete({ model, prompt: prompt('extract', 'x'), maxOutputTokens: 50, meta: { globalIndex: 0, pass: 'extract' } });
    assert.equal(answer.usage.outputTokens, 50);
    const review = await mock.complete({ model, prompt: prompt('review', 'Mira walked.'), meta: { globalIndex: 0, pass: 'review' } });
    assert.ok(JSON.parse(review.text).review, 'the extract-only failure rule did not touch the review pass');
    assert.deepEqual(parseFailureSpecs(['2:3:rate_limit']), [{ globalIndex: 2, times: 3, kind: 'rate_limit' }]);
    assert.throws(() => parseFailureSpecs(['2:3:rate_limit:Extract!']), /Invalid failure spec/);
  });

  it('replay: answers each task only with its own recordings', async () => {
    const text = 'A recorded passage.';
    const replay = new ReplayProvider({
      fixtures: { responses: { [contentHash(text)]: { text: 'REVIEW' }, [`extract:${contentHash(text)}`]: { text: 'EXTRACT' } } },
      fallback: { complete: async () => ({ text: 'FALLBACK', usage: { inputTokens: 1, outputTokens: 1 } }) },
    });
    assert.equal((await replay.complete({ model, prompt: prompt('review', text) })).text, 'REVIEW');
    assert.equal((await replay.complete({ model, prompt: prompt('extract', text) })).text, 'EXTRACT');
    assert.equal((await replay.complete({ model, prompt: prompt('summarise', text) })).text, 'FALLBACK', 'never another task\'s recording');
  });
});
