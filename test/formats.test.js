import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { docxReader, paragraphText, parseDocument, readHeadingStyles } from '../src/manuscript/readers/docxReader.js';
import { epubReader, parsePackage, xhtmlToText } from '../src/manuscript/readers/epubReader.js';
import { ValidationError } from '../src/shared/errors.js';
import { decodeEntities, findTags, firstElementText, getAttribute, stripProlog } from '../src/shared/xml.js';
import { ZipArchive, createZip, looksLikeZip, resolveEntryPath } from '../src/shared/zip.js';
import { buildDocx, buildEpub, chaptersFromText } from '../src/tools/documentBuilders.js';
import { createTestApp, ingestSample, sampleContent } from './helpers.js';

const BOOK = {
  title: 'The Glass Orchard',
  chapters: [
    { title: 'Chapter One: Frost', paragraphs: ['Wren counted the trees before dawn.', 'Ivo said nothing & kept walking.'] },
    { title: 'Chapter Two: Thaw', paragraphs: ['The orchard rang like a struck glass.'] },
    { title: 'Chapter Three: Harvest', paragraphs: ['"Enough," Wren said.'] },
  ],
};

describe('zip archive', () => {
  it('round-trips stored and deflated entries', () => {
    const zip = new ZipArchive(createZip([
      { name: 'a.txt', data: 'stored text', store: true },
      { name: 'dir/b.txt', data: 'deflated '.repeat(200) },
      { name: 'ü/ñ.txt', data: 'unicode name' },
    ]));
    assert.deepEqual(zip.names(), ['a.txt', 'dir/b.txt', 'ü/ñ.txt']);
    assert.equal(zip.readText('a.txt'), 'stored text');
    assert.equal(zip.readText('dir/b.txt'), 'deflated '.repeat(200));
    assert.equal(zip.readText('ü/ñ.txt'), 'unicode name');
    assert.ok(zip.has('./a.txt'));
  });

  it('rejects non-zip, truncated and corrupt archives', () => {
    assert.throws(() => new ZipArchive(Buffer.from('hello')), ValidationError);
    assert.throws(() => new ZipArchive(Buffer.alloc(100)), /not a ZIP/);
    const good = createZip([{ name: 'a.txt', data: 'abc', store: true }]);
    assert.throws(() => new ZipArchive(good.subarray(0, good.length - 5)), ValidationError);

    const corrupt = Buffer.from(good);
    corrupt[30 + 'a.txt'.length] = 'x'.charCodeAt(0);
    assert.throws(() => new ZipArchive(corrupt).read('a.txt'), /Checksum mismatch/);
  });

  it('refuses entries that expand beyond the size limit', () => {
    const bomb = createZip([{ name: 'big.txt', data: Buffer.alloc(200_000) }]);
    assert.ok(bomb.length < 2_000);
    assert.throws(() => new ZipArchive(bomb, { maxUncompressedBytes: 100_000 }), /expands beyond/);
  });

  it('refuses path traversal and reports missing entries', () => {
    assert.throws(() => new ZipArchive(createZip([{ name: '../evil.txt', data: 'x' }])), /Unsafe path/);
    const zip = new ZipArchive(createZip([{ name: 'a.txt', data: 'x' }]));
    assert.throws(() => zip.read('missing.txt'), /no entry named/);
  });

  it('resolves relative entry paths and sniffs the signature', () => {
    assert.equal(resolveEntryPath('OEBPS/content.opf', 'text/c1.xhtml'), 'OEBPS/text/c1.xhtml');
    assert.equal(resolveEntryPath('OEBPS/text/c1.xhtml', '../images/a%20b.png#x'), 'OEBPS/images/a b.png');
    assert.equal(resolveEntryPath('a/b.opf', '/root.xhtml'), 'root.xhtml');
    assert.equal(looksLikeZip(createZip([])), false);
    assert.equal(looksLikeZip(createZip([{ name: 'a', data: 'b' }])), true);
    assert.equal(looksLikeZip('PK'), false);
  });
});

