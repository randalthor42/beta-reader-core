import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { main as logsCommand } from '../../scripts/logs.js';
import { createApp } from '../../src/app.js';
import { LEVELS } from '../../src/log/index.js';
import { startServer } from '../support/http.js';
import { uploadBody } from '../support/story/formats.js';
import { generateStory } from '../support/story/generator.js';

const root = mkdtempSync(join(tmpdir(), 'beta-reader-api-logs-'));
after(() => rmSync(root, { recursive: true, force: true }));

const parse = (line) => {
  const [time, level, channel, event, ...rest] = line.split(/ +/);
  return { time, level, channel, event, rest: rest.join(' '), line };
};
const entries = (app, channel) => app.log.files(channel).flatMap((f) => readFileSync(f.path, 'utf8').split('\n').filter(Boolean)).map(parse);

/** A module whose route throws an unexpected error, to exercise 500 handling. */
const brokenModule = { name: 'broken', routes: () => [{ method: 'GET', path: '/boom', handler: () => { throw new TypeError('something unexpected'); } }] };

describe('API logs: the http channel', () => {
  let app;
  let api;
  before(async () => {
    app = createApp({
      appConfig: { components: { log: { directory: join(root, 'server'), defaults: { levels: [...LEVELS], console: [] } } } },
      modules: [brokenModule],
    });
    api = await startServer(app);
  });
  after(() => api.close());

  it('logs every request with its method, path, status and duration, at a level that fits the outcome', async () => {
    const story = generateStory({ seed: 2, chapters: 3, wordsPerChapter: [200, 300] });
    const { manuscript } = await (await api.post('/manuscripts', uploadBody(story, 'txt'))).json();
    await api.get(`/manuscripts/${manuscript.id}?view=full`);
    await api.post('/manuscripts', { fileName: 'virus.exe', text: 'x' });
    await api.get('/nowhere');
    await api.get('/boom');

    const http = entries(app, 'http').filter((e) => e.event === 'http.request');
    const find = (method, path) => http.find((e) => e.rest.includes(`method=${method} path=${path} `));
    assert.equal(find('POST', '/manuscripts').level, 'INFO');
    assert.match(find('POST', '/manuscripts').rest, /status=201 ms=\d+(\.\d)?$/);
    const get = find('GET', `/manuscripts/${manuscript.id}`);
    assert.equal(get.level, 'DEBUG', 'GET requests log at debug so status polling does not flood the log');
    assert.match(get.rest, /query="view=full" status=200/, "values with = are quoted");
    const rejected = http.find((e) => e.rest.includes('status=400'));
    assert.equal(rejected.level, 'WARN');
    assert.match(rejected.rest, /code=VALIDATION_ERROR message="Unsupported file type: virus\.exe/);
    assert.match(find('GET', '/nowhere').rest, /status=404 .*code=NOT_FOUND message="No route for GET \/nowhere"/);
    assert.equal(find('GET', '/nowhere').level, 'WARN');
    assert.equal(find('GET', '/boom').level, 'DANGER');
    const unhandled = entries(app, 'http').find((e) => e.event === 'http.unhandled');
    assert.equal(unhandled.level, 'DANGER');
    assert.match(unhandled.rest, /"name":"TypeError","message":"something unexpected"/);
    assert.match(unhandled.rest, /"stack":"TypeError: something unexpected\\n/, 'the stack is kept, on one line');

    const appLog = entries(app, 'app');
    assert.ok(appLog.some((e) => e.level === 'WARN' && e.event === 'manuscript.rejected' && e.rest.includes('fileName=virus.exe')));
  });
});

describe('API logs: the real server process (npm start)', () => {
  const dir = join(root, 'process');
  let child;
  let port;
  let stderr = '';
  let stdout = '';

  before(async () => {
    port = await freePort();
    const configFile = join(root, 'process.config.json');
    writeFileSync(configFile, JSON.stringify({ components: { log: { directory: dir } } }));
    const server = fileURLToPath(new URL('../../src/http/server.js', import.meta.url));
    child = spawn(process.execPath, [server], { env: { ...process.env, PORT: String(port), APP_CONFIG: configFile }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    for (let i = 0; i < 200 && !stdout.includes('listening'); i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  });
  after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });

  it('logs start-up, requests and a clean shutdown to its files, and warnings to the terminal', async () => {
    assert.match(stdout, new RegExp(`listening on http://localhost:${port}`));
    const base = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${base}/health`)).status, 200);
    assert.equal((await fetch(`${base}/manuscripts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"fileName":"x.exe","text":"x"}' })).status, 400);

    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGINT');
    assert.equal(await exited, 0, 'Ctrl+C stops the server cleanly');

    const read = (channel) => readFileSync(join(dir, channel, `${channel}-1.log`), 'utf8').split('\n').filter(Boolean).map(parse);
    const http = read('http');
    assert.ok(http.some((e) => e.level === 'SUCCESS' && e.event === 'http.listening' && e.rest.startsWith(`port=${port} `)));
    assert.ok(http.some((e) => e.level === 'WARN' && e.event === 'http.request' && e.rest.includes('status=400')));
    assert.ok(!http.some((e) => e.rest.includes('path=/health')), 'GET at debug is not in the file with the default levels');
    assert.ok(http.some((e) => e.level === 'INFO' && e.event === 'http.stopping' && e.rest === 'signal=SIGINT'));
    assert.ok(read('app').some((e) => e.event === 'app.started'));
    assert.ok(read('memory-map').some((e) => e.event === 'memory.module_ready'));

    const console = stderr.split('\n').filter(Boolean);
    assert.ok(console.length >= 2 && console.every((l) => / (WARN|DANGER) +\[/.test(l)), 'the terminal shows only warn and danger, as text');

    let out = '';
    assert.equal(await logsCommand(['show', 'http', '--dir', dir, '--level', 'warn'], { stdout: (t) => { out += t; } }), 0);
    assert.match(out, /WARN +\[http\] http\.request method=POST path=\/manuscripts status=400/);
  });
});

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}
