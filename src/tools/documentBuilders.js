import { escapeXml } from '../shared/xml.js';
import { createZip } from '../shared/zip.js';

/**
 * Builders for minimal but valid .docx and .epub files. They are used to
 * generate the bundled samples and test fixtures, so the readers can be
 * exercised without any office suite or e-book tooling.
 */

/**
 * @typedef {object} BuilderChapter
 * @property {string} title
 * @property {string[]} paragraphs
 */

const DOCX_CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`;

const DOCX_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`;

const DOCX_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
</w:styles>`;

/**
 * Builds a .docx with a Title paragraph and one Heading 1 per chapter.
 *
 * @param {{title: string, chapters: BuilderChapter[], headingStyle?: string}} book
 * @returns {Buffer}
 */
export function buildDocx({ title, chapters, headingStyle = 'Heading1' }) {
  const paragraph = (text, style) => {
    const props = style ? `<w:pPr><w:pStyle w:val="${escapeXml(style)}"/></w:pPr>` : '';
    return `<w:p>${props}<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
  };
  const body = [
    paragraph(title, 'Title'),
    ...chapters.flatMap((chapter) => [paragraph(chapter.title, headingStyle), ...chapter.paragraphs.map((p) => paragraph(p))]),
  ].join('\n    ');

  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${body}
    <w:sectPr/>
  </w:body>
</w:document>`;

  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>${escapeXml(title)}</dc:title>
</cp:coreProperties>`;

  return createZip([
    { name: '[Content_Types].xml', data: DOCX_CONTENT_TYPES },
    { name: '_rels/.rels', data: DOCX_RELS },
    { name: 'word/document.xml', data: document },
    { name: 'word/styles.xml', data: DOCX_STYLES },
    { name: 'docProps/core.xml', data: core },
  ]);
}

/**
 * Builds an EPUB 3 with one XHTML file per chapter plus a navigation document.
 *
 * @param {{title: string, chapters: BuilderChapter[], identifier?: string}} book
 * @returns {Buffer}
 */
export function buildEpub({ title, chapters, identifier = 'urn:uuid:00000000-0000-4000-8000-000000000000' }) {
  const files = chapters.map((chapter, i) => ({
    id: `ch${i + 1}`,
    href: `text/chapter-${i + 1}.xhtml`,
    content: xhtml(chapter.title, `<h1>${escapeXml(chapter.title)}</h1>\n${chapter.paragraphs.map((p) => `<p>${escapeXml(p)}</p>`).join('\n')}`),
  }));
  const nav = xhtml('Contents', `<nav epub:type="toc"><ol>${files.map((f, i) => `<li><a href="${f.href}">${escapeXml(chapters[i].title)}</a></li>`).join('')}</ol></nav>`);

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">${escapeXml(identifier)}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    ${files.map((f) => `<item id="${f.id}" href="${f.href}" media-type="application/xhtml+xml"/>`).join('\n    ')}
  </manifest>
  <spine>
    <itemref idref="nav" linear="no"/>
    ${files.map((f) => `<itemref idref="${f.id}"/>`).join('\n    ')}
  </spine>
</package>`;

  const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;

  return createZip([
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: container },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/nav.xhtml', data: nav },
    ...files.map((f) => ({ name: `OEBPS/${f.href}`, data: f.content })),
  ]);
}

/**
 * Builds an OpenDocument Text file with a Title paragraph and one level-1
 * heading per chapter.
 *
 * @param {{title: string, chapters: BuilderChapter[]}} book
 * @returns {Buffer}
 */
export function buildOdt({ title, chapters }) {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
  const body = [
    `<text:p text:style-name="Title">${escapeXml(title)}</text:p>`,
    ...chapters.flatMap((chapter) => [
      `<text:h text:outline-level="1">${escapeXml(chapter.title)}</text:h>`,
      ...chapter.paragraphs.map((p) => `<text:p text:style-name="Text_20_body">${escapeXml(p)}</text:p>`),
    ]),
  ].join('\n      ');
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${ns} office:version="1.3">
  <office:body>
    <office:text>
      ${body}
    </office:text>
  </office:body>
</office:document-content>`;
  const meta = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <office:meta><dc:title>${escapeXml(title)}</dc:title></office:meta>
</office:document-meta>`;
  return createZip([
    { name: 'mimetype', data: 'application/vnd.oasis.opendocument.text', store: true },
    { name: 'content.xml', data: content },
    { name: 'meta.xml', data: meta },
  ]);
}

/**
 * Builds an RTF document: title in the info group, chapter headings in bold,
 * non-ASCII characters as \u escapes.
 *
 * @param {{title: string, chapters: BuilderChapter[]}} book
 * @returns {string}
 */
export function buildRtf({ title, chapters }) {
  const paragraphs = chapters.flatMap((chapter) => [`{\\b ${rtfEscape(chapter.title)}}`, ...chapter.paragraphs.map(rtfEscape)]);
  return [
    '{\\rtf1\\ansi\\deff0',
    '{\\fonttbl{\\f0 Times New Roman;}}',
    `{\\info{\\title ${rtfEscape(title)}}}`,
    ...paragraphs.map((p) => `\\pard ${p}\\par`),
    '}',
  ].join('\n');
}

/**
 * Escapes text for RTF: braces and backslashes, and \uN? for non-ASCII
 * (surrogate pairs for characters outside the Basic Multilingual Plane).
 *
 * @param {string} text
 * @returns {string}
 */
export function rtfEscape(text) {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const code = text.charCodeAt(i);
    if (ch === '\\' || ch === '{' || ch === '}') out += `\\${ch}`;
    else if (code < 128) out += ch;
    else out += `\\u${code > 32767 ? code - 65536 : code}?`;
  }
  return out;
}

/**
 * Splits a plain-text manuscript with "Chapter" headings into builder chapters.
 *
 * @param {string} text normalized manuscript text
 * @param {RegExp} [heading] matches a chapter heading line
 * @returns {BuilderChapter[]}
 */
export function chaptersFromText(text, heading = /^(?:chapter\b.*|#+\s+.+)$/i) {
  const chapters = [];
  for (const block of text.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean)) {
    if (heading.test(block) && !block.includes('\n')) {
      chapters.push({ title: block.replace(/^#+\s+/, ''), paragraphs: [] });
    } else if (chapters.length) {
      chapters[chapters.length - 1].paragraphs.push(block.replace(/\s*\n\s*/g, ' '));
    }
  }
  return chapters;
}

function xhtml(title, body) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
<head><title>${escapeXml(title)}</title></head>
<body>
${body}
</body>
</html>`;
}
