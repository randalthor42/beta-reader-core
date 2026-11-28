import { scanLines } from '../../shared/text.js';

const WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const CHAPTER_LINE = new RegExp(`^(?:chapter|ch\\.)\\s+(\\d+|[ivxlcdm]+|${WORDS.join('|')})\\b`, 'i');
const BARE_NUMERAL = /^(\d{1,3}|[ivxlcdm]{1,7})\.?$/i;
const ROMAN = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };

/**
 * Detects "Chapter 3", "Chapter Three", "CHAPTER IV: Title" and bare numeral
 * headings ("XII" alone on a line between blank lines).
 *
 * @type {import('./detectorRegistry.js').ChapterDetector}
 */
export const numberedHeadingDetector = {
  name: 'numbered-headings',
  detect(text) {
    const lines = scanLines(text);
    let found = [];
    lines.forEach((line, i) => {
      const value = line.text.trim();
      if (!value || value.length > 80) return;
      const chapter = value.match(CHAPTER_LINE);
      const bare = !chapter && isIsolated(lines, i) ? value.match(BARE_NUMERAL) : null;
      const token = chapter?.[1] ?? bare?.[1];
      const number = token ? parseNumber(token) : null;
      if (number !== null) found.push({ title: value, start: line.start, number });
    });
    if (found.length < 2) return null;

    const restart = found.map((h) => h.number).lastIndexOf(found[0].number);
    found = found.slice(restart);
    if (found.length < 2) return null;

    let sequential = 0;
    for (let i = 1; i < found.length; i += 1) if (found[i].number === found[i - 1].number + 1) sequential += 1;
    const confidence = 0.55 + 0.35 * (sequential / (found.length - 1));
    return { confidence, headings: found.map(({ title, start }) => ({ title, start })) };
  },
};

/**
 * Parses digits, Roman numerals or English number words.
 *
 * @param {string} token
 * @returns {number|null}
 */
export function parseNumber(token) {
  const lower = token.toLowerCase();
  if (/^\d+$/.test(lower)) return Number(lower);
  const wordIndex = WORDS.indexOf(lower);
  if (wordIndex !== -1) return wordIndex + 1;
  if (!/^[ivxlcdm]+$/.test(lower)) return null;
  let total = 0;
  for (let i = 0; i < lower.length; i += 1) {
    const value = ROMAN[lower[i]];
    const next = ROMAN[lower[i + 1]] ?? 0;
    total += value < next ? -value : value;
  }
  return total > 0 ? total : null;
}

function isIsolated(lines, i) {
  const before = lines[i - 1]?.text.trim() ?? '';
  const after = lines[i + 1]?.text.trim() ?? '';
  return before === '' && after === '';
}
