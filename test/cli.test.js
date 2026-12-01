import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { testRuns } from '../scripts/test.js';
import { main } from '../src/cli.js';
import { createMemoryLogger } from '../src/shared/runtime.js';
import { samplePath } from './helpers.js';

describe('CLI', () => {
  const dir = mkdtempSync(join(tmpdir(), 'beta-reader-cli-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  // Most tests keep log entries in memory and assert on them; the tests of the
  // terminal behaviour below use the real log system with a temporary directory.
  async function cli(args) {
    let output = '';
    const { logger, entries } = createMemoryLogger();
    const code = await main(args, { stdout: (text) => { output += text; }, logger });
    return { code, output, logs: entries };
  }

  async function cliWithLogFiles(args, { fileLevels } = {}) {
    let output = '';
    let errors = '';
    const directory = join(dir, `logs-${Math.random().toString(36).slice(2)}`);
    const appConfig = { components: { log: { directory, ...(fileLevels && { defaults: { levels: fileLevels } }) } } };
    const code = await main(args, { stdout: (text) => { output += text; }, stderr: (text) => { errors += text; }, appConfig });
    return { code, output, errors, directory };
  }

  it('keeps warnings off the terminal by default, and says how many were logged and how to read them', async () => {
    const args = ['run', samplePath('the-lantern-keeper.txt'), '--model', 'mock-lite', '--fail', '2:2:rate_limit', '--format', 'txt'];
    const quiet = await cliWithLogFiles(args);
    assert.equal(quiet.code, 0);
    assert.equal(quiet.errors, '4 warnings logged. Read them: npm run logs -- show app --level warn,danger (or rerun with --verbose)\n');
    const file = readdirSync(join(quiet.directory, 'app')).map((name) => readFileSync(join(quiet.directory, 'app', name), 'utf8')).join('');
    assert.equal(file.match(/WARN .*(ai\.call_failed|job\.attempt_failed)/g).length, 4, 'every warning is in the log file');

    const verbose = await cliWithLogFiles([...args, '--verbose']);
    assert.equal(verbose.errors.match(/^.* WARN {4}\[app\] (ai\.call_failed|job\.attempt_failed) /gm).length, 4);
    assert.doesNotMatch(verbose.errors, /logged\. Read them/);
    const timeless = (text) => text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TIME');
    assert.equal(timeless(verbose.output), timeless(quiet.output), 'the same report either way');
  });

  it('names every channel with held-back entries, errors first, and skips the hint when nothing was logged', async () => {
    const failing = await cliWithLogFiles(['run', samplePath('the-lantern-keeper.txt'), '--model', 'mock-pro', '--strategy', 'two-pass-memory', '--fail', '2:9:server_error:extract']);
    assert.equal(failing.code, 2);
    assert.match(failing.errors, /^\d+ errors? and \d+ warnings? logged\. Read them: npm run logs -- show app --level warn,danger · npm run logs -- show memory-map --level warn,danger/);
    const clean = await cliWithLogFiles(['run', samplePath('the-lantern-keeper.txt'), '--model', 'mock-lite', '--format', 'txt']);
    assert.equal(clean.errors, '');
    const off = await cliWithLogFiles(['run', samplePath('the-lantern-keeper.txt'), '--model', 'mock-lite', '--fail', '1:1:timeout'], { fileLevels: ['info'] });
    assert.equal(off.errors, '2 warnings held back (not all are written to log files): rerun with --verbose to see them\n');
  });

  it('runs a manuscript and writes a report file', async () => {
    const out = join(dir, 'report.md');
    const { code, output, logs } = await cli(['run', samplePath('the-lantern-keeper.txt'), '--model', 'mock-lite', '--fail', '0:1:timeout', '--out', out]);
    assert.equal(code, 0);
    assert.match(output, /completed · 7 provider calls \(6 ok, 1 failed\)/);
    assert.ok(logs.some((e) => e.event === 'job.attempt_failed' && e.kind === 'timeout' && e.willRetry), 'the retried timeout is logged');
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

  it('runs the two-pass memory strategy with a concurrency option', async () => {
    const { code, output } = await cli(['run', samplePath('the-lantern-keeper.txt'), '--model', 'mock-pro', '--strategy', 'two-pass-memory', '--concurrency', '2', '--format', 'txt']);
    assert.equal(code, 0);
    assert.match(output, /completed · 10 provider calls/);
    assert.match(output, /strategy two-pass-memory/);
    assert.match(output, /STORY MEMORY\nCharacters:/);
    await assert.rejects(cli(['run', samplePath('the-lantern-keeper.txt'), '--model', 'mock-pro', '--strategy', 'two-pass-memory', '--concurrency', '0']), /concurrency must be a whole number from 1 to 16/);
  });

  it('prints estimates and exits non-zero for failed runs', async () => {
    assert.match((await cli(['estimate', samplePath('the-lantern-keeper.txt'), '--model', 'mock-pro'])).output, /Total: \$\d/);
    const failed = await cli(['run', samplePath('ash-and-ember.md'), '--model', 'mock-lite', '--fail', '0:1:bad_request']);
    assert.equal(failed.code, 2);
    assert.match(failed.output, /failed/);
    assert.ok(failed.logs.some((e) => e.level === 'danger' && e.event === 'run.failed'), 'the failure is logged');
  });
});

describe('npm test layers (scripts/test.js)', () => {
  it('runs each layer\'s files in parallel, then the timing tests on their own, with node test flags before the files', () => {
    const timing = ['--test', '--test-concurrency=1', 'test/timing/**/*.test.js'];
    assert.deepEqual(testRuns('all'), [['--test', 'test/*.test.js', 'test/api/**/*.test.js'], timing]);
    assert.deepEqual(testRuns('services'), [['--test', 'test/*.test.js'], timing]);
    assert.deepEqual(testRuns('api', ['--test-name-pattern=contract']), [['--test', '--test-name-pattern=contract', 'test/api/**/*.test.js']]);
    assert.deepEqual(testRuns('services', ['--test-reporter=spec'])[1], ['--test', '--test-concurrency=1', '--test-reporter=spec', 'test/timing/**/*.test.js']);
    assert.deepEqual(testRuns('api', ['test/api/contract.test.js', '--test-reporter=spec']), [['--test', '--test-reporter=spec', 'test/api/contract.test.js']]);
    assert.throws(() => testRuns('bogus'), /Unknown test layer "bogus"/);
  });

  it('leaves no test file out of npm test', () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const files = (dir) => readdirSync(join(root, dir), { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.test.js') ? [join(dir, e.name).split('\\').join('/')] : []));
    const covered = (file) => /^test\/[^/]+\.test\.js$/.test(file) || file.startsWith('test/api/') || file.startsWith('test/timing/');
    const all = files('test');
    assert.ok(all.length > 30);
    assert.deepEqual(all.filter((file) => !covered(file)), []);
    assert.ok(all.some((file) => file.startsWith('test/timing/')), 'the timing tests exist');
  });
});
