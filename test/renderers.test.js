import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CSV_COLUMNS, RENDERERS, csvCell, csvRenderer, getRenderer, textRenderer, wrap } from '../src/report/renderers.js';
import { createTestApp, ingestSample } from './helpers.js';

async function sampleReport() {
  const { app } = createTestApp();
  const { manuscript } = ingestSample(app);
  const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
  return app.runs.getReport(run.id);
}

/** Minimal RFC 4180 parser, enough to check our own output round-trips. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i += 1; } else cell += ch;
  }
  return rows;
}

describe('csv cells', () => {
  it('quotes commas, quotes and newlines', () => {
    assert.equal(csvCell('plain'), 'plain');
    assert.equal(csvCell('a,b'), '"a,b"');
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(csvCell('two\nlines'), '"two\nlines"');
    assert.equal(csvCell(null), '');
    assert.equal(csvCell(3), '3');
  });

  it('neutralizes spreadsheet formulas', () => {
    assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
    assert.equal(csvCell('+1'), "'+1");
    assert.equal(csvCell('@cmd'), "'@cmd");
    assert.equal(csvCell('-x,y'), `"'-x,y"`);
  });
});

describe('csv renderer', () => {
  it('writes a header and one row per issue that parses back', async () => {
    const report = await sampleReport();
    const rows = parseCsv(csvRenderer.render(report));
    const issueCount = report.chapters.reduce((sum, c) => sum + c.issues.length, 0);
    assert.deepEqual(rows[0], CSV_COLUMNS);
    assert.equal(rows.length, issueCount + 1);
    assert.ok(rows.slice(1).every((row) => row.length === CSV_COLUMNS.length));
    const first = report.chapters.find((c) => c.issues.length);
    assert.deepEqual(rows[1].slice(0, 4), [String(first.index), first.title, first.issues[0].type, first.issues[0].severity]);
  });

  it('uses CRLF line endings and a csv content type', async () => {
    const output = csvRenderer.render(await sampleReport());
    assert.ok(output.endsWith('\r\n'));
    assert.equal(output.split('\n').filter((line) => line && !line.endsWith('\r')).length, 0);
    assert.match(csvRenderer.contentType, /^text\/csv/);
  });
});

describe('text renderer', () => {
  it('includes every chapter and keeps lines within 80 columns', async () => {
    const report = await sampleReport();
    const output = textRenderer.render(report);
    assert.match(output, /^BETA READER REPORT: THE-LANTERN-KEEPER\n=+\n/);
    for (const chapter of report.chapters) assert.ok(output.includes(`\n${chapter.title}\n`), chapter.title);
    const longest = Math.max(...output.split('\n').map((l) => l.length));
    assert.ok(longest <= 80, `longest line is ${longest}`);
    assert.ok(!/[<>*#]{2}/.test(output), 'no markup');
  });

  it('lists the cast and top issues', async () => {
    const output = textRenderer.render(await sampleReport());
    assert.match(output, /\nTOP ISSUES\n1\. /);
    assert.match(output, /\nCAST: Mira \(\d+\)/);
  });
});

describe('wrap', () => {
  it('wraps greedily with first-line and continuation prefixes', () => {
    assert.deepEqual(wrap('aaa bbb ccc ddd', '  ', '> ', 9), ['> aaa bbb', '  ccc ddd']);
    assert.deepEqual(wrap('', '  '), []);
  });

  it('never splits a long word', () => {
    assert.deepEqual(wrap('tiny supercalifragilistic', '', '', 10), ['tiny', 'supercalifragilistic']);
  });
});

describe('renderer registry', () => {
  it('registers all five formats with distinct extensions', () => {
    assert.deepEqual([...RENDERERS.keys()], ['json', 'md', 'html', 'csv', 'txt']);
    assert.equal(new Set([...RENDERERS.values()].map((r) => r.extension)).size, 5);
    assert.equal(getRenderer('csv'), csvRenderer);
  });
});
