import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { main as logsCommand, parseArgs as parseLogsArgs } from '../scripts/logs.js';
import { createApp } from '../src/app.js';
import { DEFAULT_APP_CONFIG_PATH, loadAppConfig, validateAppConfig } from '../src/config/appConfig.js';
import {
  BYTES_PER_MB, LEVELS, RotatingFile, buildEntry, createLogSystem, formatEntry, logSystemFromLogger, resolveChannels, validateLogConfig,
} from '../src/log/index.js';
import { getRenderer } from '../src/report/renderers.js';
import { createManualClock, createMemoryLogger } from '../src/shared/runtime.js';
import { MockProvider } from '../src/ai/providers/mockProvider.js';
import { ProviderRegistry } from '../src/ai/providers/providerRegistry.js';
import { generateStory } from './support/story/generator.js';

const root = mkdtempSync(join(tmpdir(), 'beta-reader-log-'));
after(() => rmSync(root, { recursive: true, force: true }));
let counter = 0;
const scratch = (label = 'case') => join(root, `${label}-${++counter}`);

/** Lines "n=<number> <padding>" of an exact byte length (newline included). */
const entry = (n, bytes = 20) => {
  const head = `n=${String(n).padStart(5, '0')} `;
  return head + 'x'.repeat(Math.max(0, bytes - head.length - 1));
};
const numbersIn = (path) => readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => Number(l.match(/n=(\d+)/)[1]));
const listFiles = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : []);
const baseConfig = (overrides = {}) => ({ ...loadAppConfig().components.log, ...overrides });

