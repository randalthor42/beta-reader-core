import { ValidationError } from '../../shared/errors.js';
import { normalizeText } from '../../shared/text.js';

/** Destinations whose content is never manuscript text. */
const SKIPPED_DESTINATIONS = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'listtable', 'listoverridetable', 'revtbl', 'rsidtbl', 'generator',
  'pict', 'object', 'header', 'headerl', 'headerr', 'headerf', 'footer', 'footerl', 'footerr', 'footerf',
  'footnote', 'annotation', 'themedata', 'colorschememapping', 'latentstyles', 'datastore', 'xmlnstbl',
  'filetbl', 'pgdsctbl', 'operator', 'author', 'company', 'creatim', 'revtim', 'printim', 'buptim',
  'keywords', 'subject', 'doccomm', 'comment', 'bkmkstart', 'bkmkend', 'field', 'fldinst',
]);

/** Windows-1252 code points for bytes 0x80-0x9F, which differ from Latin-1. */
const CP1252 = {
  0x80: '\u20ac', 0x82: '\u201a', 0x83: '\u0192', 0x84: '\u201e', 0x85: '\u2026', 0x86: '\u2020', 0x87: '\u2021',
  0x88: '\u02c6', 0x89: '\u2030', 0x8a: '\u0160', 0x8b: '\u2039', 0x8c: '\u0152', 0x8e: '\u017d', 0x91: '\u2018',
  0x92: '\u2019', 0x93: '\u201c', 0x94: '\u201d', 0x95: '\u2022', 0x96: '\u2013', 0x97: '\u2014', 0x98: '\u02dc',
  0x99: '\u2122', 0x9a: '\u0161', 0x9b: '\u203a', 0x9c: '\u0153', 0x9e: '\u017e', 0x9f: '\u0178',
};

/** Control words that stand for a character. */
const SYMBOLS = {
  par: '\n\n', line: '\n', tab: '\t', emdash: '\u2014', endash: '\u2013', lquote: '\u2018', rquote: '\u2019',
  ldblquote: '\u201c', rdblquote: '\u201d', bullet: '\u2022', emspace: ' ', enspace: ' ', qmspace: ' ', page: '\n\n',
  sect: '\n\n',
};

/**
 * Rich Text Format reader. Handles the subset word processors write for
 * prose: paragraphs, line breaks, escaped and Unicode characters, and the
 * document title from the info group. Formatting, images, headers, footers
 * and footnotes are dropped.
 *
 * @type {import('./readerRegistry.js').ManuscriptReader}
 */
export const rtfReader = {
  format: 'rtf',
  extensions: ['.rtf'],
  read(content) {
    const source = typeof content === 'string' ? content : Buffer.from(content).toString('latin1');
    if (!source.trimStart().startsWith('{\\rtf')) throw new ValidationError('File is not a valid .rtf document');
    const { text, title } = parseRtf(source);
    return { text: normalizeText(text), title };
  },
};

/**
 * Converts RTF source to plain text.
 *
 * @param {string} source RTF, with each byte as one character (latin1)
 * @returns {{text: string, title: string|null}}
 */
export function parseRtf(source) {
  const stack = [];
  let state = { skip: false, unicodeSkip: 1, destination: null };
  let pendingSkip = 0;
  let out = '';
  let title = null;
  let titleBuffer = null;
  let depth = 0;

  const emit = (chars) => {
    if (pendingSkip > 0) {
      const dropped = Math.min(pendingSkip, chars.length);
      pendingSkip -= dropped;
      chars = chars.slice(dropped);
    }
    if (!chars) return;
    if (state.destination === 'title') titleBuffer = (titleBuffer ?? '') + chars;
    else if (!state.skip) out += chars;
  };

  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '{') {
      stack.push(state);
      state = { ...state };
      depth += 1;
      i += 1;
      if (source.startsWith('\\*', i)) {
        state.skip = true;
        i += 2;
      }
    } else if (ch === '}') {
      if (state.destination === 'title' && titleBuffer !== null) {
        title ??= titleBuffer.trim() || null;
        titleBuffer = null;
      }
      state = stack.pop() ?? state;
      depth -= 1;
      i += 1;
      if (depth < 0) throw new ValidationError('Unbalanced braces in .rtf document');
    } else if (ch === '\\') {
      const next = source[i + 1];
      if (next === undefined) break;
      if (next === "'") {
        emit(decodeByte(Number.parseInt(source.slice(i + 2, i + 4), 16)));
        i += 4;
      } else if ('\\{}'.includes(next)) {
        emit(next);
        i += 2;
      } else if (next === '~') {
        emit('\u00a0');
        i += 2;
      } else if (next === '-' || next === '_') {
        emit(next === '_' ? '-' : '');
        i += 2;
      } else if (next === '\n' || next === '\r') {
        emit('\n\n');
        i += 2;
      } else if (/[a-z]/i.test(next)) {
        const match = /^([a-z]{1,32})(-?\d{1,10})? ?/i.exec(source.slice(i + 1, i + 50));
        const word = match[1];
        const param = match[2] === undefined ? null : Number(match[2]);
        i += 1 + match[0].length;
        if (word === 'u' && param !== null) {
          emit(String.fromCharCode(param < 0 ? param + 65536 : param));
          pendingSkip = state.unicodeSkip;
        } else if (word === 'uc' && param !== null) {
          state.unicodeSkip = param;
        } else if (word === 'title') {
          state.destination = 'title';
          titleBuffer = '';
        } else if (word === 'info') {
          state.skip = true;
        } else if (SKIPPED_DESTINATIONS.has(word)) {
          state.skip = true;
        } else if (word === 'fldrslt') {
          state.skip = false;
        } else if (word === 'bin' && param !== null) {
          i += param;
        } else if (Object.hasOwn(SYMBOLS, word)) {
          emit(SYMBOLS[word]);
        }
      } else {
        i += 2;
      }
    } else if (ch === '\r' || ch === '\n') {
      i += 1;
    } else {
      let end = i;
      while (end < source.length && !'\\{}\r\n'.includes(source[end])) end += 1;
      emit(Array.from(source.slice(i, end), (c) => decodeByte(c.charCodeAt(0))).join(''));
      i = end;
    }
  }
  if (depth > 0) throw new ValidationError('Unbalanced braces in .rtf document');
  return { text: out.replace(/[ \t]*\n[ \t]*/g, '\n'), title };
}

function decodeByte(code) {
  if (!Number.isFinite(code)) return '';
  return CP1252[code] ?? String.fromCharCode(code);
}
