import { normalizeText } from '../../shared/text.js';
import { decodeUtf8 } from './readerRegistry.js';

const FRONT_MATTER = /^---\n([\s\S]*?)\n---\n?/;

/**
 * Markdown reader. Strips YAML-style front matter and reads its `title`.
 * Headings are kept so the markdown heading detector can use them.
 *
 * @type {import('./readerRegistry.js').ManuscriptReader}
 */
export const markdownReader = {
  format: 'markdown',
  extensions: ['.md', '.markdown'],
  read(content) {
    let text = normalizeText(decodeUtf8(content));
    let title = null;
    const match = text.match(FRONT_MATTER);
    if (match) {
      const titleLine = match[1].split('\n').find((line) => /^title\s*:/i.test(line));
      if (titleLine) title = titleLine.replace(/^title\s*:\s*/i, '').replace(/^["']|["']$/g, '').trim() || null;
      text = normalizeText(text.slice(match[0].length));
    }
    return { text, title };
  },
};
