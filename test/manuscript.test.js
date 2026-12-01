import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DetectorRegistry } from '../src/manuscript/detection/detectorRegistry.js';
import { markdownHeadingDetector } from '../src/manuscript/detection/markdownHeadingDetector.js';
import { numberedHeadingDetector, parseNumber } from '../src/manuscript/detection/numberedHeadingDetector.js';
import { tocDetector } from '../src/manuscript/detection/tocDetector.js';
import { sanitizeFileName } from '../src/manuscript/manuscriptService.js';
import { markdownReader } from '../src/manuscript/readers/markdownReader.js';
import { ReaderRegistry, decodeUtf8 } from '../src/manuscript/readers/readerRegistry.js';
import { txtReader } from '../src/manuscript/readers/txtReader.js';
import { computeSplitBudget, splitRange } from '../src/manuscript/splitter.js';
import { ValidationError } from '../src/shared/errors.js';
import { createTestApp, ingestSample } from './helpers.js';

const detectors = () => new DetectorRegistry([tocDetector, numberedHeadingDetector, markdownHeadingDetector]);
const paragraph = (words) => Array.from({ length: words }, (_, i) => `word${i}`).join(' ') + '.';

describe('readers', () => {
  const readers = new ReaderRegistry([txtReader, markdownReader]);

  it('picks a reader by extension, case-insensitively', () => {
    assert.equal(readers.read('a.TXT', 'hi').format, 'txt');
    assert.equal(readers.read('a.md', 'hi').format, 'markdown');
    assert.throws(() => readers.read('a.pdf', 'hi'), ValidationError);
  });

  it('reads markdown front matter title and strips it', () => {
    const { text, title } = markdownReader.read('---\ntitle: "Ash"\n---\n# One\nBody');
    assert.equal(title, 'Ash');
    assert.equal(text, '# One\nBody');
  });

  it('rejects invalid UTF-8 and binary content', () => {
    assert.throws(() => decodeUtf8(Buffer.from([0xff, 0xfe, 0xfd])), ValidationError);
    assert.throws(() => decodeUtf8(Buffer.from('a\u0000b')), ValidationError);
  });
});

describe('chapter detection', () => {
  it('prefers the table of contents when titles are found in the body', () => {
    const text = 'Book\n\nContents\n\nThe Start ..... 1\nThe Middle ..... 9\n\nThe Start\n\nOnce.\n\nThe Middle\n\nThen.';
    const result = detectors().detect(text);
    assert.equal(result.detectedBy, 'table-of-contents');
    assert.deepEqual(result.chapters.map((c) => c.title), ['The Start', 'The Middle']);
  });

  it('detects numbered chapters and ignores a numbered contents list', () => {
    const text = 'Chapter 1\nChapter 2\n\nChapter 1: Arrival\n\nText.\n\nChapter 2: Departure\n\nText.\n\nChapter 3\n\nEnd.';
    const result = numberedHeadingDetector.detect(text);
    assert.deepEqual(result.headings.map((h) => h.title), ['Chapter 1: Arrival', 'Chapter 2: Departure', 'Chapter 3']);
    assert.ok(result.confidence > 0.85);
  });

  it('detects isolated roman numerals', () => {
    const result = detectors().detect('I\n\nFirst part.\n\nII\n\nSecond part.\n\nIII\n\nThird.');
    assert.equal(result.detectedBy, 'numbered-headings');
    assert.equal(result.chapters.length, 3);
  });

  it('parses digits, roman numerals and number words', () => {
    assert.equal(parseNumber('12'), 12);
    assert.equal(parseNumber('XIV'), 14);
    assert.equal(parseNumber('Seven'), 7);
    assert.equal(parseNumber('hello'), null);
    assert.equal(parseNumber('Twenty-One'), 21);
    assert.equal(parseNumber('twenty one'), 21);
    assert.equal(parseNumber('Ninety-Nine'), 99);
    assert.equal(parseNumber('One Hundred and Five'), 105);
    assert.equal(parseNumber('Nine Hundred Ninety-Nine'), 999);
    assert.equal(parseNumber('One Two'), 1, 'the longest leading part that is a number');
    assert.equal(parseNumber('and'), null);
  });

  it('reads chapter numbers written as words past twenty', () => {
    const words = ['Nineteen', 'Twenty', 'Twenty-One', 'Twenty-Two', 'Thirty', 'Thirty-One'];
    const text = words.map((w) => `Chapter ${w}: A Title\n\n${paragraph(30)}`).join('\n\n');
    const result = numberedHeadingDetector.detect(text);
    assert.deepEqual(result.headings.map((h) => h.title.split(':')[0]), words.map((w) => `Chapter ${w}`));
  });

  it('uses the most frequent markdown heading level', () => {
    const result = markdownHeadingDetector.detect('# Title\n\n## A\n\nx\n\n## B\n\ny\n\n```\n## not a heading\n```');
    assert.deepEqual(result.headings.map((h) => h.title), ['A', 'B']);
  });

  it('falls back to a single chapter covering the whole text', () => {
    const result = detectors().detect('Just one long story with no headings at all.');
    assert.equal(result.detectedBy, 'fallback');
    assert.deepEqual(result.chapters, [{ index: 0, title: 'Full Text', start: 0, end: 44 }]);
  });

  it('keeps long untitled openings as front matter', () => {
    const opening = paragraph(160);
    const result = detectors().detect(`${opening}\n\nChapter 1\n\nA.\n\nChapter 2\n\nB.`);
    assert.equal(result.chapters[0].title, 'Front Matter');
    assert.equal(result.chapters.length, 3);
  });

  it('does not count a table of contents as front matter, however long', () => {
    const titles = Array.from({ length: 60 }, (_, i) => `Chapter ${i + 1}: The Long Road Home Again`);
    const body = titles.map((t, i) => `${t}\n\n${paragraph(20)} ${i}.`).join('\n\n');
    const result = detectors().detect(`My Book\n\nContents\n${titles.map((t, i) => `${t} .... ${i + 3}`).join('\n')}\n\n${body}`);
    assert.equal(result.chapters.length, 60);
    assert.equal(result.chapters[0].title, titles[0]);
    const titlesOnly = detectors().detect(`Contents\n${titles.map((t) => t.replace(/^Chapter \d+: /, '')).join('\n')}\n\n${body}`);
    assert.equal(titlesOnly.chapters[0].title, titles[0], 'entries naming only the title');
    const withPreface = detectors().detect(`Preface\n\n${paragraph(160)}\n\nContents\n${titles.join('\n')}\n\n${body}`);
    assert.equal(withPreface.chapters[0].title, 'Front Matter', 'real prose before the contents still counts');
    assert.equal(withPreface.chapters.length, 61);
  });
});

