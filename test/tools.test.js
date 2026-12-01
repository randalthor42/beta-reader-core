import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { formatProblems, validateCatalog } from '../src/ai/catalogValidator.js';
import { ModelCatalog, loadCatalogFile } from '../src/ai/modelCatalog.js';
import { DEFAULT_CATALOG_PATH } from '../src/app.js';
import { main } from '../src/cli.js';
import { createMemoryLogger } from '../src/shared/runtime.js';
import { chapterBody, exportManuscript, stripMarkdown } from '../src/manuscript/exporter.js';
import { LINT_RULES, lintManuscript, paragraphs } from '../src/manuscript/lint.js';
import { countWordFrequencies, overusedWords, topWords, vocabularyRichness } from '../src/manuscript/wordFrequency.js';
import { ValidationError } from '../src/shared/errors.js';
import { createTestApp, ingestSample, samplePath, tinyCatalog } from './helpers.js';

async function cli(args) {
  let output = '';
  const code = await main(args, { stdout: (text) => { output += text; }, logger: createMemoryLogger().logger });
  return { code, output };
}

const rulesFound = (text, options) => lintManuscript(text, options).findings.map((f) => f.rule);

describe('lint rules', () => {
  it('finds unbalanced straight and curly quotes', () => {
    assert.deepEqual(rulesFound('"Hello, she said.'), ['unbalanced-quotes']);
    assert.deepEqual(rulesFound('He said “no and left.'), ['unbalanced-quotes']);
    assert.deepEqual(rulesFound('"Fine," she said. "Go."'), []);
  });

  it('allows an open quote that continues speech into the next paragraph', () => {
    const text = '“The first thing you learn is the tide.\n\n“The second is the bell,” she said.';
    assert.deepEqual(rulesFound(text), []);
  });

  it('finds unbalanced brackets but not list markers', () => {
    assert.deepEqual(rulesFound('She paused (as if listening.'), ['unbalanced-brackets']);
    assert.deepEqual(rulesFound('Then it ended].'), ['unbalanced-brackets']);
    assert.deepEqual(rulesFound('a) first point (with aside).'), []);
  });

  it('finds double spaces, repeated words and spacing around punctuation', () => {
    assert.deepEqual(rulesFound('The  tide came in.'), ['double-space']);
    assert.deepEqual(rulesFound('She saw the the bell.'), ['repeated-word']);
    assert.deepEqual(rulesFound('It was late , and cold.'), ['space-before-punctuation']);
    assert.deepEqual(rulesFound('It ended.Then nothing.'), ['missing-space-after-punctuation']);
  });

  it('does not flag intended repetition, abbreviations or initials', () => {
    assert.deepEqual(rulesFound('She had had enough. Knock knock.'), []);
    assert.deepEqual(rulesFound('Ask Dr.Oswin about it. Meet at the U.S.Navy yard.'), []);
  });

  it('reports mixed quote, dash and ellipsis styles once for the whole manuscript', () => {
    const text = '"One," she said.\n\n“Two,” he said.\n\n“Three.”\n\nWait—no -- yes. Then... and…';
    const { counts } = lintManuscript(text);
    assert.equal(counts['mixed-quotes'], 1);
    assert.equal(counts['mixed-dashes'], 1);
    assert.equal(counts['mixed-ellipses'], 1);
  });

  it('skips heading paragraphs and reports line and column', () => {
    const { findings } = lintManuscript('# Title  with  spaces\n\nFine text.\n\nBad  spacing.');
    assert.equal(findings.length, 1);
    assert.deepEqual([findings[0].line, findings[0].column], [5, 4]);
    assert.match(findings[0].excerpt, /Bad {2}spacing/);
  });

  it('filters by rule, rejects unknown rules and caps findings per rule', () => {
    const text = 'a  b. The the end.';
    assert.deepEqual(rulesFound(text, { rules: ['repeated-word'] }), ['repeated-word']);
    assert.throws(() => lintManuscript(text, { rules: ['nope'] }), RangeError);
    const many = Array.from({ length: 10 }, () => 'x  y.').join('\n\n');
    const result = lintManuscript(many, { limitPerRule: 3 });
    assert.equal(result.findings.length, 3);
    assert.equal(result.counts['double-space'], 10);
    assert.equal(result.truncated, true);
  });

  it('gives every rule a unique id and a description', () => {
    assert.equal(new Set(LINT_RULES.map((r) => r.id)).size, LINT_RULES.length);
    assert.ok(LINT_RULES.every((r) => r.description && ['paragraph', 'manuscript'].includes(r.scope)));
  });

  it('splits paragraphs with offsets and finds nothing in the samples', () => {
    assert.deepEqual(paragraphs('a\n\n\nb'), [{ start: 0, text: 'a' }, { start: 4, text: 'b' }]);
    const { app } = createTestApp();
    for (const name of ['the-lantern-keeper.txt', 'ash-and-ember.md']) {
      assert.deepEqual(lintManuscript(ingestSample(app, name).manuscript.text).findings, [], name);
    }
  });
});

