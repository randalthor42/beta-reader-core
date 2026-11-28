import { extname } from 'node:path';
import { ValidationError } from '../shared/errors.js';
import { JsonFileStore } from './jsonFileStore.js';
import { MemoryStore } from './memoryStore.js';

/**
 * Store factories keyed by file extension. Register a new backend here.
 *
 * @type {Record<string, (path: string) => MemoryStore>}
 */
const FACTORIES = {
  '.json': (path) => new JsonFileStore(path),
};

/**
 * Creates a store from a location string.
 *
 * @param {string} [location] ":memory:" (default) or a file path whose extension selects the backend
 * @returns {MemoryStore}
 * @throws {ValidationError} for unsupported extensions
 */
export function createStore(location = ':memory:') {
  if (location === ':memory:') return new MemoryStore();
  const factory = FACTORIES[extname(location).toLowerCase()];
  if (!factory) {
    throw new ValidationError(`Unsupported store type for "${location}". Supported: ${Object.keys(FACTORIES).join(', ')}`);
  }
  return factory(location);
}