describe('log: rotating files', () => {
  it('creates the directory on the first write and writes to <name>-1.log', () => {
    const dir = join(scratch(), 'memory-map');
    const file = new RotatingFile({ directory: dir, name: 'memory-map', maxBytes: 100, maxFiles: 3 });
    assert.equal(existsSync(dir), false, 'nothing is created before something is logged');
    file.write(entry(1));
    assert.deepEqual(listFiles(dir), ['memory-map-1.log']);
    assert.deepEqual(numbersIn(file.path(1)), [1]);
  });

  it('starts the next file when an entry would not fit, and fills a file exactly to its limit', () => {
    const dir = scratch();
    const file = new RotatingFile({ directory: dir, name: 'app', maxBytes: 100, maxFiles: 3 });
    for (let n = 1; n <= 5; n += 1) file.write(entry(n));
    assert.deepEqual(listFiles(dir), ['app-1.log'], 'five 20-byte lines are exactly 100 bytes');
    file.write(entry(6));
    assert.deepEqual(listFiles(dir), ['app-1.log', 'app-2.log']);
    assert.deepEqual(numbersIn(file.path(2)), [6]);
  });

  it('deletes the oldest file and renumbers the rest once every file is full', () => {
    const dir = scratch();
    const file = new RotatingFile({ directory: dir, name: 'memory-map', maxBytes: 100, maxFiles: 3 });
    for (let n = 1; n <= 15; n += 1) file.write(entry(n));
    assert.deepEqual(file.files().map((f) => numbersIn(f.path)), [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10], [11, 12, 13, 14, 15]]);
    file.write(entry(16));
    assert.deepEqual(listFiles(dir), ['memory-map-1.log', 'memory-map-2.log', 'memory-map-3.log'], 'never more than maxFiles files');
    assert.deepEqual(file.files().map((f) => numbersIn(f.path)), [[6, 7, 8, 9, 10], [11, 12, 13, 14, 15], [16]], '-1 deleted, 2→1, 3→2, new -3');
    for (let n = 17; n <= 31; n += 1) file.write(entry(n));
    assert.deepEqual(file.files().map((f) => numbersIn(f.path)), [[21, 22, 23, 24, 25], [26, 27, 28, 29, 30], [31]]);
  });

  it('counts bytes, not characters', () => {
    const dir = scratch();
    const file = new RotatingFile({ directory: dir, name: 'utf8', maxBytes: 30, maxFiles: 2 });
    file.write('é😀é😀é😀'); // 6 characters: 3 × 2 + 3 × 4 = 18 bytes, + newline = 19 bytes
    file.write('é😀é😀é😀');
    assert.deepEqual(listFiles(dir), ['utf8-1.log', 'utf8-2.log'], '38 bytes do not fit in 30 (6 characters + newline would)');
    assert.equal(file.files()[0].size, 19);
  });

  it('gives an entry larger than the limit a file of its own', () => {
    const dir = scratch();
    const file = new RotatingFile({ directory: dir, name: 'big', maxBytes: 50, maxFiles: 3 });
    file.write(entry(1));
    file.write(entry(2, 200));
    file.write(entry(3));
    assert.deepEqual(file.files().map((f) => [numbersIn(f.path), f.size]), [[[1], 20], [[2], 200], [[3], 20]]);
  });

  it('keeps a single file when maxFiles is 1, replacing it when full', () => {
    const dir = scratch();
    const file = new RotatingFile({ directory: dir, name: 'one', maxBytes: 40, maxFiles: 1 });
    for (let n = 1; n <= 5; n += 1) file.write(entry(n));
    assert.deepEqual(listFiles(dir), ['one-1.log']);
    assert.deepEqual(numbersIn(file.path(1)), [5]);
  });

  it('resumes after a restart, appending to the newest file', () => {
    const dir = scratch();
    const first = new RotatingFile({ directory: dir, name: 'app', maxBytes: 100, maxFiles: 3 });
    for (let n = 1; n <= 7; n += 1) first.write(entry(n));
    const second = new RotatingFile({ directory: dir, name: 'app', maxBytes: 100, maxFiles: 3 });
    for (let n = 8; n <= 16; n += 1) second.write(entry(n));
    assert.deepEqual(second.files().map((f) => numbersIn(f.path)), [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10], [11, 12, 13, 14, 15], [16]].slice(1));
  });

  it('keeps the newest files, renumbered without gaps, when restarted with fewer files or after gaps', () => {
    const dir = scratch();
    mkdirSync(dir, { recursive: true });
    for (const [index, numbers] of [[1, [1]], [3, [3]], [4, [4]], [7, [7]]]) writeFileSync(join(dir, `app-${index}.log`), `${numbers.map((n) => entry(n)).join('\n')}\n`);
    writeFileSync(join(dir, 'app-x.log'), 'not ours\n');
    writeFileSync(join(dir, 'application-1.log'), 'not ours either\n');
    const file = new RotatingFile({ directory: dir, name: 'app', maxBytes: 100, maxFiles: 2 });
    assert.deepEqual(listFiles(dir), ['app-1.log', 'app-2.log', 'app-x.log', 'application-1.log'], 'foreign files are left alone');
    assert.deepEqual(file.files().map((f) => numbersIn(f.path)), [[4], [7]]);
    file.write(entry(8));
    assert.deepEqual(numbersIn(file.path(2)), [7, 8], 'writing continues in the newest file');
  });

  it('recreates its directory if it is deleted while running', () => {
    const dir = scratch();
    const file = new RotatingFile({ directory: dir, name: 'app', maxBytes: 1000, maxFiles: 2 });
    file.write(entry(1));
    rmSync(dir, { recursive: true, force: true });
    file.write(entry(2));
    assert.deepEqual(numbersIn(file.path(1)), [2]);
  });

  it('keeps its invariants over a long run of mixed entry sizes', () => {
    const dir = scratch();
    const maxBytes = 2000;
    const file = new RotatingFile({ directory: dir, name: 'long', maxBytes, maxFiles: 4 });
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let n = 1; n <= 10_000; n += 1) file.write(entry(n, 20 + Math.floor(random() * 150)));
    const files = file.files();
    assert.deepEqual(files.map((f) => f.index), [1, 2, 3, 4]);
    assert.ok(files.every((f) => f.size <= maxBytes), 'no file over the limit');
    const numbers = files.flatMap((f) => numbersIn(f.path));
    assert.equal(numbers.at(-1), 10_000, 'the newest entry is kept');
    assert.ok(numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1), 'entries are contiguous and in order across files');
  });
});

