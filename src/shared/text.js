/** Average characters per token used by the offline estimator. */
export const CHARS_PER_TOKEN = 4;

/**
 * Estimates tokens for a piece of text. Deterministic and provider-agnostic.
 *
 * @param {string} text
 * @returns {number} estimated token count
 */
export function estimateTokens(text) {
  return text ? tokensForLength(text.length) : 0;
}

/**
 * Estimates tokens for a character length.
 *
 * @param {number} length character count
 * @returns {number} estimated token count
 */
export function tokensForLength(length) {
  return length > 0 ? Math.ceil(length / CHARS_PER_TOKEN) : 0;
}

/**
 * Counts whitespace-separated words.
 *
 * @param {string} text
 * @returns {number}
 */
export function countWords(text) {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

/**
 * Normalizes raw manuscript text: Unicode NFC, LF line endings, no BOM,
 * no trailing spaces and at most one blank line between paragraphs.
 *
 * @param {string} raw
 * @returns {string}
 */
export function normalizeText(raw) {
  return raw
    .replace(/^﻿/, '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Splits text into lines while keeping absolute offsets.
 *
 * @param {string} text
 * @returns {{text: string, start: number, end: number}[]}
 */
export function scanLines(text) {
  const lines = [];
  let start = 0;
  while (start <= text.length) {
    const newline = text.indexOf('\n', start);
    const end = newline === -1 ? text.length : newline;
    lines.push({ text: text.slice(start, end), start, end });
    if (newline === -1) break;
    start = newline + 1;
  }
  return lines;
}

/**
 * Case- and whitespace-insensitive key for comparing titles.
 *
 * @param {string} value
 * @returns {string}
 */
export function titleKey(value) {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}
