import { ValidationError } from '../../shared/errors.js';
import { normalizeText } from '../../shared/text.js';
import { decodeEntities, findTags, firstElementText, getAttribute, stripProlog } from '../../shared/xml.js';
import { ZipArchive, looksLikeZip, resolveEntryPath } from '../../shared/zip.js';

const CONTAINER = 'META-INF/container.xml';
const HTML_TYPES = new Set(['application/xhtml+xml', 'text/html']);
const BLOCK_TAGS = 'p|div|section|article|blockquote|li|tr|pre|aside|header|footer|figure|figcaption|dt|dd';

/**
 * EPUB (2 and 3) reader. Follows container.xml to the package document, then
 * reads the XHTML files in spine order. HTML headings become Markdown headings
 * so chapter detection works the same way as for .md manuscripts. Navigation
 * documents and non-linear spine items (notes, covers) are skipped.
 *
 * @type {import('./readerRegistry.js').ManuscriptReader}
 */
export const epubReader = {
  format: 'epub',
  extensions: ['.epub'],
  read(content) {
    if (!looksLikeZip(content)) throw new ValidationError('File is not a valid .epub book');
    const zip = new ZipArchive(content);
    const packagePath = findPackagePath(zip);
    const pkg = parsePackage(zip.readText(packagePath), packagePath);

    const documents = pkg.spine
      .filter((item) => item.linear && HTML_TYPES.has(item.mediaType) && !item.properties.includes('nav'))
      .filter((item) => zip.has(item.path));
    if (!documents.length) throw new ValidationError('The .epub file has no readable chapters');

    const parts = documents.map((item) => xhtmlToText(zip.readText(item.path))).filter((text) => text.trim());
    return { text: normalizeText(parts.join('\n\n')), title: pkg.title };
  },
};

/**
 * @param {ZipArchive} zip
 * @returns {string} path of the OPF package document
 */
export function findPackagePath(zip) {
  if (zip.has(CONTAINER)) {
    const rootfile = findTags(zip.readText(CONTAINER), 'rootfile')
      .map((tag) => ({ path: getAttribute(tag, 'full-path'), type: getAttribute(tag, 'media-type') }))
      .find((item) => item.path && (!item.type || item.type === 'application/oebps-package+xml'));
    if (rootfile && zip.has(rootfile.path)) return rootfile.path;
  }
  const fallback = zip.names().find((name) => name.toLowerCase().endsWith('.opf'));
  if (!fallback) throw new ValidationError('The .epub file has no package document');
  return fallback;
}

/**
 * Parses the OPF package: title, manifest and spine.
 *
 * @param {string} opfXml
 * @param {string} packagePath used to resolve manifest hrefs
 * @returns {{title: string|null, spine: {id: string, path: string, mediaType: string, linear: boolean, properties: string[]}[]}}
 */
export function parsePackage(opfXml, packagePath) {
  const xml = stripProlog(opfXml);
  const manifest = new Map();
  for (const tag of findTags(xml, 'item')) {
    const id = getAttribute(tag, 'id');
    const href = getAttribute(tag, 'href');
    if (!id || !href) continue;
    manifest.set(id, {
      path: resolveEntryPath(packagePath, href),
      mediaType: getAttribute(tag, 'media-type') ?? '',
      properties: (getAttribute(tag, 'properties') ?? '').split(/\s+/).filter(Boolean),
    });
  }

  const spine = [];
  for (const tag of findTags(xml, 'itemref')) {
    const id = getAttribute(tag, 'idref');
    const item = id ? manifest.get(id) : null;
    if (!item) continue;
    spine.push({ id, ...item, linear: getAttribute(tag, 'linear') !== 'no' });
  }
  const title = firstElementText(xml, 'dc:title') || null;
  return { title, spine };
}

/**
 * Converts one XHTML content document to plain text with Markdown headings.
 *
 * @param {string} xhtml
 * @returns {string}
 */
export function xhtmlToText(xhtml) {
  let html = stripProlog(xhtml);
  html = html.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html;
  html = html
    .replace(/<(script|style|head|nav)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<(sup|aside)\b[^>]*epub:type\s*=\s*["'](?:noteref|footnote|endnote)["'][^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => {
      const title = decodeEntities(inner.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
      return title ? `\n\n${'#'.repeat(Number(level))} ${title}\n\n` : '';
    })
    .replace(/<hr\b[^>]*>/gi, '\n\n* * *\n\n')
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(new RegExp(`</?(?:${BLOCK_TAGS})\\b[^>]*>`, 'gi'), '\n\n')
    .replace(/<[^>]+>/g, '');

  return decodeEntities(html)
    .split('\n')
    .map((line) => line.replace(/[ \t ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