describe('log: entry format', () => {
  const time = Date.UTC(2026, 0, 2, 3, 4, 5, 6);

  it('writes readable text lines and valid JSON lines', () => {
    const built = buildEntry({ time, level: 'success', channel: 'app', event: 'run.completed', data: { runId: 'run_0001', micros: 1695, ok: true, title: 'The Lantern Keeper', tags: ['a', 'b'] } });
    assert.equal(formatEntry(built, 'text'), '2026-01-02T03:04:05.006Z SUCCESS [app] run.completed runId=run_0001 micros=1695 ok=true title="The Lantern Keeper" tags=["a","b"]');
    assert.deepEqual(JSON.parse(formatEntry(built, 'json')), { time: '2026-01-02T03:04:05.006Z', level: 'success', channel: 'app', event: 'run.completed', runId: 'run_0001', micros: 1695, ok: true, title: 'The Lantern Keeper', tags: ['a', 'b'] });
  });

  it('keeps every entry on one line, whatever its data holds', () => {
    const nasty = 'line one\n2026-01-01T00:00:00.000Z DANGER  [app] forged.entry\r\n"quoted"';
    const built = buildEntry({ time, level: 'warn', channel: 'http', event: 'evil\nevent', data: { message: nasty, 'bad key\n': 1 } });
    for (const format of ['text', 'json']) {
      const line = formatEntry(built, format);
      assert.ok(!/[\r\n]/.test(line), `${format} stays one line`);
    }
    assert.equal(JSON.parse(formatEntry(built, 'json')).message, nasty, 'JSON keeps the exact text');
  });

  it('protects reserved keys and serialises errors', () => {
    const error = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    const built = buildEntry({ time, level: 'danger', channel: 'app', event: 'x', data: { level: 'debug', time: 0, error, skip: undefined, fn: () => 1 } });
    assert.equal(built.level, 'danger');
    assert.equal(built.time, '2026-01-02T03:04:05.006Z');
    assert.deepEqual({ name: built.error.name, message: built.error.message, code: built.error.code }, { name: 'Error', message: 'disk full', code: 'ENOSPC' });
    assert.ok(!('skip' in built) && !('fn' in built));
  });
});

