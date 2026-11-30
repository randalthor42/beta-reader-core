import { readingEase } from '../ai/providers/styleChecks.js';
import { countWords } from '../shared/text.js';

const WORD = /[A-Za-z][A-Za-z'’-]*/g;
const SENTENCE_SPLIT = /(?<=[.!?…]["'”’)]?)\s+/;
const DIALOGUE = /“[^”]*”|"[^"\n]*"/g;

/**
 * @typedef {object} TextStats
 * @property {number} words
 * @property {number} sentences
 * @property {number} paragraphs
 * @property {number} avgSentenceWords average words per sentence, one decimal
 * @property {number} longestSentenceWords
 * @property {number} dialoguePercent share of characters inside quotes, 0-100
 * @property {number|null} readingEase Flesch reading ease, null for very short text
 * @property {number} readingMinutes at 230 words per minute, rounded up
 */

/** Average adult silent reading speed used for reading-time estimates. */
export const WORDS_PER_MINUTE = 230;

/**
 * Computes descriptive statistics for a piece of prose. No AI calls, no cost.
 *
 * @param {string} text
 * @returns {TextStats}
 */
export function textStats(text) {
  const sentences = splitSentences(text);
  const lengths = sentences.map((s) => (s.match(WORD) ?? []).length);
  const words = countWords(text);
  const dialogueChars = [...text.matchAll(DIALOGUE)].reduce((sum, m) => sum + m[0].length, 0);
  return {
    words,
    sentences: sentences.length,
    paragraphs: text.split(/\n\s*\n/).filter((p) => p.trim()).length,
    avgSentenceWords: sentences.length ? Math.round((lengths.reduce((a, b) => a + b, 0) / sentences.length) * 10) / 10 : 0,
    longestSentenceWords: lengths.length ? Math.max(...lengths) : 0,
    dialoguePercent: text.length ? Math.round((dialogueChars / text.length) * 100) : 0,
    readingEase: readingEase(sentences),
    readingMinutes: Math.ceil(words / WORDS_PER_MINUTE),
  };
}

/**
 * Statistics for a stored manuscript, overall and per chapter, plus the
 * chapters that stand out (much longer or shorter than the median).
 *
 * @param {{title: string, text: string}} manuscript
 * @param {{index: number, title: string, startOffset: number, endOffset: number}[]} chapters
 * @returns {{title: string, overall: TextStats, chapters: (TextStats & {index: number, title: string})[], outliers: {index: number, title: string, words: number, ratio: number}[]}}
 */
export function manuscriptStats(manuscript, chapters) {
  const perChapter = chapters.map((chapter) => ({
    index: chapter.index,
    title: chapter.title,
    ...textStats(manuscript.text.slice(chapter.startOffset, chapter.endOffset)),
  }));
  const median = medianOf(perChapter.map((c) => c.words));
  const outliers = median > 0 && perChapter.length >= 3
    ? perChapter
      .map((c) => ({ index: c.index, title: c.title, words: c.words, ratio: Math.round((c.words / median) * 100) / 100 }))
      .filter((c) => c.ratio >= 2 || c.ratio <= 0.4)
    : [];
  return { title: manuscript.title, overall: textStats(manuscript.text), chapters: perChapter, outliers };
}

/**
 * Splits prose into sentences, ignoring headings and blank lines.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function splitSentences(text) {
  return text
    .split(/\n\s*\n/)
    .filter((block) => !/^#{1,6}\s/.test(block.trim()))
    .flatMap((block) => block.replace(/\s*\n\s*/g, ' ').split(SENTENCE_SPLIT))
    .map((s) => s.trim())
    .filter((s) => /[A-Za-z]/.test(s));
}

function medianOf(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
