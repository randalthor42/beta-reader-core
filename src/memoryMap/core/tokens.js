/**
 * Token estimate used to enforce view budgets. It is the larger of two counts:
 * - one token per word, number and punctuation mark: real tokenizers merge
 *   some of these (`":` or `",`), so this over-counts structure-heavy JSON;
 * - one token per 4 characters (the app's estimator for prompts): this covers
 *   long words, which real tokenizers split into several tokens.
 * A view built under a budget therefore stays under it both as the app counts
 * prompts and as a real tokenizer would.
 *
 * @param {unknown} value a string, or anything JSON-serialisable
 * @returns {number}
 */
export function estimateTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  return Math.max(countPieces(text), Math.ceil(text.length / 4));
}

const SPACE = 0;
const LETTER = 1;
const NUMBER = 2;
const OTHER = 3;
const UNICODE_CLASSES = [[/\p{L}/u, LETTER], [/\p{N}/u, NUMBER], [/\s/u, SPACE]];

/**
 * The number of matches of /\p{L}+|\p{N}+|[^\s\p{L}\p{N}]/gu in `text`: runs of
 * letters, runs of digits, and every other non-space character on its own.
 * Views are measured many times while they are built, so this walks the text
 * once, with a fast path for ASCII, instead of running that regex.
 *
 * @param {string} text
 * @returns {number}
 */
export function countPieces(text) {
  let pieces = 0;
  let previous = SPACE;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    let kind;
    if ((code >= 97 && code <= 122) || (code >= 65 && code <= 90)) kind = LETTER;
    else if (code >= 48 && code <= 57) kind = NUMBER;
    else if (code === 32 || (code >= 9 && code <= 13)) kind = SPACE;
    else if (code < 128) kind = OTHER;
    else {
      const point = text.codePointAt(i);
      const char = String.fromCodePoint(point);
      if (point > 0xffff) i += 1;
      kind = UNICODE_CLASSES.find(([pattern]) => pattern.test(char))?.[1] ?? OTHER;
    }
    if (kind === OTHER || (kind !== SPACE && kind !== previous)) pieces += 1;
    previous = kind;
  }
  return pieces;
}