describe('word frequency', () => {
  const text = 'The harbour was quiet. The harbour bell rang. Mira’s boat left the harbour. Mira just waited, just waited.';

  it('ignores common words and possessives', () => {
    const { counts, totalWords } = countWordFrequencies(text);
    assert.equal(totalWords, 18);
    assert.equal(counts.get('harbour'), 3);
    assert.equal(counts.get('mira'), 2);
    assert.equal(counts.has('the'), false);
  });

  it('ranks top words and excludes names on request', () => {
    assert.deepEqual(topWords(text, { limit: 2 }).map((w) => w.word), ['harbour', 'mira']);
    assert.deepEqual(topWords(text, { exclude: ['Mira'] }).map((w) => w.word), ['harbour', 'waited']);
    assert.equal(topWords(text)[0].perThousand, 166.7);
  });

  it('flags overused words and crutch words at a lower bar', () => {
    const prose = `${'The boat drifted. '.repeat(6)}${'It was just late. '.repeat(3)}${'Night fell over water and stone. '.repeat(40)}`;
    const overused = overusedWords(prose, { minCount: 3 });
    const words = overused.map((w) => w.word);
    assert.ok(words.includes('boat'));
    assert.ok(words.includes('just'));
    assert.equal(overused.find((w) => w.word === 'just').crutch, true);
  });

  it('measures vocabulary richness', () => {
    assert.equal(vocabularyRichness('one two three four'), 100);
    assert.equal(vocabularyRichness('go go go go'), 25);
    assert.equal(vocabularyRichness(''), 0);
  });

  it('adds an overused-words section to reports without listing characters', async () => {
    const { app } = createTestApp();
    const { manuscript } = ingestSample(app);
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    const { overusedWords: words, characters } = app.runs.getReport(run.id).overall;
    assert.ok(words.length > 0);
    assert.equal(words[0].word, 'harbour');
    const names = new Set(characters.map((c) => c.name.toLowerCase()));
    assert.ok(words.every((w) => !names.has(w.word)));
    assert.ok(words.every((w) => w.word !== 'chapter'));
  });
});