describe('log: configuration', () => {
  it('ships basic defaults: 1 MB files, 3 of them, per channel', () => {
    const config = loadAppConfig().components.log;
    assert.deepEqual(validateLogConfig(config), []);
    assert.deepEqual([config.defaults.maxFileSizeMB, config.defaults.maxFiles], [1, 3]);
    for (const c of resolveChannels(config, root).values()) assert.deepEqual([c.maxBytes, c.maxFiles], [BYTES_PER_MB, 3]);
    assert.match(DEFAULT_APP_CONFIG_PATH, /[\\/]config[\\/]app\.config\.json$/);
  });

  it('reports every problem at once, with its path', () => {
    const problems = validateLogConfig({
      enabled: 'yes', directory: '', fallbackChannel: 'ghost', colour: 'red',
      defaults: { enabled: true, levels: ['info', 'error'], console: ['warn', 'warn'], format: 'xml', maxFileSizeMB: 0, maxFiles: 1.5 },
      channels: { 'Bad Name': {}, 'memory-map': { maxFiles: 5000, mood: 'calm' }, app: [] },
    });
    for (const expected of [
      'components.log.colour: unknown key',
      'components.log.enabled: must be true or false',
      'components.log.directory: must be a directory path',
      'components.log.defaults.levels: must be a list of distinct levels from: debug, info, success, warn, danger',
      'components.log.defaults.console: must be a list of distinct levels',
      'components.log.defaults.format: must be one of text, json',
      'components.log.defaults.maxFileSizeMB: must be a number above 0',
      'components.log.defaults.maxFiles: must be a whole number from 1 to 1000',
      'components.log.channels.Bad Name: channel names are lower-case letters',
      'components.log.channels.memory-map.maxFiles: must be a whole number from 1 to 1000',
      'components.log.channels.memory-map.mood: unknown setting',
      'components.log.channels.app: must be an object',
      'components.log.fallbackChannel: must be null or the name of a channel',
    ]) assert.ok(problems.some((p) => p.startsWith(expected)), `missing "${expected}" in:\n${problems.join('\n')}`);
  });

  it('lets each channel override the defaults', () => {
    const channels = resolveChannels(baseConfig({
      directory: '/var/log/beta',
      channels: { app: {}, 'memory-map': { levels: ['debug', 'danger'], maxFileSizeMB: 2, maxFiles: 5 }, quiet: { enabled: false } },
    }), root);
    const mm = channels.get('memory-map');
    assert.deepEqual([mm.levels, mm.maxBytes, mm.maxFiles, mm.directory], [['debug', 'danger'], 2 * BYTES_PER_MB, 5, '/var/log/beta/memory-map']);
    assert.deepEqual(channels.get('app').levels, ['info', 'success', 'warn', 'danger']);
    assert.equal(channels.get('quiet').enabled, false);
    assert.equal(resolveChannels(baseConfig({ enabled: false }), root).get('app').enabled, false, 'the global switch turns every channel off');
    assert.equal(resolveChannels(baseConfig({ directory: 'runtime/logs' }), '/srv/app').get('app').directory, '/srv/app/runtime/logs/app');
  });

  it('validates the main config: known components only, each with its own rules', () => {
    assert.deepEqual(validateAppConfig(JSON.parse(readFileSync(DEFAULT_APP_CONFIG_PATH, 'utf8'))), []);
    const problems = validateAppConfig({ version: 2, extra: 1, components: { db: {}, log: { ...baseConfig(), enabled: 'no' } } });
    for (const expected of ['version: must be 1', 'extra: unknown key', 'components.db: unknown component (known: log)', 'components.log.enabled: must be true or false']) {
      assert.ok(problems.includes(expected) || problems.some((p) => p.startsWith(expected)), `missing "${expected}"`);
    }
    assert.ok(validateAppConfig({ version: 1, components: {} }).includes('components.log: missing'));
  });

  it('deep-merges an override file over the bundled config', () => {
    const file = join(scratch(), 'override.json');
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify({ components: { log: { channels: { 'memory-map': { maxFiles: 7 } } } } }));
    const config = loadAppConfig(file).components.log;
    assert.equal(config.channels['memory-map'].maxFiles, 7);
    assert.ok(config.channels.app, 'other channels are kept');
    assert.throws(() => loadAppConfig({ components: { log: { defaults: { maxFiles: 0 } } } }), /Invalid app config:\n- components\.log\.defaults\.maxFiles/);
    assert.throws(() => loadAppConfig(join(root, 'missing.json')), /App config not found/);
  });
});

