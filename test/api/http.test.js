import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createServer } from '../../src/http/server.js';
import { createTestApp, sampleContent } from '../helpers.js';

describe('HTTP API', () => {
  let server;
  let base;
  before(async () => {
    const { app } = createTestApp();
    server = createServer(app, { maxBodyBytes: 64 * 1024 });
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((resolve) => server.close(resolve)));

  const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  async function waitForRun(id) {
    for (let i = 0; i < 100; i += 1) {
      const run = await (await fetch(`${base}/runs/${id}`)).json();
      if (run.status === 'completed' || run.status === 'failed') return run;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('run did not finish');
  }

  it('uploads, estimates, runs and serves a report', async () => {
    const upload = await post('/manuscripts', { fileName: 'lantern.txt', contentBase64: sampleContent('the-lantern-keeper.txt').toString('base64') });
    assert.equal(upload.status, 201);
    const { manuscript, chapters } = await upload.json();
    assert.equal(chapters.length, 5);
    assert.equal(manuscript.text, undefined, 'full text is not echoed back');

    const estimate = await (await post(`/manuscripts/${manuscript.id}/estimate`, { modelKey: 'mock-lite' })).json();
    assert.equal(estimate.splits, 6);

    const started = await post('/runs', { manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    assert.equal(started.status, 202);
    const run = await waitForRun((await started.json()).id);
    assert.equal(run.status, 'completed');

    const html = await fetch(`${base}/runs/${run.id}/report?format=html`);
    assert.match(html.headers.get('content-type'), /text\/html/);
    assert.match(await html.text(), /Chapter Four: What the Tide Took/);
  });

  it('maps errors to status codes', async () => {
    assert.equal((await post('/manuscripts', { fileName: 'a.exe', text: 'x' })).status, 400);
    assert.equal((await post('/manuscripts', {})).status, 400);
    assert.equal((await fetch(`${base}/runs/run_9999`)).status, 404);
    assert.equal((await fetch(`${base}/nowhere`)).status, 404);
    assert.equal((await post('/manuscripts', { fileName: 'a.txt', text: 'x'.repeat(70 * 1024) })).status, 413);
    const bad = await fetch(`${base}/manuscripts`, { method: 'POST', body: '{nope' });
    assert.equal(bad.status, 400);
  });

  it('lists models, strategies and budgets', async () => {
    assert.ok((await (await fetch(`${base}/models`)).json()).some((m) => m.key === 'mock-pro'));
    assert.deepEqual((await (await fetch(`${base}/strategies`)).json()).map((s) => s.name), ['one-pass-memory', 'two-pass-memory']);
    assert.ok((await (await fetch(`${base}/budgets`)).json()).every((b) => b.available >= 0));
  });
});
