import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { MemoryStore } from './memoryStore.js';

/**
 * Store that keeps everything in memory and writes a JSON snapshot to disk
 * after every committed change. Good for the CLI and local development.
 */
export class JsonFileStore extends MemoryStore {
  /**
   * @param {string} filePath path of the JSON file; created when missing
   */
  constructor(filePath) {
    super();
    this.filePath = filePath;
    if (existsSync(filePath)) {
      this.importState(JSON.parse(readFileSync(filePath, 'utf8')));
    }
  }

  /** Writes the snapshot atomically (temp file + rename). */
  persist() {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const temp = `${this.filePath}.tmp`;
    writeFileSync(temp, JSON.stringify(this.exportState()));
    renameSync(temp, this.filePath);
  }
}
