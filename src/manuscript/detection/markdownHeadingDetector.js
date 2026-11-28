import { scanLines } from '../../shared/text.js';

const HEADING = /^(#{1,6})\s+(.+?)\s*#*$/;

/**
 * Detects chapters from Markdown ATX headings. Picks the heading level that
 * occurs most often (ties go to the shallower level), ignoring fenced code.
 *
 * @type {import('./detectorRegistry.js').ChapterDetector}
 */
export const markdownHeadingDetector = {
  name: 'markdown-headings',
  detect(text) {
    const byLevel = new Map();
    let inFence = false;
    for (const line of scanLines(text)) {
      if (/^\s*(```|~~~)/.test(line.text)) inFence = !inFence;
      if (inFence) continue;
      const match = line.text.match(HEADING);
      if (!match) continue;
      const level = match[1].length;
      if (!byLevel.has(level)) byLevel.set(level, []);
      byLevel.get(level).push({ title: match[2].trim(), start: line.start });
    }
    const levels = [...byLevel.entries()].filter(([, headings]) => headings.length >= 2);
    if (!levels.length) return null;
    levels.sort(([levelA, a], [levelB, b]) => b.length - a.length || levelA - levelB);
    return { confidence: 0.85, headings: levels[0][1] };
  },
};
