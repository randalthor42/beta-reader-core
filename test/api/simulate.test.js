import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createServer } from 'node:http';
import { main } from '../../scripts/simulate.js';
import { startServer } from '../support/http.js';
import { createSimulationApp } from '../support/simulate/simulation.js';
import { generateStory } from '../support/story/generator.js';

const SMALL = ['--chapters', '5', '--wordsPerChapter', '200-300', '--seed', '8'];
const ONE = [...SMALL, '--stories', '1'];

async function run(argv) {
  let out = '';
  let err = '';
  const code = await main(argv, { stdout: (t) => { out += t; }, stderr: (t) => { err += t; }, progress: false });
  return { code, out, err };
}

describe('npm run simulate:http (API level)', () => {
  it('runs several stories through one temporary server, passes every check, and stops the server', async () => {
    const { code, out } = await run(['--http', ...SMALL, '--stories', '3', '--latency', '4', '--concurrency', '2']);
    assert.equal(code, 0, out);
    const [, base] = out.match(/temporary server (http:\/\/\S+) \(stopped when finished\)/);
    assert.match(out, /latency {4}review call 4 ms · extraction call 2 ms/);
    assert.equal(out.match(/^ {2}PASS {2}\d+ passed, 0 failed .* · up to 2 calls at once/gm)?.length, 3);
    assert.match(out, /RESULT: PASS · 3\/3 stories passed · \d+ checks passed, 0 failed, 0 info/);
    await assert.rejects(fetch(`${base}/health`), /fetch failed/, 'the temporary server is gone');
  });

  it('goes through every upload format', async () => {
    for (const format of ['txt', 'md', 'html', 'rtf', 'docx', 'odt', 'epub']) {
      const { code, out } = await run(['--http', ...ONE, '--format', format, '--json']);
      assert.equal(code, 0, `${format}: ${out}`);
      assert.equal(JSON.parse(out).settings.mode, 'http');
    }
  });

  it('passes when a permanent failure is expected, and fails with exit code 2 when it is not', async () => {
    assert.equal((await run(['--http', ...ONE, '--fail', '1:9:bad_request:extract', '--expect', 'failed', '--quiet'])).code, 0);
    const failing = await run(['--http', ...ONE, '--fail', '1:9:bad_request:extract', '--quiet']);
    assert.equal(failing.code, 2);
    assert.match(failing.out, /RESULT: FAIL/);
  });

  it('explains a port that is already taken, with exit code 1', async () => {
    const blocker = createServer();
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    try {
      const { code, err } = await run(['--http', ...ONE, '--port', String(blocker.address().port)]);
      assert.equal(code, 1);
      assert.match(err, /Could not start the simulation: listen EADDRINUSE/);
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });
});

describe('npm run simulate:http -- --url (a running server)', () => {
  let api;
  before(async () => {
    const story = generateStory({ seed: 8, chapters: 5, wordsPerChapter: [200, 300] });
    api = await startServer(createSimulationApp({ story, extractor: 'heuristic', latencyMs: 0, failures: [], retryDelayMs: 0 }).app);
  });
  after(() => api.close());

  it('uses the server as it is, reporting map accuracy as info', async () => {
    const { code, out } = await run(['--url', api.base, ...SMALL, '--stories', '2', '--json']);
    assert.equal(code, 0, out);
    const result = JSON.parse(out);
    assert.equal(result.settings.extractor, 'server');
    assert.equal(result.settings.latencyMs, undefined, 'the server\'s latency is its own');
    assert.equal(result.stories.length, 2);
    for (const { checks } of result.stories) {
      assert.ok(checks.filter((c) => c.area === 'memory').every((c) => c.status !== 'fail'));
      assert.ok(!checks.some((c) => c.label.startsWith('reviews ran while')), 'no instrumentation for a remote server');
      assert.ok(checks.some((c) => c.label === 'the budget fell by exactly the logged cost' && c.status === 'pass'));
    }
  });

  it('reports an unreachable server with exit code 2', async () => {
    const closed = await startServer(createSimulationApp({ story: generateStory({ seed: 1, chapters: 3 }), extractor: 'heuristic', latencyMs: 0, failures: [], retryDelayMs: 0 }).app);
    const url = closed.base;
    await closed.close();
    const { code, err } = await run(['--url', url, ...SMALL]);
    assert.equal(code, 2);
    assert.match(err, new RegExp(`Simulation failed: Could not reach ${url.replace(/[.]/g, '\\.')} \\(ECONNREFUSED\\)`));
  });
});