describe('catalog validation', () => {
  it('accepts the shipped catalog without problems', () => {
    assert.deepEqual(validateCatalog(loadCatalogFile(DEFAULT_CATALOG_PATH)), []);
  });

  it('reports every error at once with its path', () => {
    const raw = {
      providers: [{ key: 'mock', name: '', status: 'on', budgetUsd: 5 }, { key: 'mock', name: 'Dup', status: 'active', budgetUsd: '1' }],
      models: [{ key: 'Bad Key', provider: 'ghost', contextSize: 100, maxOutputTokens: 200, inputUsdPerMTok: '-1', outputUsdPerMTok: '1.0000001', status: 'live', promptTemplate: 'nope' }],
    };
    const paths = validateCatalog(raw).filter((p) => p.level === 'error').map((p) => p.path);
    assert.deepEqual(paths, [
      'providers[0].name', 'providers[0].status', 'providers[0].budgetUsd', 'providers[1].key',
      'models[0].key', 'models[0].provider', 'models[0].status', 'models[0].contextSize', 'models[0].maxOutputTokens',
      'models[0].inputUsdPerMTok', 'models[0].outputUsdPerMTok', 'models[0].promptTemplate',
    ]);
  });

  it('warns about suspicious but usable settings', () => {
    const raw = tinyCatalog('0');
    raw.models[0].maxOutputTokens = 2000;
    raw.models[0].outputUsdPerMTok = '0.01';
    const warnings = validateCatalog(raw).filter((p) => p.level === 'warning').map((p) => p.path);
    assert.deepEqual(warnings, ['providers[0].budgetUsd', 'models[0].maxOutputTokens', 'models[0].outputUsdPerMTok']);
    assert.doesNotThrow(() => new ModelCatalog(raw));
  });

  it('warns when nothing can run', () => {
    const raw = tinyCatalog('1');
    raw.models[0].status = 'retired';
    assert.deepEqual(validateCatalog(raw).map((p) => p.path), ['providers[0]', 'models']);
  });

  it('rejects non-objects and missing arrays', () => {
    assert.equal(validateCatalog(null)[0].path, '$');
    assert.deepEqual(validateCatalog({}).map((p) => p.path), ['providers', 'models']);
  });

  it('makes ModelCatalog throw one error listing all problems', () => {
    const raw = tinyCatalog('1');
    raw.models[0].status = 'gone';
    raw.models[0].contextSize = 10;
    assert.throws(() => new ModelCatalog(raw), (error) => {
      assert.ok(error instanceof ValidationError);
      assert.match(error.message, /models\[0\]\.status/);
      assert.match(error.message, /models\[0\]\.contextSize/);
      assert.match(error.message, /models\[0\]\.maxOutputTokens: Must be smaller than contextSize/);
      assert.equal(error.details.problems.length, 3);
      return true;
    });
  });

  it('formats problems one per line', () => {
    assert.equal(formatProblems([{ path: 'a', message: 'b', level: 'error' }, { path: 'c', message: 'd', level: 'warning' }]),
      'error   a: b\nwarning c: d');
  });
});