describe('log: channels', () => {
  const system = (overrides = {}, options = {}) => {
    const stderr = [];
    const directory = scratch('logs');
    const clock = createManualClock(Date.UTC(2026, 0, 1));
    const log = createLogSystem(baseConfig({ directory, ...overrides }), { root, clock, stderr: (t) => stderr.push(t), ...options });
    return { log, stderr, directory, read: (channel) => log.files(channel).flatMap((f) => readFileSync(f.path, 'utf8').split('\n').filter(Boolean)) };
  };

  it('writes each channel to its own directory, with its own levels and limits', () => {
    const { log, directory, read } = system({
      channels: {
        app: { levels: ['info', 'warn'] },
        'memory-map': { levels: [...LEVELS], maxFileSizeMB: 200 / BYTES_PER_MB, maxFiles: 2 },
      },
    });
    const app = log.channel('app');
    const mm = log.channel('memory-map');
    for (const level of LEVELS) { app[level](`app.${level}`); mm[level](`memory.${level}`); }
    for (let i = 0; i < 20; i += 1) mm.info('memory.tick', { i });
    assert.deepEqual(readdirSync(directory).sort(), ['app', 'memory-map']);
    assert.deepEqual(read('app').map((l) => l.split(' ')[1]), ['INFO', 'WARN'], 'app records only its levels');
    assert.deepEqual(readdirSync(join(directory, 'memory-map')).sort(), ['memory-map-1.log', 'memory-map-2.log'], 'memory-map rotates at its own limit');
    assert.ok(read('memory-map').at(-1).includes('memory.tick i=19'));
  });

  it('echoes the configured levels to the console, in the channel format', () => {
    const { log, stderr } = system({ defaults: { ...baseConfig().defaults, console: ['danger'], format: 'json' } });
    const app = log.channel('app');
    app.warn('only.file');
    app.danger('both.places', { code: 'X' });
    assert.equal(stderr.length, 1);
    assert.deepEqual(JSON.parse(stderr[0]), { time: '2026-01-01T00:00:00.000Z', level: 'danger', channel: 'app', event: 'both.places', code: 'X' });
  });

  it('turns off completely, or one channel at a time', () => {
    const off = system({ enabled: false });
    for (const level of LEVELS) off.log.channel('app')[level]('x');
    assert.equal(existsSync(off.directory), false);
    assert.deepEqual(off.stderr, [], 'no console output either');

    const some = system({ channels: { app: {}, http: { enabled: false }, 'memory-map': {} } });
    some.log.channel('http').danger('silent');
    some.log.channel('app').danger('heard');
    assert.deepEqual(readdirSync(some.directory), ['app']);
    assert.equal(some.stderr.length, 1);
  });

  it('sends unknown channels to the fallback channel, or nowhere', () => {
    const withFallback = system();
    withFallback.log.channel('payments').info('charged');
    assert.match(withFallback.read('app')[0], / INFO +\[payments\] charged$/);
    const none = system({ fallbackChannel: null });
    none.log.channel('payments').info('charged');
    assert.equal(existsSync(none.directory), false);
  });

  it('gives loggers every level, an error alias and child bindings', () => {
    const { log, read } = system({ defaults: { ...baseConfig().defaults, levels: [...LEVELS] } });
    const logger = log.channel('app', { service: 'runs' });
    for (const method of [...LEVELS, 'error', 'child']) assert.equal(typeof logger[method], 'function', method);
    logger.child({ runId: 'run_0001' }).child({ jobId: 'job_0002' }).error('job.failed', { attempt: 3 });
    assert.equal(read('app').at(-1), '2026-01-01T00:00:00.000Z DANGER  [app] job.failed service=runs runId=run_0001 jobId=job_0002 attempt=3');
  });

  it('never throws when a log cannot be written: it says so once and carries on', () => {
    const { log, stderr, directory } = system();
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'app'), 'a file where the app directory should be');
    const app = log.channel('app');
    assert.doesNotThrow(() => { app.info('one'); app.info('two'); app.danger('three'); });
    assert.equal(stderr.filter((t) => t.startsWith('log: cannot write the "app" log')).length, 1);
    log.channel('memory-map').info('still.fine');
    assert.ok(existsSync(join(directory, 'memory-map', 'memory-map-1.log')), 'other channels keep writing');
  });

  it('can send every channel to one injected logger (as tests do)', () => {
    const { logger, entries } = createMemoryLogger();
    const log = logSystemFromLogger(logger);
    log.channel('memory-map').child({ runId: 'r' }).success('memory.map_saved');
    assert.deepEqual(entries.map(({ level, event, channel, runId }) => ({ level, event, channel, runId })), [{ level: 'success', event: 'memory.map_saved', channel: 'memory-map', runId: 'r' }]);
  });

  it('rejects directory escapes in channel names through validation', () => {
    assert.ok(validateLogConfig(baseConfig({ channels: { '../etc': {} } })).some((p) => p.includes('channel names are lower-case')));
  });
});

