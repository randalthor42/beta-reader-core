import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createServer } from '../../src/http/server.js';
import { createTestApp, ingestSample } from '../helpers.js';
import { echoModule } from '../support/echoModule.js';

describe('module seams over HTTP', () => {
  let server;
  let base;
  let app;
  before(async () => {
    ({ app } = createTestApp({ modules: [echoModule()] }));
    server = createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((resolve) => server.close(resolve)));
  const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('serve module routes and pass strategy options through POST /runs', async () => {
    const { manuscript } = ingestSample(app);
    assert.equal((await post('/runs', { manuscriptId: manuscript.id, modelKey: 'mock-lite', strategy: 'two-pass-echo', options: 'loud' })).status, 400);
    assert.equal((await post('/runs', { manuscriptId: manuscript.id, modelKey: 'mock-lite', strategy: 'two-pass-echo', options: { speed: 1 } })).status, 400);
    const started = await post('/runs', { manuscriptId: manuscript.id, modelKey: 'mock-lite', strategy: 'two-pass-echo', options: { loud: true } });
    assert.equal(started.status, 202);
    const { id } = await started.json();
    let run;
    for (let i = 0; i < 200 && run?.status !== 'completed'; i += 1) {
      run = await (await fetch(`${base}/runs/${id}`)).json();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.deepEqual(Object.keys(run.jobsByPass).sort(), ['echo', 'review']);
    const echoes = await (await fetch(`${base}/runs/${id}/echoes`)).json();
    assert.equal(echoes.length, run.jobsByPass.echo.succeeded);
  });
});
