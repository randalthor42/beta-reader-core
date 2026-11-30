import { ValidationError } from '../shared/errors.js';
import { titleKey } from '../shared/text.js';

/** Formats the exporter can write. */
export const EXPORT_FORMATS = Object.freeze(['md', 'txt']);

/**
 * Writes a stored manuscript back out as clean Markdown or plain text, with
 * the detected chapters as uniform headings. Useful to check what the
 * pipeline actually read from a DOCX/EPUB/RTF file, or to normalize a
 * manuscript before sharing it.
 *
 * @param {{title: string, text: string}} manuscript
 * @param {{index: number, title: string, startOffset: number, endOffset: number}[]} chapters
 * @param {{format?: string, numbered?: boolean}} [options] numbered prefixes "1. " to chapter titles
 * @returns {string}
 */
export function exportManuscript(manuscript, chapters, { format = 'md', numbered = false } = {}) {
  if (!EXPORT_FORMATS.includes(format)) {
    throw new ValidationError(`Unknown export format "${format}". Use: ${EXPORT_FORMATS.join(', ')}`);
  }
  const sections = [...chapters].sort((a, b) => a.index - b.index).map((chapter, i) => ({
    title: numbered && chapter.title !== 'Front Matter' ? `${i + 1}. ${chapter.title}` : chapter.title,
    body: chapterBody(manuscript.text.slice(chapter.startOffset, chapter.endOffset), chapter.title),
  }));

  if (format === 'md') {
    const front = `---\ntitle: ${yamlString(manuscript.title)}\nchapters: ${sections.length}\n---\n\n# ${manuscript.title}\n`;
    return `${front}${sections.map((s) => `\n## ${s.title}\n\n${s.body}\n`).join('')}`;
  }
  const rule = (title) => '='.repeat(Math.min(72, Math.max(3, title.length)));
  const head = `${manuscript.title.toUpperCase()}\n${rule(manuscript.title)}\n`;
  return `${head}${sections.map((s) => `\n\n${s.title}\n${'-'.repeat(Math.min(72, Math.max(3, s.title.length)))}\n\n${stripMarkdown(s.body)}`).join('')}\n`;
}

/**
 * Removes the chapter's own heading line (any style: "# One", "Chapter 1",
 * "XII") and Markdown heading markers left inside the body.
 *
 * @param {string} text chapter text as stored
 * @param {string} title detected chapter title
 * @returns {string}
 */
export function chapterBody(text, title) {
  const lines = text.split('\n');
  const first = lines[0]?.replace(/^#{1,6}\s+/, '').trim() ?? '';
  const titleTail = title.split(' / ').pop();
  if (first && (titleKey(first) === titleKey(title) || titleKey(first) === titleKey(titleTail))) lines.shift();
  return lines.join('\n').replace(/^#{1,6}\s+/gm, '').trim();
}

/**
 * Turns emphasis markers into plain text for the .txt export.
 *
 * @param {string} text
 * @returns {string}
 */
export function stripMarkdown(text) {
  return text
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/(?<![\w*])\*([^*\n]+)\*(?![\w*])/g, '$1')
    .replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1');
}

function yamlString(value) {
  return /^[\w ,.'!?-]+$/.test(value) && !/^\s|\s$/.test(value) ? value : JSON.stringify(value);
}