describe('splitter', () => {
  it('computes the text budget from the model context', () => {
    const model = { key: 'm', contextSize: 4000, maxOutputTokens: 1000 };
    assert.equal(computeSplitBudget(model, { promptOverheadTokens: 200, memoryBudgetTokens: 300 }), 2500);
    assert.throws(() => computeSplitBudget(model, { promptOverheadTokens: 2600, memoryBudgetTokens: 300 }), ValidationError);
  });

  it('produces contiguous ranges that cover the input and respect the budget', () => {
    const text = Array.from({ length: 12 }, () => paragraph(60)).join('\n\n');
    const splits = splitRange(text, 0, text.length, 300);
    assert.ok(splits.length > 1);
    assert.equal(splits[0].start, 0);
    assert.equal(splits.at(-1).end, text.length);
    splits.forEach((s, i) => {
      assert.ok(s.tokenCount <= 300);
      if (i > 0) assert.equal(s.start, splits[i - 1].end);
    });
  });

  it('cuts at paragraph boundaries when possible', () => {
    const text = Array.from({ length: 6 }, () => paragraph(60)).join('\n\n');
    for (const split of splitRange(text, 0, text.length, 300).slice(0, -1)) {
      assert.match(text.slice(split.start, split.end), /\n\n$/);
    }
  });

  it('splits oversized paragraphs at sentences, then whitespace', () => {
    const sentences = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
    const bySentence = splitRange(sentences, 0, sentences.length, 40);
    assert.ok(bySentence.every((s) => s.tokenCount <= 40));
    assert.ok(bySentence.slice(0, -1).every((s) => /\.\s$/.test(sentences.slice(s.start, s.end))));

    const wall = 'x '.repeat(500);
    assert.ok(splitRange(wall, 0, wall.length, 50).every((s) => s.tokenCount <= 50));
  });
});

describe('ManuscriptService', () => {
  it('ingests the sample with five TOC chapters', () => {
    const { app } = createTestApp();
    const { manuscript, chapters } = ingestSample(app);
    assert.equal(manuscript.detectedBy, 'table-of-contents');
    assert.equal(chapters.length, 5);
    assert.equal(chapters[3].title, 'Chapter Four: What the Tide Took');
    assert.ok(manuscript.wordCount > 2000);
  });

  it('prepares splits once per model and reuses them', () => {
    const { app } = createTestApp();
    const { manuscript } = ingestSample(app);
    const model = app.catalog.getModel('mock-lite');
    const options = { promptOverheadTokens: 250, memoryBudgetTokens: 512 };
    const first = app.manuscripts.prepareSplits(manuscript.id, model, options);
    const second = app.manuscripts.prepareSplits(manuscript.id, model, options);
    assert.deepEqual(second.map((s) => s.id), first.map((s) => s.id));
    assert.deepEqual(first.map((s) => s.globalIndex), first.map((_, i) => i));
  });

  it('rejects unsafe, empty and oversized uploads', () => {
    const { app } = createTestApp({ maxUploadBytes: 10 });
    assert.throws(() => app.manuscripts.ingest({ fileName: 'a.txt', content: '   ' }), /empty/);
    assert.throws(() => app.manuscripts.ingest({ fileName: 'a.txt', content: 'x'.repeat(11) }), /too large/);
    assert.equal(sanitizeFileName('../../etc/passwd.txt'), 'passwd.txt');
    assert.throws(() => sanitizeFileName('noextension'), ValidationError);
    assert.throws(() => sanitizeFileName('.env'), ValidationError);
  });
});
