import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createTestApp, sampleContent, tinyCatalog } from '../helpers.js';
import { startServer } from '../support/http.js';
import { STORY_FORMATS, uploadBody } from '../support/story/formats.js';
import { generateStory } from '../support/story/generator.js';

/**
 * The HTTP API contract, route by route: status codes, response shapes,
 * content types and every error status the API documents.
 */

const json = async (response) => ({ status: response.status, body: await response.json() });

async function finish(api, id) {
  for (let i = 0; i < 300; i += 1) {
    const { body } = await api.get(`/runs/${id}`);
    if (body.status === 'completed' || body.status === 'failed') return body;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`run ${id} did not finish`);
}

describe('API contract: service routes', () => {
  let api;
  const story = generateStory({ seed: 40, chapters: 4, wordsPerChapter: [200, 300] });
  before(async () => { api = await startServer(createTestApp().app); });
  after(() => api.close());

  it('GET /health', async () => {
    const response = await fetch(`${api.base}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.match(response.headers.get('content-type'), /^application\/json/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  });

  it('GET /strategies and GET /budgets', async () => {
    const strategies = (await api.get('/strategies')).body;
    assert.ok(strategies.every((s) => typeof s.name === 'string' && typeof s.description === 'string'));
    const budgets = (await api.get('/budgets')).body;
    for (const budget of budgets) {
      assert.deepEqual(Object.keys(budget).sort(), ['available', 'held', 'heldReservations', 'providerKey', 'remaining', 'reservations', 'spent']);
    }
  });

  it('GET /models lists active models, and with a manuscript their estimates per strategy', async () => {
    const models = (await api.get('/models')).body;
    assert.deepEqual(models.map((m) => m.key), ['mock-lite', 'mock-pro', 'replay-lite'], 'retired models are left out');
    assert.deepEqual(Object.keys(models[0]).sort(), ['contextSize', 'displayName', 'key', 'provider']);
    const { body } = await json(await api.post('/manuscripts', uploadBody(story, 'txt')));
    for (const strategy of ['one-pass-memory', 'two-pass-memory']) {
      const priced = (await api.get(`/models?manuscriptId=${body.manuscript.id}&strategy=${strategy}`)).body;
      assert.ok(priced.every((m) => m.supported === true && Number.isInteger(m.totalMicros) && typeof m.affordable === 'boolean'), strategy);
    }
    assert.equal((await api.get(`/models?manuscriptId=${body.manuscript.id}&strategy=nope`)).status, 404);
    assert.equal((await api.get('/models?manuscriptId=man_9999')).status, 404);
  });

  it('POST /manuscripts accepts every upload format, as text or base64', async () => {
    for (const format of Object.keys(STORY_FORMATS)) {
      const { status, body } = await json(await api.post('/manuscripts', uploadBody(story, format)));
      assert.equal(status, 201, format);
      assert.equal(body.manuscript.text, undefined, 'the text is not echoed back');
      assert.deepEqual(body.chapters.map((c) => c.title), story.chapters.map((c) => c.heading), format);
    }
    const titled = await json(await api.post('/manuscripts', { fileName: 'x.txt', text: story.text, title: 'My Title' }));
    assert.equal(titled.body.manuscript.title, 'My Title');
  });

  it('POST /manuscripts rejects bad uploads', async () => {
    const cases = [
      [{}, 400, /Missing fields: fileName/],
      [{ fileName: 'a.txt' }, 400, /Provide "text" or "contentBase64"/],
      [{ fileName: '../../etc/passwd', text: 'x' }, 400, /Invalid file name/],
      [{ fileName: 'a.exe', text: 'x' }, 400, /Unsupported file type/],
      [{ fileName: 'a.txt', text: '   ' }, 400, /Manuscript is empty/],
    ];
    for (const [body, status, message] of cases) {
      const reply = await json(await api.post('/manuscripts', body));
      assert.equal(reply.status, status, JSON.stringify(body));
      assert.match(reply.body.error.message, message);
      assert.equal(reply.body.error.code, 'VALIDATION_ERROR');
    }
    const broken = await fetch(`${api.base}/manuscripts`, { method: 'POST', body: '{nope' });
    assert.equal(broken.status, 400);
  });

  it('GET /manuscripts/:id and GET /manuscripts/:id/stats', async () => {
    const { body } = await json(await api.post('/manuscripts', uploadBody(story, 'md')));
    const got = (await api.get(`/manuscripts/${body.manuscript.id}`)).body;
    assert.equal(got.manuscript.id, body.manuscript.id);
    assert.equal(got.manuscript.text, undefined);
    assert.equal(got.chapters.length, story.chapters.length);
    const stats = (await api.get(`/manuscripts/${body.manuscript.id}/stats`)).body;
    assert.equal(stats.chapters.length, story.chapters.length);
    assert.ok(stats.overall.words > 0);
    assert.equal((await api.get('/manuscripts/man_9999')).status, 404);
    assert.equal((await api.get('/manuscripts/man_9999/stats')).status, 404);
  });

  it('POST /manuscripts/:id/estimate prices a model and strategy, and rejects bad requests', async () => {
    const { body } = await json(await api.post('/manuscripts', uploadBody(story, 'txt')));
    const id = body.manuscript.id;
    const estimate = await json(await api.post(`/manuscripts/${id}/estimate`, { modelKey: 'mock-pro', strategy: 'two-pass-memory', options: { concurrency: 2 } }));
    assert.equal(estimate.status, 200);
    assert.equal(estimate.body.calls, estimate.body.splits * 2);
    assert.deepEqual(Object.keys(estimate.body.byPass), ['extract', 'review']);
    assert.equal(estimate.body.byChapter.length, story.chapters.length);
    const errors = [
      [{}, 400], [{ modelKey: 'mock-legacy' }, 400], [{ modelKey: 'nope' }, 404], [{ modelKey: 'mock-pro', strategy: 'nope' }, 404],
      [{ modelKey: 'mock-pro', options: [] }, 400], [{ modelKey: 'mock-pro', strategy: 'one-pass-memory', options: { concurrency: 2 } }, 400],
    ];
    for (const [request, status] of errors) assert.equal((await api.post(`/manuscripts/${id}/estimate`, request)).status, status, JSON.stringify(request));
    assert.equal((await api.post('/manuscripts/man_9999/estimate', { modelKey: 'mock-pro' })).status, 404);
  });

  it('POST /runs queues a run; GET /runs/:id reports progress, jobs per pass and usage', async () => {
    const { body } = await json(await api.post('/manuscripts', uploadBody(story, 'txt')));
    const started = await json(await api.post('/runs', { manuscriptId: body.manuscript.id, modelKey: 'mock-pro', strategy: 'two-pass-memory' }));
    assert.equal(started.status, 202);
    assert.equal(started.body.status, 'queued');
    assert.deepEqual(started.body.options, { concurrency: 4 });
    const run = await finish(api, started.body.id);
    assert.equal(run.status, 'completed');
    assert.deepEqual(Object.keys(run.jobsByPass).sort(), ['extract', 'review']);
    assert.deepEqual(Object.keys(run.usage).sort(), ['calls', 'costMicros', 'failedCalls', 'inputTokens', 'okCalls', 'outputTokens']);
    assert.ok(run.actualMicros > 0 && run.actualMicros <= run.estimatedMicros);
    assert.equal((await api.post('/runs', { manuscriptId: body.manuscript.id })).status, 400);
    assert.equal((await api.post('/runs', { manuscriptId: 'man_9999', modelKey: 'mock-pro' })).status, 404);
  });

  it('GET /runs lists newest first, with filters and a checked limit', async () => {
    const { body } = await json(await api.post('/manuscripts', uploadBody(story, 'txt')));
    const ids = [];
    for (let i = 0; i < 2; i += 1) ids.push((await json(await api.post('/runs', { manuscriptId: body.manuscript.id, modelKey: 'mock-lite' }))).body.id);
    await Promise.all(ids.map((id) => finish(api, id)));
    const mine = (await api.get(`/runs?manuscriptId=${body.manuscript.id}`)).body;
    assert.deepEqual(mine.map((r) => r.id), [...ids].reverse());
    assert.ok(mine.every((r) => r.manuscriptTitle === body.manuscript.title && r.calls > 0));
    assert.equal((await api.get(`/runs?manuscriptId=${body.manuscript.id}&limit=1`)).body.length, 1);
    assert.ok((await api.get('/runs?status=completed')).body.every((r) => r.status === 'completed'));
    for (const limit of ['0', '501', 'abc', '2.5']) assert.equal((await api.get(`/runs?limit=${limit}`)).status, 400, limit);
  });

  it('GET /runs/:id/report renders every format with its content type', async () => {
    const { body } = await json(await api.post('/manuscripts', uploadBody(story, 'txt')));
    const run = await finish(api, (await json(await api.post('/runs', { manuscriptId: body.manuscript.id, modelKey: 'mock-lite' }))).body.id);
    const types = { json: /application\/json/, md: /text\/markdown/, html: /text\/html/, csv: /text\/csv/, txt: /text\/plain/ };
    for (const [format, type] of Object.entries(types)) {
      const response = await fetch(`${api.base}/runs/${run.id}/report?format=${format}`);
      assert.equal(response.status, 200, format);
      assert.match(response.headers.get('content-type'), type, format);
      assert.ok((await response.text()).length > 100, format);
    }
    assert.equal((await api.get(`/runs/${run.id}/report?format=pdf`)).status, 404);
    assert.equal((await api.get('/runs/run_9999/report')).status, 404);
  });

  it('answers 404 for unknown routes and methods', async () => {
    assert.equal((await api.get('/nowhere')).status, 404);
    const del = await fetch(`${api.base}/runs/run_0001`, { method: 'DELETE' });
    assert.equal(del.status, 404);
    assert.match((await del.json()).error.message, /No route for DELETE \/runs\/run_0001/);
  });
});

describe('API contract: money and failures', () => {
  it('answers 402 when the provider budget cannot cover the estimate, leaving nothing behind', async () => {
    const { app } = createTestApp({ catalog: tinyCatalog('0.001') });
    const api = await startServer(app);
    try {
      const { manuscript } = (await json(await api.post('/manuscripts', { fileName: 'l.txt', contentBase64: sampleContent('the-lantern-keeper.txt').toString('base64') }))).body;
      const estimate = (await json(await api.post(`/manuscripts/${manuscript.id}/estimate`, { modelKey: 'mock-lite' }))).body;
      assert.equal(estimate.affordable, false);
      const refused = await json(await api.post('/runs', { manuscriptId: manuscript.id, modelKey: 'mock-lite' }));
      assert.equal(refused.status, 402);
      assert.equal(refused.body.error.code, 'BUDGET_EXCEEDED');
      assert.deepEqual((await api.get('/runs')).body, []);
    } finally {
      await api.close();
    }
  });

  it('answers 409 for the report of a run that failed', async () => {
    const { app } = createTestApp({ failures: [{ globalIndex: 0, times: 9, kind: 'bad_request' }] });
    const api = await startServer(app);
    try {
      const { manuscript } = (await json(await api.post('/manuscripts', { fileName: 'l.txt', contentBase64: sampleContent('the-lantern-keeper.txt').toString('base64') }))).body;
      const run = await finish(api, (await json(await api.post('/runs', { manuscriptId: manuscript.id, modelKey: 'mock-lite' }))).body.id);
      assert.equal(run.status, 'failed');
      assert.equal(run.error.code, 'PROVIDER_ERROR');
      const report = await api.get(`/runs/${run.id}/report`);
      assert.equal(report.status, 409);
      assert.equal(report.body.error.code, 'CONFLICT');
      assert.ok((await api.get('/budgets')).body.every((b) => b.heldReservations === 0), 'the reservation was released');
    } finally {
      await api.close();
    }
  });

  it('answers 413 for bodies over the limit', async () => {
    const { app } = createTestApp();
    const api = await startServer(app, { maxBodyBytes: 2048 });
    try {
      const reply = await json(await api.post('/manuscripts', { fileName: 'a.txt', text: 'x'.repeat(4096) }));
      assert.equal(reply.status, 413);
      assert.equal(reply.body.error.code, 'PAYLOAD_TOO_LARGE');
    } finally {
      await api.close();
    }
  });
});
