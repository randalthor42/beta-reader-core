import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { main, parseArgs } from '../scripts/simulate.js';
import { loadMemoryMapConfig } from '../src/memoryMap/config.js';
import { startServer } from './support/http.js';
import { loadSimulateConfig } from './support/simulate/config.js';
import { HttpDriver, ServiceDriver } from './support/simulate/drivers.js';
import { createSimulationApp, simulate } from './support/simulate/simulation.js';
import { generateStory } from './support/story/generator.js';

const SMALL = ['--chapters', '5', '--wordsPerChapter', '200-300', '--seed', '3'];
const ONE = [...SMALL, '--stories', '1'];

async function run(argv) {
  let out = '';
  let err = '';
  const code = await main(argv, { stdout: (t) => { out += t; }, stderr: (t) => { err += t; }, progress: false });
  return { code, out, err };
}

describe('npm run simulate (service level)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'simulate-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('runs two-pass-memory in-process on several stories, and every check of every story passes', async () => {
    const { defaults: { stories }, variations } = loadSimulateConfig();
    const { code, out } = await run([...SMALL]);
    assert.equal(code, 0, out);
    assert.match(out, new RegExp(`^SIMULATION: two-pass-memory on mock-pro · ${stories} stories$`, 'm'));
    assert.match(out, /mode {7}service \(in-process\)/);
    for (let n = 1; n <= stories; n += 1) {
      const label = variations[(n - 1) % variations.length].label;
      assert.match(out, new RegExp(`^STORY ${n} .* · seed ${2 + n} · ${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n {2}PASS {2}\\d+ passed, 0 failed`, 'm'), `story ${n}`);
    }
    assert.match(out, new RegExp(`RESULT: PASS · ${stories}/${stories} stories passed · \\d+ checks passed, 0 failed, 0 info`));
  });

  it('prints the full scorecard for a single story', async () => {
    const { code, out } = await run([...ONE]);
    assert.equal(code, 0, out);
    assert.match(out, /^SIMULATION: two-pass-memory on mock-pro$/m);
    assert.match(out, /RESULT: PASS · \d+ passed, 0 failed, 0 info/);
    for (const area of ['API', 'RUN', 'REPORT', 'MEMORY']) assert.match(out, new RegExp(`^${area}$`, 'm'));
    assert.match(out, /PASS {2}the budget fell by exactly the logged cost/);
  });

  it('gives every story its own variation and seed, with command-line story options applied to all', async () => {
    const { code, out } = await run([...SMALL, '--stories', '3', '--kit', 'orbital-station', '--json']);
    assert.equal(code, 0);
    const result = JSON.parse(out);
    const { variations } = loadSimulateConfig();
    assert.equal(result.passed, true);
    assert.deepEqual(result.stories.map((s) => s.options.seed), [3, 4, 5]);
    assert.deepEqual(result.stories.map((s) => s.variation), variations.slice(0, 3).map((v) => v.label));
    assert.ok(result.stories.every((s) => s.options.kit === 'orbital-station' && s.options.chapters === 5));
    assert.equal(new Set(result.stories.map((s) => s.title)).size, 3, 'three different stories');
    assert.ok(result.stories.every((s) => s.passed && s.checks.every((c) => c.status === 'pass')));
  });

  it('prints a JSON result with exact map scores for the oracle extractor', async () => {
    const { code, out } = await run([...ONE, '--json']);
    assert.equal(code, 0);
    const result = JSON.parse(out);
    assert.equal(result.passed, true);
    assert.equal(result.settings.mode, 'service');
    const [story] = result.stories;
    assert.deepEqual([story.metrics.entityRecall, story.metrics.entityPrecision, story.metrics.presenceExact], [1, 1, 1]);
    assert.ok(story.checks.every((c) => c.status === 'pass'));
  });

  it('reports the heuristic extractor\'s accuracy as info, without failing', async () => {
    const { code, out } = await run([...ONE, '--extractor', 'heuristic', '--json']);
    assert.equal(code, 0);
    const [story] = JSON.parse(out).stories;
    assert.ok(story.checks.filter((c) => c.area === 'memory' && c.status === 'info').length >= 3);
    assert.ok(story.metrics.entityRecall < 1);
  });

  it('simulates one-pass-memory too, with no map checks', async () => {
    const { code, out } = await run([...ONE, '--strategy', 'one-pass-memory', '--json']);
    assert.equal(code, 0);
    assert.ok(!JSON.parse(out).stories[0].checks.some((c) => c.area === 'memory'));
  });

  it('fails with exit code 2 when a check fails, and passes when the failure is expected', async () => {
    const failing = await run([...ONE, '--fail', '2:9:server_error:review', '--quiet']);
    assert.equal(failing.code, 2);
    assert.match(failing.out, /FAIL {2}run completed/);
    assert.match(failing.out, /RESULT: FAIL/);
    const expected = await run([...ONE, '--fail', '2:9:server_error:review', '--expect', 'failed', '--quiet']);
    assert.equal(expected.code, 0);
    assert.match(expected.out, /PASS {2}the reservation was released/);
  });

  it('injects failures into every story, and lists the checks that failed under each', async () => {
    const expected = await run([...SMALL, '--stories', '2', '--fail', '1:9:bad_request:extract', '--expect', 'failed', '--json']);
    assert.equal(expected.code, 0);
    assert.deepEqual(JSON.parse(expected.out).stories.map((s) => s.passed), [true, true]);
    const failing = await run([...SMALL, '--stories', '2', '--fail', '1:9:bad_request:extract']);
    assert.equal(failing.code, 2);
    assert.equal(failing.out.match(/^ {2}FAIL {2}run · run completed/gm)?.length, 2);
    assert.match(failing.out, /RESULT: FAIL · 0\/2 stories passed/);
  });

  it('retries transient failures and still passes', async () => {
    const { code, out } = await run([...ONE, '--fail', '1:2:rate_limit:extract', '--fail', '2:1:malformed:review', '--json']);
    assert.equal(code, 0);
    assert.equal(JSON.parse(out).stories[0].metrics.failedCalls, 3);
  });

  it('saves a summary, and per story the scorecard, reports, map and ground truth, with --out', async () => {
    const out = join(dir, 'saved');
    assert.equal((await run([...SMALL, '--stories', '2', '--out', out, '--quiet'])).code, 0);
    for (const story of ['story-1', 'story-2']) {
      for (const file of ['scorecard.json', 'bible.json', 'map.json', 'report.json', 'report.md', 'report.html', 'report.csv', 'report.txt']) {
        assert.ok(existsSync(join(out, story, file)), `${story}/${file}`);
      }
      assert.equal(JSON.parse(readFileSync(join(out, story, 'scorecard.json'), 'utf8')).passed, true);
    }
    const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8'));
    assert.equal(summary.passed, true);
    assert.deepEqual(summary.stories.map((s) => [s.folder, s.seed]), [['story-1', 3], ['story-2', 4]]);
  });

  it('rejects bad arguments and configuration with exit code 1', async () => {
    const cases = [
      [['--chapterz', '3'], /Unknown option --chapterz/],
      [['--extractor', 'psychic'], /--extractor must be one of oracle, heuristic/],
      [['--expect', 'maybe'], /--expect must be one of completed, failed/],
      [['--latency', 'fast'], /--latency must be a whole number/],
      [['--stories', '0'], /--stories must be from 1 to 50/],
      [['--review-latency', '5'], /Unknown option --review-latency/],
      [['--url', 'http://127.0.0.1:1', '--extract-latency', '5'], /--extract-latency configures the local app and cannot be used with --url/],
      [['--model'], /--model needs a value/],
      [['--url', 'http://127.0.0.1:1', '--latency', '5'], /--latency configures the local app and cannot be used with --url/],
      [['--fail', '1:x:timeout'], /Invalid failure spec/],
      [['--chapters', '0'], /chapters: must be an integer >= 1/],
    ];
    for (const [argv, message] of cases) {
      const { code, err } = await run(argv);
      assert.equal(code, 1, argv.join(' '));
      assert.match(err, message, argv.join(' '));
    }
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, JSON.stringify({ defaults: { pollMs: 0, stories: 0 }, variations: [{ label: 'x', story: { seed: 4, colour: 'red' } }] }));
    const config = await run(['--simulate-config', bad]);
    assert.equal(config.code, 1);
    assert.match(config.err, /defaults\.pollMs: must be a whole number >= 1/);
    assert.match(config.err, /defaults\.stories: must be a whole number from 1 to 50/);
    assert.match(config.err, /variations\[0\]\.story\.seed: is set per story/);
    assert.match(config.err, /variations\[0\]\.story\.colour: is not a story option/);
  });

  it('treats story options like npm run story', () => {
    const { flags, story } = parseArgs(['--chapters', '7', '--wordsPerChapter', '100-200', '--tableOfContents', '--http', '--concurrency', '3']);
    assert.deepEqual(story, { chapters: 7, wordsPerChapter: [100, 200], tableOfContents: true });
    assert.equal(flags.http, true);
    assert.equal(flags.concurrency, 3);
  });
});

