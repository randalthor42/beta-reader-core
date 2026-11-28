import { normalizeText } from '../../shared/text.js';
import { decodeUtf8 } from './readerRegistry.js';

/**
 * Plain-text reader. Use this as the template for new formats:
 * decode the file, produce normalized text, optionally extract a title.
 *
 * @type {import('./readerRegistry.js').ManuscriptReader}
 */
export const txtReader = {
  format: 'txt',
  extensions: ['.txt'],
  read(content) {
    return { text: normalizeText(decodeUtf8(content)), title: null };
  },
};