describe('xml helpers', () => {
  it('decodes named and numeric entities and leaves unknown ones', () => {
    assert.equal(decodeEntities('a &amp; b &lt;c&gt; &#8212; &#x2019; &bogus;'), 'a & b <c> — ’ &bogus;');
  });

  it('reads attributes, tags and element text', () => {
    const xml = stripProlog('<?xml version="1.0"?><!-- note --><r><item id="a" href=\'x.html\'/><dc:title>T &amp; U</dc:title></r>');
    const [tag] = findTags(xml, 'item');
    assert.equal(getAttribute(tag, 'id'), 'a');
    assert.equal(getAttribute(tag, 'href'), 'x.html');
    assert.equal(getAttribute(tag, 'missing'), null);
    assert.equal(firstElementText(xml, 'dc:title'), 'T & U');
    assert.equal(firstElementText(xml, 'nope'), null);
  });

  it('turns CDATA into escaped text', () => {
    assert.equal(stripProlog('<a><![CDATA[1 < 2]]></a>'), '<a>1 &lt; 2</a>');
  });
});

describe('docx reader', () => {
  it('reads title, headings and paragraphs from a built document', () => {
    const { text, title } = docxReader.read(buildDocx(BOOK));
    assert.equal(title, 'The Glass Orchard');
    assert.match(text, /^# Chapter One: Frost\n\nWren counted/);
    assert.match(text, /Ivo said nothing & kept walking\./);
    assert.equal((text.match(/^# /gm) ?? []).length, 3);
  });

  it('handles tabs, breaks, deleted text and field codes inside runs', () => {
    const xml = '<w:r><w:t>One</w:t><w:tab/><w:t>two</w:t><w:br/><w:t xml:space="preserve"> three</w:t></w:r>' +
      '<w:del><w:r><w:delText>gone</w:delText></w:r></w:del><w:r><w:instrText>PAGE</w:instrText><w:t>!</w:t></w:r>';
    assert.equal(paragraphText(xml), 'One\ttwo\n three!');
  });

  it('maps custom heading style ids through styles.xml', () => {
    const styles = '<w:styles><w:style w:styleId="ChapTitle"><w:name w:val="Heading 2"/></w:style>' +
      '<w:style w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>';
    const levels = readHeadingStyles(styles);
    assert.deepEqual([...levels], [['ChapTitle', 2]]);
    const doc = '<w:body><w:p><w:pPr><w:pStyle w:val="ChapTitle"/></w:pPr><w:r><w:t>Part A</w:t></w:r></w:p>' +
      '<w:p/><w:p><w:r><w:t>Body.</w:t></w:r></w:p></w:body>';
    assert.deepEqual(parseDocument(doc, levels).paragraphs, [{ text: 'Part A', level: 2 }, { text: 'Body.', level: 0 }]);
  });

  it('recognizes localized heading names', () => {
    const styles = '<w:style w:styleId="berschrift1"><w:name w:val="Überschrift 1"/></w:style>';
    assert.equal(readHeadingStyles(styles).get('berschrift1'), 1);
  });

  it('rejects files that are not docx', () => {
    assert.throws(() => docxReader.read(Buffer.from('plain text')), /not a valid .docx/);
    assert.throws(() => docxReader.read(createZip([{ name: 'x.xml', data: '<a/>' }])), /no main document/);
  });

  it('is detected end to end as markdown-style chapters', () => {
    const { app } = createTestApp();
    const { manuscript, chapters } = app.manuscripts.ingest({ fileName: 'orchard.docx', content: buildDocx(BOOK) });
    assert.equal(manuscript.format, 'docx');
    assert.equal(manuscript.title, 'The Glass Orchard');
    assert.equal(manuscript.detectedBy, 'markdown-headings');
    assert.deepEqual(chapters.map((c) => c.title), BOOK.chapters.map((c) => c.title));
  });
});

describe('epub reader', () => {
  it('reads chapters in spine order and skips the nav document', () => {
    const { text, title } = epubReader.read(buildEpub(BOOK));
    assert.equal(title, 'The Glass Orchard');
    assert.equal(text.indexOf('Contents'), -1);
    const headings = text.match(/^# .+$/gm);
    assert.deepEqual(headings, BOOK.chapters.map((c) => `# ${c.title}`));
    assert.match(text, /"Enough," Wren said\./);
  });

  it('parses the package manifest, spine and linear flags', () => {
    const opf = '<package><metadata><dc:title>X</dc:title></metadata><manifest>' +
      '<item id="a" href="t/a.xhtml" media-type="application/xhtml+xml"/>' +
      '<item id="b" href="t/b.xhtml" media-type="application/xhtml+xml"/></manifest>' +
      '<spine><itemref idref="b"/><itemref idref="a" linear="no"/><itemref idref="ghost"/></spine></package>';
    const pkg = parsePackage(opf, 'OPS/book.opf');
    assert.equal(pkg.title, 'X');
    assert.deepEqual(pkg.spine.map((s) => [s.path, s.linear]), [['OPS/t/b.xhtml', true], ['OPS/t/a.xhtml', false]]);
  });

  it('converts xhtml blocks, breaks, rules and footnotes to text', () => {
    const html = '<html><head><title>T</title><style>p{}</style></head><body>' +
      '<h2 class="c">The <em>Long</em><br/>Night</h2><p>First&nbsp;line<br/>second.<sup epub:type="noteref">1</sup></p>' +
      '<hr/><div><p>After &amp; more.</p></div><aside epub:type="footnote">Note text</aside></body></html>';
    assert.equal(xhtmlToText(html), '## The Long Night\n\nFirst line\nsecond.\n\n* * *\n\nAfter & more.');
  });

  it('falls back to any .opf when container.xml is missing', () => {
    const book = createZip([
      { name: 'book.opf', data: '<package><manifest><item id="a" href="a.html" media-type="text/html"/></manifest><spine><itemref idref="a"/></spine></package>' },
      { name: 'a.html', data: '<html><body><p>Hello there.</p></body></html>' },
    ]);
    assert.deepEqual(epubReader.read(book), { text: 'Hello there.', title: null });
  });

  it('rejects books without readable chapters', () => {
    const empty = createZip([{ name: 'book.opf', data: '<package><manifest/><spine/></package>' }]);
    assert.throws(() => epubReader.read(empty), /no readable chapters/);
    assert.throws(() => epubReader.read(createZip([{ name: 'a.txt', data: 'x' }])), /no package document/);
  });

  it('is ingested end to end with detected chapters', () => {
    const { app } = createTestApp();
    const { manuscript, chapters } = app.manuscripts.ingest({ fileName: 'orchard.epub', content: buildEpub(BOOK) });
    assert.equal(manuscript.format, 'epub');
    assert.equal(chapters.length, 3);
  });
});

describe('document builders', () => {
  it('splits a plain-text manuscript into chapters and ignores the contents list', () => {
    const text = 'TITLE\n\nContents\n\nChapter One: A\nChapter Two: B\n\nChapter One: A\n\nFirst\nline.\n\nChapter Two: B\n\nSecond.';
    assert.deepEqual(chaptersFromText(text), [
      { title: 'Chapter One: A', paragraphs: ['First line.'] },
      { title: 'Chapter Two: B', paragraphs: ['Second.'] },
    ]);
  });
});

describe('bundled binary samples', () => {
  it('match what scripts/make-samples.js builds', async () => {
    const { buildSamples } = await import('../scripts/make-samples.js');
    for (const { file, content } of buildSamples()) {
      assert.equal(Buffer.compare(sampleContent(file), content), 0, `samples/${file} is stale; run npm run samples`);
    }
  });

  it('give the same chapters as their text originals', () => {
    const { app } = createTestApp();
    const fromTxt = ingestSample(app, 'the-lantern-keeper.txt').chapters.map((c) => c.title);
    const fromDocx = ingestSample(app, 'the-lantern-keeper.docx').chapters.map((c) => c.title);
    assert.deepEqual(fromDocx, fromTxt);
    const fromMd = ingestSample(app, 'ash-and-ember.md').chapters.map((c) => c.title);
    const fromEpub = ingestSample(app, 'ash-and-ember.epub').chapters.map((c) => c.title);
    assert.deepEqual(fromEpub, fromMd);
  });
});
