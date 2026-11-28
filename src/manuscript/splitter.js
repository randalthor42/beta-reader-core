import { ValidationError } from '../shared/errors.js';
import { CHARS_PER_TOKEN, tokensForLength } from '../shared/text.js';

/**
 * @typedef {object} Range
 * @property {number} start inclusive offset
 * @property {number} end exclusive offset
 */

/**
 * Tokens of manuscript text that fit in one request for a model.
 *
 * @param {import('../ai/modelCatalog.js').Model} model
 * @param {{promptOverheadTokens: number, memoryBudgetTokens: number, minSplitTokens?: number, maxSplitTokens?: number}} options
 * @returns {number} maximum tokens per split
 * @throws {ValidationError} when the model context is too small
 */
export function computeSplitBudget(model, { promptOverheadTokens, memoryBudgetTokens, minSplitTokens = 256, maxSplitTokens = Infinity }) {
  const available = model.contextSize - model.maxOutputTokens - promptOverheadTokens - memoryBudgetTokens;
  if (available < minSplitTokens) {
    throw new ValidationError(`Model ${model.key} leaves only ${available} tokens for manuscript text`, { modelKey: model.key, available });
  }
  return Math.min(available, maxSplitTokens);
}

/**
 * Splits [start, end) into contiguous ranges of at most `maxTokens`, cutting at
 * paragraph boundaries first, then sentences, then whitespace.
 *
 * @param {string} text full manuscript text
 * @param {number} start
 * @param {number} end
 * @param {number} maxTokens
 * @returns {(Range & {tokenCount: number})[]}
 */
export function splitRange(text, start, end, maxTokens) {
  const maxChars = maxTokens * CHARS_PER_TOKEN;
  const units = [];
  for (const paragraph of boundaryRanges(text, start, end, /\n[ \t]*\n\s*/g)) {
    if (paragraph.end - paragraph.start <= maxChars) {
      units.push(paragraph);
      continue;
    }
    for (const sentence of boundaryRanges(text, paragraph.start, paragraph.end, /[.!?]["'”’)]*\s+/g)) {
      if (sentence.end - sentence.start <= maxChars) units.push(sentence);
      else units.push(...hardRanges(text, sentence.start, sentence.end, maxChars));
    }
  }

  const splits = [];
  let current = null;
  for (const unit of units) {
    if (current && unit.end - current.start > maxChars) {
      splits.push(current);
      current = null;
    }
    current = current ? { start: current.start, end: unit.end } : { ...unit };
  }
  if (current) splits.push(current);
  return splits.map((range) => ({ ...range, tokenCount: tokensForLength(range.end - range.start) }));
}

/**
 * Cuts [start, end) after every match of `separator`, keeping the separator
 * with the preceding range so ranges stay contiguous.
 *
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {RegExp} separator global regex
 * @returns {Range[]}
 */
export function boundaryRanges(text, start, end, separator) {
  const ranges = [];
  const re = new RegExp(separator.source, 'g');
  re.lastIndex = start;
  let position = start;
  let match;
  while ((match = re.exec(text)) && match.index < end) {
    const cut = Math.min(match.index + match[0].length, end);
    if (cut > position) ranges.push({ start: position, end: cut });
    position = cut;
    if (match[0].length === 0) re.lastIndex += 1;
  }
  if (position < end) ranges.push({ start: position, end });
  return ranges;
}

function hardRanges(text, start, end, maxChars) {
  const ranges = [];
  let position = start;
  while (end - position > maxChars) {
    let cut = text.lastIndexOf(' ', position + maxChars);
    if (cut <= position + maxChars / 2) cut = position + maxChars;
    else cut += 1;
    ranges.push({ start: position, end: cut });
    position = cut;
  }
  ranges.push({ start: position, end });
  return ranges;
}