describe('export', () => {
  it('writes markdown with front matter and one heading per chapter', () => {
    const { app } = createTestApp();
    const { manuscript, chapters } = ingestSample(app);
    const md = exportManuscript(manuscript, chapters);
    assert.match(md, /^---\ntitle: the-lantern-keeper\nchapters: 5\n---\n\n# the-lantern-keeper\n/);
    assert.equal((md.match(/^## /gm) ?? []).length, 5);
    assert.equal((md.match(/Chapter One: The Drowned Bell/g) ?? []).length, 1, 'heading not duplicated in body');
  });

  it('round-trips: exported markdown is detected with the same chapters', () => {
    const { app } = createTestApp();
    const { manuscript, chapters } = ingestSample(app, 'the-lantern-keeper.docx');
    const again = app.manuscripts.ingest({ fileName: 'again.md', content: exportManuscript(manuscript, chapters) });
    assert.deepEqual(again.chapters.map((c) => c.title), chapters.map((c) => c.title));
    assert.equal(again.manuscript.title, manuscript.title);
  });

  it('writes plain text with numbered, underlined chapters', () => {
    const { app } = createTestApp();
    const { manuscript, chapters } = ingestSample(app, 'ash-and-ember.md');
    const txt = exportManuscript(manuscript, chapters, { format: 'txt', numbered: true });
    assert.match(txt, /^ASH AND EMBER\n=+\n/);
    assert.match(txt, /\n1\. The Kiln at Brightwater\n-+\n/);
    assert.ok(!txt.includes('#'));
  });

  it('strips the chapter heading line and inline markdown', () => {
    assert.equal(chapterBody('## One\nBody\n### Scene\nMore', 'One'), 'Body\nScene\nMore');
    assert.equal(chapterBody('Chapter 1\n\nText', 'Part One / Chapter 1'), 'Text');
    assert.equal(chapterBody('Text only', 'Other'), 'Text only');
    assert.equal(stripMarkdown('**bold** *it* _em_ `code` [link](http://x) snake_case 2*3*4'), 'bold it em code link snake_case 2*3*4');
  });

  it('quotes titles that need it and rejects unknown formats', () => {
    const md = exportManuscript({ title: 'Ash: A Tale', text: 'x' }, [{ index: 0, title: 'Full Text', startOffset: 0, endOffset: 1 }]);
    assert.match(md, /^---\ntitle: "Ash: A Tale"\n/);
    assert.throws(() => exportManuscript({ title: 't', text: '' }, [], { format: 'pdf' }), ValidationError);
  });
});

describe('CLI: lint, words, export, check-config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'beta-reader-tools-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('lints a file, exits 1 on findings and supports --rule and --json', async () => {
    const file = join(dir, 'messy.txt');
    writeFileSync(file, 'The  tide came in.\n\nShe saw the the bell (and ran.');
    const { code, output } = await cli(['lint', file]);
    assert.equal(code, 1);
    assert.match(output, /messy\.txt:1:4 {2}double-space/);
    assert.match(output, /3 problem\(s\): double-space 1, repeated-word 1, unbalanced-brackets 1/);
    const only = await cli(['lint', file, '--rule', 'repeated-word', '--json']);
    assert.deepEqual(JSON.parse(only.output).findings.map((f) => f.rule), ['repeated-word']);
    await assert.rejects(cli(['lint', file, '--rule', 'bogus']), /Unknown lint rule: bogus/);
  });

  it('reports a clean file with exit code 0', async () => {
    const { code, output } = await cli(['lint', samplePath('ash-and-ember.epub')]);
    assert.equal(code, 0);
    assert.match(output, /no formatting problems found/);
  });

  it('prints top and overused words', async () => {
    const { output } = await cli(['words', samplePath('the-lantern-keeper.txt'), '--limit', '3']);
    assert.match(output, /vocabulary richness \d+(\.\d)?% distinct/);
    assert.equal(output.split('\n').filter((l) => /^\w+\s+\d+\s+[\d.]+$/.test(l)).length, 3);
    const json = JSON.parse((await cli(['words', samplePath('the-lantern-keeper.txt'), '--json'])).output);
    assert.ok(json.top.every((w) => w.word !== 'chapter'));
  });

  it('exports to a file and refuses report-only formats', async () => {
    const out = join(dir, 'clean.md');
    const { output } = await cli(['export', samplePath('ash-and-ember.epub'), '--out', out]);
    assert.match(output, /Exported 3 chapter\(s\)/);
    assert.match(readFileSync(out, 'utf8'), /^---\ntitle: Ash and Ember\n/);
    await assert.rejects(cli(['export', samplePath('ash-and-ember.md'), '--format', 'html']), /export supports --format md or txt/);
  });

  it('checks catalogs and exits 1 on errors', async () => {
    assert.deepEqual(await cli(['check-config']).then((r) => [r.code, /OK \(2 providers, 4 models\)/.test(r.output)]), [0, true]);
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, JSON.stringify({ providers: [], models: [{ key: 'm', provider: 'x' }] }));
    const result = await cli(['check-config', bad]);
    assert.equal(result.code, 1);
    assert.match(result.output, /error {3}models\[0\]\.provider: Unknown provider "x"/);
    const broken = join(dir, 'broken.json');
    writeFileSync(broken, '{nope');
    assert.match((await cli(['check-config', broken])).output, /cannot read catalog/);
  });
});