describe('simulation drivers', () => {
  it('produce the same checks and the same map through the services and through HTTP', async () => {
    const story = generateStory({ seed: 11, chapters: 6, wordsPerChapter: [200, 300] });
    const config = loadSimulateConfig();
    const settings = {
      mode: 'parity', modelKey: 'mock-pro', strategy: 'two-pass-memory', extractor: 'oracle', format: 'docx', expect: 'completed',
      pollMs: 5, timeoutMs: 60_000, reportFormats: config.checks.reportFormats, dormantViewBudget: config.checks.dormantViewBudget,
      dormantRule: loadMemoryMapConfig().view.dormant,
    };
    const local = () => createSimulationApp({ story, extractor: 'oracle', latencyMs: 0, failures: [], retryDelayMs: 0 });

    const service = local();
    const viaService = await simulate({ driver: new ServiceDriver(service.app), story, settings, instrumentation: service.instrumentation });
    const http = local();
    const api = await startServer(http.app);
    let viaHttp;
    try {
      viaHttp = await simulate({ driver: new HttpDriver(api.base), story, settings, instrumentation: http.instrumentation });
    } finally {
      await api.close();
    }
    const summary = (result) => result.checks.map((c) => `${c.area} ${c.status} ${c.label}`);
    assert.deepEqual(summary(viaHttp), summary(viaService));
    assert.ok(viaService.passed && viaHttp.passed);
    assert.deepEqual(viaHttp.artifacts.map, viaService.artifacts.map);
  });
});
