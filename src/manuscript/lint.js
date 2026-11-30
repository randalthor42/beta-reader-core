import { scanLines } from '../shared/text.js';

/**
 * @typedef {object} LintFinding
 * @property {string} rule rule id, e.g. "unbalanced-quotes"
 * @property {number} line 1-based line number
 * @property {number} column 1-based column
 * @property {string} excerpt short context around the problem
 * @property {string} message
 */

/**
 * @typedef {object} LintRule
 * @property {string} id
 * @property {string} description
 * @property {'paragraph'|'manuscript'} scope paragraph rules see one paragraph; manuscript rules see the whole text
 * @property {(text: string, offset: number) => {index: number, length?: number, message: string}[]} check
 */

const ABBREVIATIONS = /\b(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|vs|etc|e\.g|i\.e|No|Mt|Prof|Capt|Lt|Col|Gen|Rev)\.$/;

/** @type {LintRule[]} */
export const LINT_RULES = [
  {
    id: 'unbalanced-quotes',
    description: 'A paragraph opens a double quote it never closes, or the reverse.',
    scope: 'paragraph',
    check(text) {
      const straight = countOf(text, '"');
      const open = countOf(text, '“');
      const close = countOf(text, '”');
      const problems = [];
      if (straight % 2 === 1) problems.push({ index: text.lastIndexOf('"'), message: 'Odd number of straight double quotes in this paragraph.' });
      if (open !== close) {
        const index = open > close ? text.lastIndexOf('“') : text.indexOf('”');
        const continues = open === close + 1 && /“[^”]*$/.test(text);
        if (!continues || !isDialogueContinuation(text)) {
          problems.push({ index, message: `${open} opening and ${close} closing curly quotes in this paragraph.` });
        }
      }
      return problems;
    },
  },
  {
    id: 'unbalanced-brackets',
    description: 'Parentheses or square brackets that do not pair up inside a paragraph.',
    scope: 'paragraph',
    check(text) {
      const problems = [];
      for (const [open, close] of [['(', ')'], ['[', ']']]) {
        let depth = 0;
        for (let i = 0; i < text.length; i += 1) {
          if (text[i] === open) depth += 1;
          if (text[i] === close) {
            if (isListMarker(text, i)) continue;
            depth -= 1;
            if (depth < 0) {
              problems.push({ index: i, message: `"${close}" without a matching "${open}".` });
              depth = 0;
            }
          }
        }
        if (depth > 0) problems.push({ index: text.lastIndexOf(open), message: `"${open}" is never closed.` });
      }
      return problems;
    },
  },
  {
    id: 'double-space',
    description: 'Two or more spaces between words.',
    scope: 'paragraph',
    check(text) {
      return [...text.matchAll(/(?<=\S) {2,}(?=\S)/g)].map((m) => ({ index: m.index, length: m[0].length, message: `${m[0].length} spaces in a row.` }));
    },
  },
  {
    id: 'repeated-word',
    description: 'The same word twice in a row ("the the").',
    scope: 'paragraph',
    check(text) {
      return [...text.matchAll(/\b([A-Za-z']+)\s+\1\b/gi)]
        .filter((m) => !/^(?:had|that|very|no|yes|bye|ha|knock|so|well|now|go|come)$/i.test(m[1]))
        .map((m) => ({ index: m.index, length: m[0].length, message: `"${m[1]}" is repeated.` }));
    },
  },
  {
    id: 'space-before-punctuation',
    description: 'A space before a comma, period, colon, semicolon, question or exclamation mark.',
    scope: 'paragraph',
    check(text) {
      return [...text.matchAll(/(?<=\w) +([,.;:!?])(?=\s|$|["”])/g)]
        .filter((m) => !(m[1] === '.' && text.slice(m.index).startsWith(' ...')))
        .map((m) => ({ index: m.index, length: m[0].length, message: `Space before "${m[1]}".` }));
    },
  },
  {
    id: 'missing-space-after-punctuation',
    description: 'A sentence that starts straight after the previous one\'s punctuation ("end.Next").',
    scope: 'paragraph',
    check(text) {
      return [...text.matchAll(/([a-z][.!?,;])([A-Z][a-z])/g)]
        .filter((m) => !ABBREVIATIONS.test(text.slice(Math.max(0, m.index - 5), m.index + 2)))
        .filter((m) => !/\w\.\w+\.\w/.test(text.slice(Math.max(0, m.index - 4), m.index + 6)))
        .map((m) => ({ index: m.index + 1, length: 2, message: `No space after "${m[1][1]}".` }));
    },
  },
  {
    id: 'mixed-quotes',
    description: 'Both straight (") and curly (“”) double quotes are used in the manuscript.',
    scope: 'manuscript',
    check(text) {
      const straight = countOf(text, '"');
      const curly = countOf(text, '“') + countOf(text, '”');
      if (!straight || !curly) return [];
      const minority = straight < curly ? '"' : '“';
      return [{ index: text.indexOf(minority), message: `${straight} straight and ${curly} curly double quotes; pick one style.` }];
    },
  },
  {
    id: 'mixed-dashes',
    description: 'Em dashes are written in more than one way (—, --, spaced or unspaced).',
    scope: 'manuscript',
    check(text) {
      const styles = {
        'em dash (—)': countMatches(text, /\S—\S/g),
        'spaced em dash ( — )': countMatches(text, / — /g),
        'double hyphen (--)': countMatches(text, /(?<!-)--(?!-)/g),
        'spaced en dash ( – )': countMatches(text, / – /g),
      };
      const used = Object.entries(styles).filter(([, n]) => n > 0);
      if (used.length < 2) return [];
      used.sort((a, b) => a[1] - b[1]);
      const pattern = { 'em dash (—)': /\S—\S/, 'spaced em dash ( — )': / — /, 'double hyphen (--)': /(?<!-)--(?!-)/, 'spaced en dash ( – )': / – / }[used[0][0]];
      return [{ index: text.search(pattern), message: `Dash styles mixed: ${used.map(([s, n]) => `${s} ×${n}`).join(', ')}.` }];
    },
  },
  {
    id: 'mixed-ellipses',
    description: 'Both the ellipsis character (…) and three periods (...) are used.',
    scope: 'manuscript',
    check(text) {
      const single = countOf(text, '…');
      const dots = countMatches(text, /(?<!\.)\.\.\.(?!\.)/g);
      if (!single || !dots) return [];
      const index = single < dots ? text.indexOf('…') : text.search(/(?<!\.)\.\.\.(?!\.)/);
      return [{ index, message: `${single} … and ${dots} "..." ellipses; pick one style.` }];
    },
  },
];

/**
 * Checks a manuscript for mechanical formatting problems. No AI involved;
 * findings are sorted by position and point at line/column in the text.
 *
 * @param {string} text normalized manuscript text
 * @param {{rules?: string[], limitPerRule?: number}} [options] restrict to some rule ids; cap findings per rule
 * @returns {{findings: LintFinding[], counts: Record<string, number>, truncated: boolean}}
 */
export function lintManuscript(text, { rules, limitPerRule = 50 } = {}) {
  const active = rules?.length ? LINT_RULES.filter((r) => rules.includes(r.id)) : LINT_RULES;
  const unknown = (rules ?? []).filter((id) => !LINT_RULES.some((r) => r.id === id));
  if (unknown.length) throw new RangeError(`Unknown lint rule: ${unknown.join(', ')}`);

  const lines = scanLines(text);
  const raw = [];
  for (const rule of active) {
    const targets = rule.scope === 'manuscript' ? [{ start: 0, text }] : paragraphs(text);
    for (const target of targets) {
      if (rule.scope === 'paragraph' && /^#{1,6}\s/.test(target.text)) continue;
      for (const problem of rule.check(target.text, target.start)) {
        if (problem.index < 0) continue;
        raw.push({ rule: rule.id, offset: target.start + problem.index, length: problem.length ?? 1, message: problem.message });
      }
    }
  }

  const counts = {};
  let truncated = false;
  const findings = [];
  for (const item of raw.sort((a, b) => a.offset - b.offset || a.rule.localeCompare(b.rule))) {
    counts[item.rule] = (counts[item.rule] ?? 0) + 1;
    if (counts[item.rule] > limitPerRule) {
      truncated = true;
      continue;
    }
    const { line, column } = position(lines, item.offset);
    findings.push({ rule: item.rule, line, column, excerpt: excerpt(text, item.offset, item.length), message: item.message });
  }
  return { findings, counts, truncated };
}

/**
 * Splits text into paragraphs with their absolute start offsets.
 *
 * @param {string} text
 * @returns {{start: number, text: string}[]}
 */
export function paragraphs(text) {
  const result = [];
  const pattern = /\n\s*\n/g;
  let start = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > start) result.push({ start, text: text.slice(start, match.index) });
    start = match.index + match[0].length;
  }
  if (start < text.length) result.push({ start, text: text.slice(start) });
  return result;
}

function position(lines, offset) {
  let low = 0;
  let high = lines.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (lines[mid].start <= offset) low = mid;
    else high = mid - 1;
  }
  return { line: low + 1, column: offset - lines[low].start + 1 };
}

function excerpt(text, offset, length) {
  const from = Math.max(0, offset - 20);
  const to = Math.min(text.length, offset + length + 20);
  return `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s*\n\s*/g, ' ')}${to < text.length ? '…' : ''}`;
}

function countOf(text, char) {
  return text.split(char).length - 1;
}

function countMatches(text, pattern) {
  return (text.match(pattern) ?? []).length;
}

/** "1)" or "a)" at the start of a paragraph is a list marker, not a bracket. */
function isListMarker(text, i) {
  return /^\s*[0-9a-z]{1,2}$/i.test(text.slice(0, i));
}

/** Multi-paragraph speech leaves a quote open at the end of each paragraph but the last. */
function isDialogueContinuation(text) {
  return /^\s*“/.test(text);
}