describe('log: the app logs every important step', () => {
  const story = generateStory({ seed: 5, chapters: 4, wordsPerChapter: [200, 300] });
  const appWithLogs = (options = {}) => {
    const directory = scratch('app-logs');
    const app = createApp({
      appConfig: { components: { log: { directory, defaults: { levels: [...LEVELS], console: [] }, ...options.log } } },
      providers: new ProviderRegistry([new MockProvider({ failures: options.failures ?? [] })]),
      retry: { baseDelayMs: 0 },
      clock: createManualClock(Date.UTC(2026, 0, 1)),
    });
    const lines = (channel) => app.log.files(channel).flatMap((f) => readFileSync(f.path, 'utf8').split('\n').filter(Boolean));
    return { app, directory, lines };
  };
  const has = (lines, level, event) => lines.some((l) => { const [, lv, , ev] = l.split(/ +/); return lv === level && ev === event; });

  it('covers ingestion, runs, jobs, budgets, calls and the memory map at every level', async () => {
    const { app, lines } = appWithLogs({ failures: [{ globalIndex: 1, times: 1, kind: 'rate_limit', pass: 'extract' }, { globalIndex: 2, times: 3, kind: 'server_error', pass: 'review' }] });
    assert.throws(() => app.manuscripts.ingest({ fileName: 'virus.exe', content: 'x' }));
    const { manuscript } = app.manuscripts.ingest({ fileName: 'story.txt', content: story.text });
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-pro', strategy: 'two-pass-memory' });
    assert.equal(run.status, 'failed');
    const ok = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-pro', strategy: 'two-pass-memory' });
    assert.equal(ok.status, 'completed');

    const appLog = lines('app');
    for (const [level, event] of [
      ['INFO', 'app.started'], ['WARN', 'manuscript.rejected'], ['DEBUG', 'manuscript.read'], ['SUCCESS', 'manuscript.ingested'],
      ['INFO', 'manuscript.split'], ['DEBUG', 'run.estimated'], ['INFO', 'budget.reserved'], ['INFO', 'run.queued'], ['INFO', 'run.started'],
      ['DEBUG', 'job.started'], ['SUCCESS', 'job.succeeded'], ['WARN', 'job.attempt_failed'], ['DANGER', 'job.failed'], ['WARN', 'ai.call_failed'],
      ['DEBUG', 'ai.call'], ['DEBUG', 'budget.charged'], ['DANGER', 'run.failed'], ['INFO', 'budget.released'], ['SUCCESS', 'run.completed'],
    ]) assert.ok(has(appLog, level, event), `app log has ${level} ${event}`);

    const memoryLog = lines('memory-map');
    for (const [level, event] of [
      ['INFO', 'memory.module_ready'], ['INFO', 'memory.run_started'], ['DEBUG', 'memory.extract_started'], ['SUCCESS', 'memory.delta_saved'],
      ['DEBUG', 'memory.merged'], ['DEBUG', 'memory.review_queued'], ['DANGER', 'memory.pipeline_failed'], ['INFO', 'memory.pipeline_stopping'],
      ['SUCCESS', 'memory.map_saved'],
    ]) assert.ok(has(memoryLog, level, event), `memory-map log has ${level} ${event}`);
    assert.ok(!appLog.some((l) => l.includes(' [memory-map] ')), 'module entries stay in the module log');
  });

  it('logs the budget refusal and the identity links of reveals', async () => {
    const { app, lines } = appWithLogs();
    const revealing = generateStory({ seed: 9, chapters: 5, wordsPerChapter: [200, 300], reveals: 1 });
    const { extractContent } = await import('../src/ai/prompts/promptBuilder.js');
    const { oracleExtractor } = await import('./support/story/oracle.js');
    app.providers.get('mock').registerTask('extract', oracleExtractor(revealing, extractContent));
    const { manuscript } = app.manuscripts.ingest({ fileName: 'reveal.txt', content: revealing.text });
    await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-pro', strategy: 'two-pass-memory' });
    assert.ok(has(lines('memory-map'), 'INFO', 'memory.identity_linked'));

    const { tinyCatalog } = await import('./helpers.js');
    const tiny = createApp({ appConfig: { components: { log: { directory: scratch('tiny'), defaults: { levels: [...LEVELS], console: [] } } } }, catalog: tinyCatalog('0.0001') });
    const m = tiny.manuscripts.ingest({ fileName: 'x.txt', content: story.text }).manuscript;
    assert.throws(() => tiny.runs.startRun({ manuscriptId: m.id, modelKey: 'mock-lite' }), /cannot cover/);
    const tinyLines = tiny.log.files('app').flatMap((f) => readFileSync(f.path, 'utf8').split('\n'));
    assert.ok(has(tinyLines, 'WARN', 'budget.insufficient'), 'budget.insufficient');
    assert.ok(has(tinyLines, 'WARN', 'run.refused'), 'run.refused');
  });

  it('rotates during a real run without losing the newest entries', async () => {
    const { app, directory } = appWithLogs({ log: { channels: { app: { maxFileSizeMB: 2048 / BYTES_PER_MB, maxFiles: 3 }, http: {}, 'memory-map': {} } } });
    const { manuscript } = app.manuscripts.ingest({ fileName: 'story.txt', content: story.text });
    await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-pro', strategy: 'two-pass-memory' });
    assert.deepEqual(readdirSync(join(directory, 'app')).sort(), ['app-1.log', 'app-2.log', 'app-3.log']);
    const newest = readFileSync(join(directory, 'app', 'app-3.log'), 'utf8');
    assert.match(newest, /SUCCESS [ ]*\[app\] run\.completed/);
  });

  it('never changes results: the same run gives the same report with logging on or off', async () => {
    const run = async (enabled) => {
      const { app } = appWithLogs({ log: { enabled } });
      const { manuscript } = app.manuscripts.ingest({ fileName: 'story.txt', content: story.text });
      const done = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-pro', strategy: 'two-pass-memory' });
      return getRenderer('json').render(app.runs.getReport(done.id));
    };
    assert.equal(await run(true), await run(false));
  });
});

