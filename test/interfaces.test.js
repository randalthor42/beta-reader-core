import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { main } from '../src/cli.js';
import { createServer } from '../src/http/server.js';
import { createTestApp, sampleContent, samplePath } from './helpers.js';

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
    assert.deepEqual((await (await fetch(`${base}/strategies`)).json()).map((s) => s.name), ['one-pass-memory']);
    assert.ok((await (await fetch(`${base}/budgets`)).json()).every((b) => b.available >= 0));
  });
});

describe('CLI', () => {
  const dir = mkdtempSync(join(tmpdir(), 'beta-reader-cli-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  async function cli(args) {
    let output = '';
    const code = await main(args, { stdout: (text) => { output += text; } });
    return { code, output };
  }

  it('runs a manuscript and writes a report file', async () => {
    const out = join(dir, 'report.md');
    const { code, output } = await cli(['run', samplePath('the-lantern-keeper.txt'), '--model', 'mock-lite', '--fail', '0:1:timeout', '--out', out]);
    assert.equal(code, 0);
    assert.match(output, /completed · 7 provider calls \(6 ok, 1 failed\)/);
    assert.match(readFileSync(out, 'utf8'), /## Chapter Five: Light Enough to Read By/);
  });

  it('persists runs in a JSON store and renders them later', async () => {
    const store = join(dir, 'store.json');
    const { output } = await cli(['run', samplePath('ash-and-ember.md'), '--model', 'mock-lite', '--store', store, '--out', join(dir, 'a.md')]);
    const runId = output.match(/Run (run_\d+)/)[1];
    const { code, output: html } = await cli(['report', runId, '--store', store, '--format', 'html']);
    assert.equal(code, 0);
    assert.match(html, /<title>Ash and Ember/);
  });

  it('prints estimates and exits non-zero for failed runs', async () => {
    assert.match((await cli(['estimate', samplePath('the-lantern-keeper.txt'), '--model', 'mock-pro'])).output, /Total: \$\d/);
    const failed = await cli(['run', samplePath('ash-and-ember.md'), '--model', 'mock-lite', '--fail', '0:1:bad_request']);
    assert.equal(failed.code, 2);
    assert.match(failed.output, /failed/);
  });
});
