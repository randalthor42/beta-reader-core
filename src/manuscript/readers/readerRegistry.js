import { extname } from 'node:path';
import { ValidationError } from '../../shared/errors.js';

/**
 * @typedef {object} ReadResult
 * @property {string} text normalized manuscript text
 * @property {string|null} title title found inside the file, if any
 */

/**
 * @typedef {object} ManuscriptReader
 * @property {string} format short format name, e.g. "txt"
 * @property {string[]} extensions lower-case extensions including the dot
 * @property {(content: Buffer|string) => ReadResult} read
 */

/**
 * Chooses a reader by file extension. Add new formats by registering a reader.
 */
export class ReaderRegistry {
  /** @param {ManuscriptReader[]} [readers] */
  constructor(readers = []) {
    /** @type {Map<string, ManuscriptReader>} */
    this.byExtension = new Map();
    readers.forEach((reader) => this.register(reader));
  }

  /** @param {ManuscriptReader} reader */
  register(reader) {
    reader.extensions.forEach((ext) => this.byExtension.set(ext.toLowerCase(), reader));
  }

  /** @returns {string[]} supported extensions */
  supportedExtensions() {
    return [...this.byExtension.keys()];
  }

  /**
   * @param {string} fileName
   * @returns {ManuscriptReader}
   * @throws {ValidationError} for unsupported extensions
   */
  resolve(fileName) {
    const reader = this.byExtension.get(extname(fileName).toLowerCase());
    if (!reader) {
      throw new ValidationError(`Unsupported file type: ${fileName}. Supported: ${this.supportedExtensions().join(', ')}`);
    }
    return reader;
  }

  /**
   * @param {string} fileName
   * @param {Buffer|string} content
   * @returns {ReadResult & {format: string}}
   */
  read(fileName, content) {
    const reader = this.resolve(fileName);
    return { ...reader.read(content), format: reader.format };
  }
}

/**
 * Decodes bytes as strict UTF-8 and rejects binary content.
 *
 * @param {Buffer|string} content
 * @returns {string}
 * @throws {ValidationError}
 */
export function decodeUtf8(content) {
  if (typeof content === 'string') return content;
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    throw new ValidationError('File is not valid UTF-8 text');
  }
  if (text.includes('\u0000')) throw new ValidationError('File looks binary, expected text');
  return text;
}
