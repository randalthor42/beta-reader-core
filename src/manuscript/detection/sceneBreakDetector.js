import { countWords, scanLines } from '../../shared/text.js';

/** Lines that writers commonly use to separate scenes. */
const SCENE_BREAK = /^\s*(?:\*\s*\*\s*\*[\s*]*|#|#\s*#\s*#|~{1,3}|-{3,}|_{3,}|§|o{3}|⁂|•\s*•\s*•|\*)\s*$/;
const MIN_SCENE_WORDS = 40;

/**
 * Fallback detector for manuscripts without chapter headings: treats scene
 * breaks ("* * *", "#", "~~~", "§") as boundaries and names the parts
 * "Scene 1", "Scene 2"... Its confidence is deliberately low so any real
 * heading detector wins, but it still beats the single "Full Text" chapter.
 *
 * Breaks that would leave a scene shorter than {@link MIN_SCENE_WORDS} words
 * are ignored, so decorative ornaments do not produce tiny chapters.
 *
 * @type {import('./detectorRegistry.js').ChapterDetector}
 */
export const sceneBreakDetector = {
  name: 'scene-breaks',
  detect(text) {
    const breaks = findSceneBreaks(text);
    if (!breaks.length) return null;

    const starts = [0];
    for (const offset of breaks) {
      const previous = starts[starts.length - 1];
      if (countWords(text.slice(previous, offset)) >= MIN_SCENE_WORDS) starts.push(offset);
    }
    const last = starts[starts.length - 1];
    if (starts.length > 1 && countWords(text.slice(last)) < MIN_SCENE_WORDS) starts.pop();
    if (starts.length < 2) return null;

    const confidence = Math.min(0.6, 0.5 + 0.01 * starts.length);
    return { confidence, headings: starts.map((start, i) => ({ title: `Scene ${i + 1}`, start })) };
  },
};

/**
 * Returns the offsets of scene-break lines that stand alone between blank
 * lines (or at the edges of the text).
 *
 * @param {string} text
 * @returns {number[]}
 */
export function findSceneBreaks(text) {
  const lines = scanLines(text);
  const offsets = [];
  lines.forEach((line, i) => {
    if (!SCENE_BREAK.test(line.text) || !line.text.trim()) return;
    const before = lines[i - 1]?.text.trim() ?? '';
    const after = lines[i + 1]?.text.trim() ?? '';
    if (before === '' && after === '') offsets.push(line.start);
  });
  return offsets;
}
