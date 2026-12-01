/**
 * Text helpers for untrusted model output: cleaning, word caps and keys for
 * de-duplication. Pure functions.
 */

/**
 * Removes control characters and collapses whitespace.
 *
 * @param {unknown} value
 * @returns {string} '' for non-strings
 */
export function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * @param {unknown} value
 * @param {number} words maximum number of words
 * @returns {string} cleaned text, cut to `words` words
 */
export function capWords(value, words) {
  const parts = cleanText(value).split(' ').filter(Boolean);
  return parts.slice(0, words).join(' ');
}

/**
 * Case-, accent- and punctuation-insensitive key, for de-duplication and name matching.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function textKey(value) {
  return cleanText(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * @param {string} text
 * @param {number} words
 * @returns {string} the first clause (up to ";"), cut to `words` words
 */
export function firstClause(text, words) {
  return capWords(String(text ?? '').split(';')[0], words);
}
