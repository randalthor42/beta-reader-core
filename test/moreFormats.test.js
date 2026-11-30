import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { htmlReader, pageTitle } from '../src/manuscript/readers/htmlReader.js';
import { inlineText, odtReader, parseOdtContent } from '../src/manuscript/readers/odtReader.js';
import { parseRtf, rtfReader } from '../src/manuscript/readers/rtfReader.js';
import { ValidationError } from '../src/shared/errors.js';
import { createZip } from '../src/shared/zip.js';
import { buildOdt, buildRtf, rtfEscape } from '../src/tools/documentBuilders.js';
import { createTestApp } from './helpers.js';

const BOOK = {
  title: 'Café {Book}',
  chapters: [
    { title: 'Chapter One', paragraphs: ['It’s “quoted” — back\\slash.', 'Second paragraph.'] },
    { title: 'Chapter Two', paragraphs: ['Party \u{1F389} ends.'] },
    { title: 'Chapter Three', paragraphs: ['Last one.'] },
  ],
};

describe('odt reader', () => {
  it('reads headings, paragraphs and the title', () => {
    const { text, title } = odtReader.read(buildOdt(BOOK));
    assert.equal(title, 'Café {Book}');
    assert.deepEqual(text.match(/^# .+$/gm), ['# Chapter One', '# Chapter Two', '# Chapter Three']);
    assert.match(text, /It’s “quoted” — back\\slash\./);
    assert.match(text, /Party 🎉 ends\./);
  });

  it('expands spaces, tabs and line breaks and drops notes', () => {
    const inner = 'a<text:s text:c="3"/>b<text:tab/>c<text:line-break/>d<text:span text:style-name="E">e</text:span>';
    assert.equal(inlineText(inner), 'a   b\tc\nde');
    const xml = '<office:text><text:p>Body<text:note><text:note-body><text:p>Footnote</text:p></text:note-body></text:note> end.</text:p></office:text>';
    assert.deepEqual(parseOdtContent(xml).blocks, [{ text: 'Body end.', level: 0 }]);
  });

  it('uses outline levels and heading paragraph styles', () => {
    const xml = '<office:text><text:h text:outline-level="2">Part</text:h><text:p text:style-name="Heading_3">Sub</text:p><text:p/></office:text>';
    assert.deepEqual(parseOdtContent(xml).blocks, [{ text: 'Part', level: 2 }, { text: 'Sub', level: 3 }]);
  });

  it('rejects files that are not odt', () => {
    assert.throws(() => odtReader.read(Buffer.from('nope')), /not a valid .odt/);
    assert.throws(() => odtReader.read(createZip([{ name: 'meta.xml', data: '<a/>' }])), /no content.xml/);
  });
});

describe('rtf reader', () => {
  it('round-trips text built by buildRtf, including non-ASCII', () => {
    const { text, title } = rtfReader.read(Buffer.from(buildRtf(BOOK), 'latin1'));
    assert.equal(title, 'Café {Book}');
    assert.match(text, /^Chapter One\n\nIt’s “quoted” — back\\slash\.\n\nSecond paragraph\./);
    assert.match(text, /Party 🎉 ends\./);
  });

  it('escapes braces, backslashes and non-ASCII', () => {
    assert.equal(rtfEscape('a{b}\\c'), 'a\\{b\\}\\\\c');
    assert.equal(rtfEscape('é'), '\\u233?');
    assert.equal(rtfEscape('\u{1F389}'), '\\u-10180?\\u-8311?');
  });

  it('decodes hex escapes as Windows-1252 and skips the replacement character after \\u', () => {
    assert.equal(parseRtf("{\\rtf1 \\'93Hi\\'94 \\'e9t\\'e9}").text, '“Hi” été');
    assert.equal(parseRtf('{\\rtf1\\uc2 x\\u233??y}').text, 'xéy');
  });

  it('drops font tables, headers, footnotes, pictures and ignorable destinations', () => {
    const rtf = '{\\rtf1{\\fonttbl{\\f0 Arial;}}{\\header Page}{\\*\\generator Writer}Body{\\footnote note}{\\pict 89504e47} text.\\par}';
    assert.equal(parseRtf(rtf).text, 'Body text.\n\n');
  });

  it('keeps field results but not field instructions', () => {
    const rtf = '{\\rtf1 See {\\field{\\*\\fldinst HYPERLINK "x"}{\\fldrslt the map}} now.}';
    assert.equal(parseRtf(rtf).text, 'See the map now.');
  });

  it('turns symbols and line controls into characters', () => {
    assert.equal(parseRtf('{\\rtf1 a\\tab b\\line c\\emdash d\\~e\\-f}').text, 'a\tb\nc—d ef');
  });

  it('rejects non-rtf and unbalanced documents', () => {
    assert.throws(() => rtfReader.read('plain'), /not a valid .rtf/);
    assert.throws(() => rtfReader.read('{\\rtf1 {open'), ValidationError);
    assert.throws(() => rtfReader.read('{\\rtf1 x}}'), /Unbalanced/);
  });
});

describe('html reader', () => {
  it('reads headings as chapters and the page title', () => {
    const html = '<!doctype html><html><head><title>T &amp; U</title></head><body><h1>One</h1><p>a</p><h1>Two</h1><p>b</p></body></html>';
    assert.deepEqual(htmlReader.read(html), { text: '# One\n\na\n\n# Two\n\nb', title: 'T & U' });
  });

  it('falls back to the first h1 for the title', () => {
    assert.equal(pageTitle('<body><h1>The <i>Book</i></h1></body>'), 'The Book');
    assert.equal(pageTitle('<p>no title</p>'), null);
  });

  it('removes scripts and styles', () => {
    const { text } = htmlReader.read('<html><head><style>p{color:red}</style></head><body><script>alert(1)</script><p>Safe.</p></body></html>');
    assert.equal(text, 'Safe.');
  });
});

describe('new formats end to end', () => {
  it('ingests odt, rtf and html with their chapters', () => {
    const { app } = createTestApp();
    const html = `<html><head><title>${BOOK.title}</title></head><body>${BOOK.chapters.map((c) => `<h2>${c.title}</h2><p>${c.paragraphs.join('</p><p>')}</p>`).join('')}</body></html>`;
    const uploads = [
      ['book.odt', buildOdt(BOOK), 'markdown-headings'],
      ['book.rtf', Buffer.from(buildRtf(BOOK), 'latin1'), 'numbered-headings'],
      ['book.html', html, 'markdown-headings'],
    ];
    for (const [fileName, content, detector] of uploads) {
      const { manuscript, chapters } = app.manuscripts.ingest({ fileName, content });
      assert.equal(manuscript.detectedBy, detector, fileName);
      assert.deepEqual(chapters.map((c) => c.title), ['Chapter One', 'Chapter Two', 'Chapter Three'], fileName);
      assert.equal(manuscript.title, 'Café {Book}', fileName);
    }
  });

  it('lists every supported extension', () => {
    const { app } = createTestApp();
    assert.deepEqual(app.manuscripts.readers.supportedExtensions().sort(),
      ['.docx', '.epub', '.htm', '.html', '.markdown', '.md', '.odt', '.rtf', '.txt', '.xhtml']);
  });
});
