import { ValidationError } from '../../shared/errors.js';
import { normalizeText } from '../../shared/text.js';
import { decodeEntities, firstElementText, getAttribute, stripProlog } from '../../shared/xml.js';
import { ZipArchive, looksLikeZip } from '../../shared/zip.js';

const CONTENT = 'content.xml';
const META = 'meta.xml';

/**
 * OpenDocument Text (.odt) reader, for LibreOffice and Google Docs exports.
 * `text:h` headings become Markdown headings at their outline level; the
 * title comes from a "Title" paragraph or meta.xml.
 *
 * @type {import('./readerRegistry.js').ManuscriptReader}
 */
export const odtReader = {
  format: 'odt',
  extensions: ['.odt'],
  read(content) {
    if (!looksLikeZip(content)) throw new ValidationError('File is not a valid .odt document');
    const zip = new ZipArchive(content);
    if (!zip.has(CONTENT)) throw new ValidationError('The .odt file has no content.xml');
    const { blocks, styledTitle } = parseOdtContent(zip.readText(CONTENT));
    const metaTitle = zip.has(META) ? firstElementText(zip.readText(META), 'dc:title') : null;
    const lines = blocks.map(({ text, level }) => (level ? `${'#'.repeat(level)} ${text}` : text));
    return { text: normalizeText(lines.join('\n\n')), title: styledTitle || metaTitle || null };
  },
};

/**
 * Extracts headings and paragraphs from an ODF content.xml in document order.
 *
 * @param {string} contentXml
 * @returns {{blocks: {text: string, level: number}[], styledTitle: string|null}}
 */
export function parseOdtContent(contentXml) {
  const xml = stripProlog(contentXml);
  const body = xml.match(/<office:text\b[^>]*>([\s\S]*)<\/office:text>/)?.[1] ?? xml;
  const cleaned = body
    .replace(/<text:(?:tracked-changes|sequence-decls|note-citation)\b[\s\S]*?<\/text:(?:tracked-changes|sequence-decls|note-citation)>/g, '')
    .replace(/<text:note\b[\s\S]*?<\/text:note>/g, '');
  const blocks = [];
  let styledTitle = null;

  for (const match of cleaned.matchAll(/<text:(h|p)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/text:\1>)/g)) {
    const [, kind, attributes, inner = ''] = match;
    const text = inlineText(inner).trim();
    if (!text) continue;
    const style = getAttribute(` ${attributes}`, 'text:style-name') ?? '';
    if (kind === 'p' && /^title$/i.test(style)) {
      styledTitle ??= text;
      continue;
    }
    if (kind === 'h') {
      const level = Number(getAttribute(` ${attributes}`, 'text:outline-level') ?? 1);
      blocks.push({ text: text.replace(/\s+/g, ' '), level: Math.min(6, Math.max(1, level || 1)) });
    } else {
      const headingStyle = style.match(/^heading[ _]?(\d)$/i);
      blocks.push({ text, level: headingStyle ? Number(headingStyle[1]) : 0 });
    }
  }
  return { blocks, styledTitle };
}

/**
 * Text of a paragraph's inline content: spans, links, `text:s` runs of
 * spaces, tabs and line breaks.
 *
 * @param {string} inner
 * @returns {string}
 */
export function inlineText(inner) {
  return decodeEntities(inner
    .replace(/<text:s\b([^>]*)\/>/g, (_, attrs) => ' '.repeat(Number(getAttribute(` ${attrs}`, 'text:c') ?? 1) || 1))
    .replace(/<text:tab\b[^>]*\/>/g, '\t')
    .replace(/<text:line-break\b[^>]*\/>/g, '\n')
    .replace(/<text:soft-page-break\b[^>]*\/>/g, '')
    .replace(/<[^>]+>/g, ''));
}
