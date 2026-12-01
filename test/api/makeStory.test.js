import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { main } from '../../scripts/make-story.js';
import { createServer } from '../../src/http/server.js';
import { createTestApp } from '../helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'make-story-api-'));
after(() => rmSync(dir, { recursive: true, force: true }));

async function run(argv) {
  let out = '';
  let err = '';
  const code = await main(argv, { stdout: (t) => { out += t; }, stderr: (t) => { err += t; } });
  return { code, out, err };
}

describe('npm run story -- --http', () => {
  let server;
  let small;
  let base;
  let smallBase;
  before(async () => {
    server = createServer(createTestApp().app);
    small = createServer(createTestApp().app, { maxBodyBytes: 1024 });
    await Promise.all([server, small].map((s) => new Promise((resolve) => s.listen(0, resolve))));
    base = `http://127.0.0.1:${server.address().port}`;
    smallBase = `http://127.0.0.1:${small.address().port}`;
  });
  after(() => Promise.all([server, small].map((s) => new Promise((resolve) => s.close(resolve)))));

  it('uploads the manuscript and prints the new manuscript id', async () => {
    const { code, out } = await run(['--chapters', '4', '--format', 'docx', '--out', dir, '--http', base]);
    assert.equal(code, 0);
    const id = out.match(/Uploaded to \S+: (man_\d+), 4 chapters detected by (\S+)/);
    assert.ok(id, out);
    const stored = await (await fetch(`${base}/manuscripts/${id[1]}`)).json();
    assert.equal(stored.manuscript.format, 'docx');
    assert.match(out, new RegExp(`curl -X POST ${base}/runs .*"manuscriptId":"${id[1]}"`));
  });

  it('explains an unreachable server and exits 1', async () => {
    const closed = createServer(createTestApp().app);
    await new Promise((resolve) => closed.listen(0, resolve));
    const url = `http://127.0.0.1:${closed.address().port}`;
    await new Promise((resolve) => closed.close(resolve));
    const { code, err } = await run(['--chapters', '3', '--out', dir, '--http', url]);
    assert.equal(code, 1);
    assert.equal(err, `Upload failed: could not reach ${url} (ECONNREFUSED). Is the server running? Start it with "npm start".\n`);
  });

  it('names the cause when fetch refuses the address', async () => {
    const { code, err } = await run(['--chapters', '3', '--out', dir, '--http', 'http://127.0.0.1:1']);
    assert.equal(code, 1);
    assert.match(err, /could not reach http:\/\/127\.0\.0\.1:1 \(bad port\)/);
  });

  it('shows the API error as one readable line and exits 1', async () => {
    const { code, err } = await run(['--chapters', '3', '--out', dir, '--http', smallBase]);
    assert.equal(code, 1);
    assert.equal(err, 'Upload failed: 413 PAYLOAD_TOO_LARGE: Request body exceeds 1024 bytes\n');
  });
});