describe('log: npm run logs', () => {
  async function logs(argv, options = {}) {
    let out = '';
    let err = '';
    const code = await logsCommand(argv, { stdout: (t) => { out += t; }, stderr: (t) => { err += t; }, ...options });
    return { code, out, err };
  }

  it('demonstrates rotation, then lists, shows, checks and clears', async () => {
    const dir = scratch('cli');
    const demo = await logs(['demo', '--dir', dir, '--entries', '500', '--size-kb', '8', '--files', '3']);
    assert.equal(demo.code, 0, demo.err);
    assert.match(demo.out, /Wrote 500 entries \(every level\) to the "demo" channel: files of at most 8 KB, at most 3 files\./);
    assert.match(demo.out, /demo-1\.log holds the oldest entries and demo-3\.log the newest\./);
    assert.match(demo.out, /Entries 1 to \d+ were in files that rotated out/);
    assert.deepEqual(readdirSync(join(dir, 'demo')).sort(), ['demo-1.log', 'demo-2.log', 'demo-3.log']);

    const list = await logs(['list', '--dir', dir]);
    assert.match(list.out, /app {2}on {2}· files: info success warn danger · console: warn danger · text · 1 MB × 3 files\n {2}\(no files yet\)/);
    assert.match(list.out, /demo {2}\(not configured: files found on disk\)\n {2}demo-1\.log/);

    const dangers = await logs(['show', 'demo', '--dir', dir, '--level', 'danger', '--tail', '2']);
    const shown = dangers.out.trim().split('\n');
    assert.equal(shown.length, 2);
    assert.ok(shown.every((l) => l.includes(' DANGER  [demo] ')));
    assert.match(shown[1], /entry=499 /);
    assert.match((await logs(['show', 'demo', '--dir', dir, '--grep', 'entry=500 '])).out, /entry=500 of=500/);

    assert.match((await logs(['check', '--dir', dir])).out, /App config is valid\. Logging is on/);
    assert.match((await logs(['clear', 'demo', '--dir', dir])).out, /Deleted 3 log file\(s\) from demo\./);
    assert.equal(existsSync(join(dir, 'demo')), false);
  });

  it('follows a channel as it is written, across rotations', async () => {
    const dir = scratch('follow');
    const config = baseConfig({ directory: dir, channels: { app: { maxFileSizeMB: 1024 / BYTES_PER_MB, maxFiles: 2, levels: [...LEVELS] } } });
    // Written in batches, as a running app does: the follower polls between them. (Entries that rotate
    // out before the next poll cannot be shown: use larger files when entries arrive faster than that.)
    const log = createLogSystem(config, { root, stderr: () => {} });
    const app = log.channel('app');
    app.info('before.follow');
    const controller = new AbortController();
    let out = '';
    const following = logsCommand(['show', 'app', '--dir', dir, '--tail', '1', '--follow'], { stdout: (t) => { out += t; }, signal: controller.signal, pollMs: 20 });
    await new Promise((resolve) => setTimeout(resolve, 60));
    for (let batch = 0; batch < 8; batch += 1) {
      for (let i = batch * 5 + 1; i <= batch * 5 + 5; i += 1) app.info('during.follow', { i, padding: 'x'.repeat(60) });
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    controller.abort();
    assert.equal(await following, 0);
    const seen = out.trim().split('\n');
    assert.match(seen[0], /before\.follow/);
    assert.deepEqual(seen.slice(1).map((l) => Number(l.match(/ i=(\d+)/)[1])), Array.from({ length: 40 }, (_, i) => i + 1), 'every new entry, once, in order');
    assert.deepEqual(readdirSync(join(dir, 'app')).sort(), ['app-1.log', 'app-2.log'], 'the files rotated meanwhile');
    assert.ok(!readFileSync(join(dir, 'app', 'app-1.log'), 'utf8').includes('before.follow'), 'the first entries were rotated out while following');
  });

  it('rejects bad commands and options with exit code 1', async () => {
    for (const [argv, message] of [
      [['bogus'], /Unknown command "bogus"/], [['show'], /Name a channel/], [['show', 'nope'], /Unknown channel "nope"/],
      [['show', 'app', '--level', 'loud'], /Unknown level\(s\) loud/], [['list', '--tail', '0'], /--tail must be a whole number >= 1/],
      [['list', '--colour', 'red'], /Unknown option --colour/], [['check', '--config', join(root, 'nope.json')], /App config not found/],
    ]) {
      const { code, err } = await logs(argv);
      assert.equal(code, 1, argv.join(' '));
      assert.match(err, message, argv.join(' '));
    }
    assert.deepEqual(parseLogsArgs([]).command, 'list');
  });

  it('reports an invalid config file through check', async () => {
    const file = join(scratch('bad-config'), 'app.json');
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify({ components: { log: { defaults: { maxFiles: 0 } } } }));
    const { code, err } = await logs(['check', '--config', file]);
    assert.equal(code, 1);
    assert.match(err, /components\.log\.defaults\.maxFiles: must be a whole number from 1 to 1000/);
  });
});

