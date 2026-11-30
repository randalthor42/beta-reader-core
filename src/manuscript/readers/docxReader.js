import { ValidationError } from '../../shared/errors.js';
import { normalizeText } from '../../shared/text.js';
import { decodeEntities, firstElementText, getAttribute, stripProlog } from '../../shared/xml.js';
import { ZipArchive, looksLikeZip } from '../../shared/zip.js';

const DOCUMENT = 'word/document.xml';
const CORE_PROPERTIES = 'docProps/core.xml';
const STYLES = 'word/styles.xml';
const HEADING_STYLE = /^(?:heading|[üu]berschrift|titre|titolo|t[íi]tulo)\s*([1-6])$/i;

/**
 * Word (.docx) reader. Extracts paragraph text from the main document part.
 * Paragraphs styled as headings become Markdown headings ("# Chapter One") so
 * the existing Markdown heading detector finds the chapters. The document
 * title comes from the "Title" paragraph style or the file properties.
 *
 * @type {import('./readerRegistry.js').ManuscriptReader}
 */
export const docxReader = {
  format: 'docx',
  extensions: ['.docx'],
  read(content) {
    if (!looksLikeZip(content)) throw new ValidationError('File is not a valid .docx document');
    const zip = new ZipArchive(content);
    if (!zip.has(DOCUMENT)) throw new ValidationError('The .docx file has no main document');

    const headingLevels = zip.has(STYLES) ? readHeadingStyles(zip.readText(STYLES)) : new Map();
    const { paragraphs, styledTitle } = parseDocument(zip.readText(DOCUMENT), headingLevels);
    const propertiesTitle = zip.has(CORE_PROPERTIES) ? firstElementText(zip.readText(CORE_PROPERTIES), 'dc:title') : null;

    const lines = paragraphs.map(({ text, level }) => (level ? `${'#'.repeat(level)} ${text}` : text));
    return { text: normalizeText(lines.join('\n\n')), title: styledTitle || propertiesTitle || null };
  },
};

/**
 * Maps style ids to heading levels, using each style's display name so that
 * custom ids ("Heading1Char", "berschrift1") still resolve.
 *
 * @param {string} stylesXml
 * @returns {Map<string, number>}
 */
export function readHeadingStyles(stylesXml) {
  const levels = new Map();
  for (const match of stripProlog(stylesXml).matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const id = getAttribute(` ${match[1]}`, 'w:styleId');
    const nameTag = match[2].match(/<w:name\b[^>]*>/);
    const name = nameTag ? getAttribute(nameTag[0], 'w:val') : null;
    const level = headingLevel(name) ?? headingLevel(id);
    if (id && level) levels.set(id, level);
  }
  return levels;
}

/**
 * @param {string} documentXml
 * @param {Map<string, number>} headingLevels style id to heading level
 * @returns {{paragraphs: {text: string, level: number}[], styledTitle: string|null}}
 */
export function parseDocument(documentXml, headingLevels = new Map()) {
  const xml = stripProlog(documentXml);
  const body = xml.match(/<w:body\b[^>]*>([\s\S]*)<\/w:body>/)?.[1] ?? xml;
  const paragraphs = [];
  let styledTitle = null;

  for (const match of body.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)) {
    const inner = match[1] ?? '';
    const text = paragraphText(inner).trim();
    const styleTag = inner.match(/<w:pStyle\b[^>]*>/);
    const style = styleTag ? getAttribute(styleTag[0], 'w:val') : null;

    if (!text) {
      if (/<w:br\b[^>]*w:type\s*=\s*["']page["']/.test(inner)) paragraphs.push({ text: '', level: 0 });
      continue;
    }
    if (style && /^title$/i.test(style)) {
      styledTitle ??= text;
      continue;
    }
    const level = (style && (headingLevels.get(style) ?? headingLevel(style))) || 0;
    paragraphs.push({ text: level ? text.replace(/\s+/g, ' ') : text, level });
  }
  return { paragraphs: paragraphs.filter((p) => p.text), styledTitle };
}

/**
 * Concatenates the runs of one paragraph, honouring tabs and line breaks and
 * skipping deleted (tracked-change) text, field codes and footnote refs.
 *
 * @param {string} paragraphXml inner XML of a w:p element
 * @returns {string}
 */
export function paragraphText(paragraphXml) {
  const cleaned = paragraphXml
    .replace(/<w:del\b[\s\S]*?<\/w:del>/g, '')
    .replace(/<w:instrText\b[\s\S]*?<\/w:instrText>/g, '')
    .replace(/<w:footnoteReference\b[^>]*\/>/g, '');
  let out = '';
  for (const token of cleaned.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:(?:br|cr)\b[^>]*\/>|<w:noBreakHyphen\b[^>]*\/>/g)) {
    const tag = token[0];
    if (token[1] !== undefined) out += decodeEntities(token[1]);
    else if (tag.startsWith('<w:tab')) out += '\t';
    else if (tag.startsWith('<w:noBreakHyphen')) out += '-';
    else if (!/w:type\s*=\s*["']page["']/.test(tag)) out += '\n';
  }
  return out;
}

function headingLevel(name) {
  if (!name) return null;
  const match = name.replace(/[^A-Za-zÀ-ÿ0-9 ]/g, '').trim().match(HEADING_STYLE);
  return match ? Number(match[1]) : null;
}
