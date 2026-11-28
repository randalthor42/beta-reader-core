import { basename, extname } from 'node:path';
import { ValidationError } from '../shared/errors.js';
import { countWords, estimateTokens } from '../shared/text.js';
import { computeSplitBudget, splitRange } from './splitter.js';

/** Default upload limit in bytes. */
export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Ingests manuscripts, stores chapters and prepares model-specific splits.
 */
export class ManuscriptService {
  /**
   * @param {{store: import('../storage/memoryStore.js').MemoryStore, readers: import('./readers/readerRegistry.js').ReaderRegistry, detectors: import('./detection/detectorRegistry.js').DetectorRegistry, logger: import('../shared/runtime.js').Logger, clock: import('../shared/runtime.js').Clock, maxBytes?: number}} deps
   */
  constructor({ store, readers, detectors, logger, clock, maxBytes = DEFAULT_MAX_BYTES }) {
    this.store = store;
    this.readers = readers;
    this.detectors = detectors;
    this.logger = logger;
    this.clock = clock;
    this.maxBytes = maxBytes;
  }

  /**
   * Reads, normalizes and stores a manuscript with its detected chapters.
   *
   * @param {{fileName: string, content: Buffer|string, title?: string}} upload
   * @returns {{manuscript: object, chapters: object[]}}
   * @throws {ValidationError} for unsafe names, oversized, empty or unsupported files
   */
  ingest({ fileName, content, title }) {
    const safeName = sanitizeFileName(fileName);
    const size = typeof content === 'string' ? Buffer.byteLength(content) : content.length;
    if (size > this.maxBytes) throw new ValidationError(`File is too large (${size} bytes, limit ${this.maxBytes})`);

    const read = this.readers.read(safeName, content);
    if (!read.text.trim()) throw new ValidationError('Manuscript is empty');
    const detection = this.detectors.detect(read.text);

    const result = this.store.transaction((store) => {
      const manuscript = store.insert('manuscripts', {
        title: title?.trim() || read.title || basename(safeName, extname(safeName)),
        originalFileName: safeName,
        extension: extname(safeName).toLowerCase(),
        format: read.format,
        text: read.text,
        wordCount: countWords(read.text),
        estimatedTokens: estimateTokens(read.text),
        detectedBy: detection.detectedBy,
        detectionConfidence: detection.confidence,
        createdAt: this.clock.now(),
      });
      const chapters = detection.chapters.map((chapter) => {
        const body = read.text.slice(chapter.start, chapter.end);
        return store.insert('chapters', {
          manuscriptId: manuscript.id,
          index: chapter.index,
          title: chapter.title,
          startOffset: chapter.start,
          endOffset: chapter.end,
          wordCount: countWords(body),
          tokenCount: estimateTokens(body),
          createdAt: this.clock.now(),
        });
      });
      return { manuscript, chapters };
    });
    this.logger.info('manuscript.ingested', { manuscriptId: result.manuscript.id, chapters: result.chapters.length, detectedBy: detection.detectedBy });
    return result;
  }

  /**
   * @param {string} id
   * @returns {object} manuscript record
   */
  getManuscript(id) {
    return this.store.require('manuscripts', id);
  }

  /**
   * @param {string} manuscriptId
   * @returns {object[]} chapters ordered by index
   */
  getChapters(manuscriptId) {
    return this.store.find('chapters', { manuscriptId }).sort((a, b) => a.index - b.index);
  }

  /**
   * Returns the splits of a manuscript for a model, creating them on first use.
   *
   * @param {string} manuscriptId
   * @param {import('../ai/modelCatalog.js').Model} model
   * @param {{promptOverheadTokens: number, memoryBudgetTokens: number}} budgetOptions
   * @returns {object[]} splits ordered by globalIndex
   */
  prepareSplits(manuscriptId, model, budgetOptions) {
    const existing = this.store.find('splits', { manuscriptId, modelKey: model.key });
    if (existing.length) return existing.sort((a, b) => a.globalIndex - b.globalIndex);

    const manuscript = this.getManuscript(manuscriptId);
    const maxTokens = computeSplitBudget(model, budgetOptions);
    let globalIndex = 0;
    const splits = this.store.transaction((store) => this.getChapters(manuscriptId).flatMap((chapter) =>
      splitRange(manuscript.text, chapter.startOffset, chapter.endOffset, maxTokens).map((range, orderIndex) =>
        store.insert('splits', {
          manuscriptId,
          chapterId: chapter.id,
          chapterIndex: chapter.index,
          modelKey: model.key,
          orderIndex,
          globalIndex: globalIndex++,
          startOffset: range.start,
          endOffset: range.end,
          tokenCount: range.tokenCount,
          wordCount: countWords(manuscript.text.slice(range.start, range.end)),
        })),
    ));
    this.logger.info('manuscript.split', { manuscriptId, modelKey: model.key, splits: splits.length, maxTokens });
    return splits;
  }

  /**
   * @param {object} split
   * @returns {string} the split's text
   */
  splitText(split) {
    return this.getManuscript(split.manuscriptId).text.slice(split.startOffset, split.endOffset);
  }
}

/**
 * Reduces an uploaded file name to a safe base name.
 *
 * @param {string} fileName
 * @returns {string}
 * @throws {ValidationError} when nothing usable remains
 */
export function sanitizeFileName(fileName) {
  const base = String(fileName ?? '').split(/[\\/]/).pop().replace(/[^\w.\- ]+/g, '_').trim();
  if (!base || base.startsWith('.') || !extname(base)) throw new ValidationError(`Invalid file name: ${fileName}`);
  return base.slice(-120);
}
