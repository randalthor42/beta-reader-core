import { scanLines, titleKey } from '../../shared/text.js';

/** The line that opens a table of contents. */
export const TOC_HEADER = /^(table of contents|contents)$/i;
/** Dot leaders and a page number at the end of a contents entry. */
export const PAGE_SUFFIX = /[\s.·…_-]*\d+\s*$/;
const MAX_ENTRY_LENGTH = 80;

/**
 * Detects chapters from a table of contents near the start of the text,
 * then locates each listed title as a standalone line in the body.
 *
 * @type {import('./detectorRegistry.js').ChapterDetector}
 */
export const tocDetector = {
  name: 'table-of-contents',
  detect(text) {
    const lines = scanLines(text);
    const searchLimit = Math.max(40, Math.floor(lines.length * 0.2));
    const headerIndex = lines.slice(0, searchLimit).findIndex((line) => TOC_HEADER.test(line.text.trim()));
    if (headerIndex === -1) return null;

    const { entries, endIndex } = readEntries(lines, headerIndex + 1);
    if (entries.length < 2) return null;

    const headings = [];
    let cursor = endIndex;
    for (const entry of entries) {
      const key = titleKey(entry);
      const found = lines.findIndex((line, i) => i >= cursor && titleKey(line.text) === key);
      if (found === -1) continue;
      headings.push({ title: lines[found].text.trim(), start: lines[found].start });
      cursor = found + 1;
    }
    if (headings.length < 2) return null;
    return { confidence: 0.95 * (headings.length / entries.length), headings };
  },
};

function readEntries(lines, from) {
  const entries = [];
  let i = from;
  let blankRun = 0;
  while (i < lines.length) {
    const value = lines[i].text.trim();
    if (!value) {
      blankRun += 1;
      if (blankRun >= 2 || (entries.length && blankRun >= 1 && !isEntry(lines[i + 1]?.text.trim() ?? ''))) break;
    } else if (isEntry(value)) {
      const entry = value.replace(PAGE_SUFFIX, '').trim();
      if (entries.some((existing) => titleKey(existing) === titleKey(entry))) break;
      blankRun = 0;
      entries.push(entry);
    } else {
      break;
    }
    i += 1;
  }
  return { entries: entries.filter(Boolean), endIndex: i };
}

function isEntry(value) {
  return value.length > 0 && value.length <= MAX_ENTRY_LENGTH && !/[.!?]["”']?$/.test(value);
}
