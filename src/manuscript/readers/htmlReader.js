import { normalizeText } from '../../shared/text.js';
import { decodeEntities } from '../../shared/xml.js';
import { xhtmlToText } from './epubReader.js';
import { decodeUtf8 } from './readerRegistry.js';

/**
 * HTML reader for manuscripts saved as web pages (e.g. "Download as HTML"
 * from an online editor). Uses the same conversion as EPUB chapters, so
 * `<h1>`-`<h6>` become Markdown headings. The title comes from `<title>` or
 * the first `<h1>` when the head has none.
 *
 * @type {import('./readerRegistry.js').ManuscriptReader}
 */
export const htmlReader = {
  format: 'html',
  extensions: ['.html', '.htm', '.xhtml'],
  read(content) {
    const html = decodeUtf8(content);
    return { text: normalizeText(xhtmlToText(html)), title: pageTitle(html) };
  },
};

/**
 * @param {string} html
 * @returns {string|null}
 */
export function pageTitle(html) {
  const raw = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]
    ?? html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  if (!raw) return null;
  const title = decodeEntities(raw.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
  return title || null;
}
