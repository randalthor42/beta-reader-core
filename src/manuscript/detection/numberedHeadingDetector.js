import { scanLines } from '../../shared/text.js';

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const NUMBER_WORD = `(?:${[...UNITS.slice(1), ...TENS.filter(Boolean), 'hundred'].join('|')})`;
/** "Twenty-One", "One Hundred and Five": number words joined by spaces or hyphens, "and" allowed inside. */
const NUMBER_WORDS = `${NUMBER_WORD}(?:(?:[\\s-]+and)?[\\s-]+${NUMBER_WORD})*`;
const CHAPTER_LINE = new RegExp(`^(?:chapter|ch\\.)\\s+(\\d+|[ivxlcdm]+|${NUMBER_WORDS})\\b`, 'i');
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
 * Parses digits, Roman numerals or English number words from one to 999
 * ("Seven", "Twenty-One", "One Hundred and Five"). Words that do not form a
 * number give the number of their longest leading part that does
 * ("One Two" → 1), or null.
 *
 * @param {string} token
 * @returns {number|null}
 */
export function parseNumber(token) {
  const lower = token.toLowerCase().trim();
  if (/^\d+$/.test(lower)) return Number(lower);
  if (/^[a-z]+(?:[\s-]+[a-z]+)*$/.test(lower) && !/^[ivxlcdm]+$/.test(lower)) {
    const words = lower.split(/[\s-]+/);
    for (let length = words.length; length > 0; length -= 1) {
      const value = numberFromWords(words.slice(0, length));
      if (value !== null) return value;
    }
    return null;
  }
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

/** 1-99 from ["twenty", "one"], ["seven"], ["forty"]; null when the words are not exactly such a number. */
function belowHundred(words) {
  if (words.length === 1) {
    const unit = UNITS.indexOf(words[0]);
    if (unit > 0) return unit;
    const tens = TENS.indexOf(words[0]);
    return tens > 1 ? tens * 10 : null;
  }
  if (words.length === 2) {
    const tens = TENS.indexOf(words[0]);
    const unit = UNITS.indexOf(words[1]);
    return tens > 1 && unit > 0 && unit < 10 ? tens * 10 + unit : null;
  }
  return null;
}

/** 1-999 from number words, "hundred" and an optional "and"; null when they are not exactly such a number. */
function numberFromWords(words) {
  const hundred = words.indexOf('hundred');
  if (hundred === -1) return words.includes('and') ? null : belowHundred(words);
  const count = hundred === 0 ? 1 : belowHundred(words.slice(0, hundred));
  if (count === null || count > 9) return null;
  let rest = words.slice(hundred + 1);
  if (rest[0] === 'and') rest = rest.slice(1);
  if (!rest.length) return words.at(-1) === 'and' ? null : count * 100;
  const tail = belowHundred(rest);
  return tail === null ? null : count * 100 + tail;
}
