import { countWords } from '../../shared/text.js';

/**
 * @typedef {object} Heading
 * @property {string} title
 * @property {number} start absolute offset of the heading line
 */

/**
 * @typedef {object} Detection
 * @property {number} confidence 0..1
 * @property {Heading[]} headings chapter headings in document order
 */

/**
 * @typedef {object} ChapterDetector
 * @property {string} name
 * @property {(text: string) => Detection|null} detect returns null when it finds nothing
 */

/**
 * @typedef {object} DetectedChapter
 * @property {number} index
 * @property {string} title
 * @property {number} start inclusive offset
 * @property {number} end exclusive offset
 */

/**
 * Runs every registered detector and keeps the most confident result.
 * Falls back to a single "Full Text" chapter when nothing is convincing.
 */
export class DetectorRegistry {
  /**
   * @param {ChapterDetector[]} [detectors]
   * @param {{minConfidence?: number, minFrontMatterWords?: number}} [options]
   */
  constructor(detectors = [], { minConfidence = 0.5, minFrontMatterWords = 150 } = {}) {
    this.detectors = [...detectors];
    this.minConfidence = minConfidence;
    this.minFrontMatterWords = minFrontMatterWords;
  }

  /** @param {ChapterDetector} detector */
  register(detector) {
    this.detectors.push(detector);
  }

  /**
   * @param {string} text normalized manuscript text
   * @returns {{detectedBy: string, confidence: number, chapters: DetectedChapter[], candidates: {name: string, confidence: number, headings: number}[]}}
   */
  detect(text) {
    const candidates = this.detectors.map((detector) => ({ name: detector.name, result: detector.detect(text) }));
    const summary = candidates.map(({ name, result }) => ({
      name,
      confidence: result?.confidence ?? 0,
      headings: result?.headings.length ?? 0,
    }));
    const best = candidates
      .filter(({ result }) => result && result.headings.length >= 2 && result.confidence >= this.minConfidence)
      .reduce((top, item) => (!top || item.result.confidence > top.result.confidence ? item : top), null);

    if (!best) {
      return { detectedBy: 'fallback', confidence: 0, chapters: [{ index: 0, title: 'Full Text', start: 0, end: text.length }], candidates: summary };
    }
    return { detectedBy: best.name, confidence: best.result.confidence, chapters: this.#toChapters(text, best.result.headings), candidates: summary };
  }

  #toChapters(text, headings) {
    const sorted = [...headings].sort((a, b) => a.start - b.start).filter((h, i, all) => i === 0 || h.start !== all[i - 1].start);
    const chapters = [];
    const leading = text.slice(0, sorted[0].start);
    if (countWords(leading) >= this.minFrontMatterWords) {
      chapters.push({ title: 'Front Matter', start: 0, end: sorted[0].start });
    }
    sorted.forEach((heading, i) => {
      chapters.push({ title: heading.title, start: heading.start, end: sorted[i + 1]?.start ?? text.length });
    });
    return chapters.map((chapter, index) => ({ index, ...chapter }));
  }
}
