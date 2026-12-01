import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { main, parseArgs } from '../scripts/make-story.js';

const dir = mkdtempSync(join(tmpdir(), 'make-story-'));
after(() => rmSync(dir, { recursive: true, force: true }));

async function run(argv) {
  let out = '';
  let err = '';
  const code = await main(argv, { stdout: (t) => { out += t; }, stderr: (t) => { err += t; } });
  return { code, out, err };
}

describe('npm run story', () => {
  it('writes the manuscript, its bible and an upload body', async () => {
    const { code, out } = await run(['--chapters', '3', '--seed', '5', '--out', dir]);
    assert.equal(code, 0);
    const [, manuscript] = out.match(/\n {2}(\S+\.txt)\n/);
    assert.ok(existsSync(manuscript));
    const bible = JSON.parse(readFileSync(manuscript.replace(/\.txt$/, '.bible.json'), 'utf8'));
    assert.equal(bible.chapters.length, 3);
    assert.match(out, /curl -X POST http:\/\/localhost:3000\/manuscripts/);
  });

  it('parses --http with or without a URL, and the -http spelling', () => {
    assert.equal(parseArgs(['--http']).http, 'http://localhost:3000');
    assert.equal(parseArgs(['-http', 'http://127.0.0.1:4000/']).http, 'http://127.0.0.1:4000');
    assert.equal(parseArgs(['--chapters', '2']).http, null);
    assert.throws(() => parseArgs(['--http', 'ftp://x']), /--http needs an http\(s\) URL/);
  });

  it('reports bad arguments with exit code 1', async () => {
    const { code, err } = await run(['--chapterz', '3']);
    assert.equal(code, 1);
    assert.match(err, /Unknown option --chapterz/);
  });
});
