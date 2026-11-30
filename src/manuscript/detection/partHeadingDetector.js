import { scanLines } from '../../shared/text.js';
import { parseNumber } from './numberedHeadingDetector.js';

const PART_LINE = /^(part|book|act|volume|vol\.)\s+([a-z]+|\d+)\b\s*[:.\-–—]?\s*(.*)$/i;
const CHAPTER_LINE = /^(?:chapter|ch\.)\s+\S+/i;

/**
 * Detects large divisions ("Part One", "Book II: The Fall", "Act 3") and,
 * when chapters are numbered inside each part, uses those chapters as the
 * boundaries while prefixing their titles with the part ("Part One / Chapter 1").
 * This keeps chapter titles unique in books whose numbering restarts in every part.
 *
 * Confidence is above the numbered detector only when numbering restarts,
 * which is exactly the case that detector handles badly (it keeps only the
 * last run of numbers).
 *
 * @type {import('./detectorRegistry.js').ChapterDetector}
 */
export const partHeadingDetector = {
  name: 'part-headings',
  detect(text) {
    const lines = scanLines(text);
    const parts = [];
    const chapters = [];
    lines.forEach((line, i) => {
      const value = line.text.trim();
      if (!value || value.length > 80 || !isStandalone(lines, i)) return;
      const part = value.match(PART_LINE);
      if (part && parseNumber(part[2]) !== null) {
        parts.push({ title: value, start: line.start, number: parseNumber(part[2]) });
      } else if (CHAPTER_LINE.test(value)) {
        chapters.push({ title: value, start: line.start });
      }
    });
    if (parts.length < 2) return null;
    // A contents list repeats the part titles: keep only the last run that starts at part 1.
    const firstNumber = parts[0].number;
    const restart = parts.map((p) => p.number).lastIndexOf(firstNumber);
    const body = parts.slice(restart);
    if (body.length < 2) return null;

    const nested = chapters.filter((c) => c.start > body[0].start);
    if (nested.length >= body.length) {
      const headings = nested.map((chapter) => {
        const owner = [...body].reverse().find((p) => p.start < chapter.start);
        return { title: `${owner.title} / ${chapter.title}`, start: chapter.start };
      });
      return { confidence: restartsNumbering(nested) ? 0.93 : 0.6, headings: withPartStarts(headings, body) };
    }
    return { confidence: 0.7, headings: body.map(({ title, start }) => ({ title, start })) };
  },
};

/**
 * Moves the start of the first chapter in each part back to the part heading,
 * so part headings and their epigraphs are not glued to the previous chapter.
 *
 * @param {{title: string, start: number}[]} headings chapter headings
 * @param {{title: string, start: number}[]} parts
 * @returns {{title: string, start: number}[]}
 */
function withPartStarts(headings, parts) {
  return headings.map((heading, i) => {
    const previous = headings[i - 1];
    const part = parts.find((p) => p.start < heading.start && (!previous || p.start > previous.start));
    return part ? { ...heading, start: part.start } : heading;
  });
}

function restartsNumbering(chapters) {
  const numbers = chapters.map((c) => parseNumber(c.title.split(/\s+/)[1]?.replace(/[:.]$/, '') ?? ''));
  return numbers.some((n, i) => i > 0 && n !== null && numbers[i - 1] !== null && n <= numbers[i - 1]);
}

function isStandalone(lines, i) {
  const before = lines[i - 1]?.text.trim() ?? '';
  const after = lines[i + 1]?.text.trim() ?? '';
  return before === '' && (after === '' || i === lines.length - 1);
}
