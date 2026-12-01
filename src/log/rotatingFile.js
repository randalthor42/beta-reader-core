import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A log file that rotates by size, keeping at most `maxFiles` files:
 *
 *   runtime/logs/memory-map/memory-map-1.log   oldest
 *   runtime/logs/memory-map/memory-map-2.log
 *   runtime/logs/memory-map/memory-map-3.log   newest: lines are appended here
 *
 * When the newest file would grow past `maxBytes`, the next number is
 * started. When all `maxFiles` files are full, the oldest (-1) is deleted,
 * the others move down one number (2→1, 3→2, ...) and a fresh -N is started.
 * So -1 is always the oldest and -N the newest.
 *
 * An entry larger than `maxBytes` still goes into a file of its own (that
 * file is then over the limit). Writes are synchronous: entries are on disk
 * when the call returns, in order, even if the process stops right after.
 * One process should own a log directory.
 */
export class RotatingFile {
  /**
   * @param {{directory: string, name: string, maxBytes: number, maxFiles: number}} options
   *   `directory` is the channel's own directory (e.g. runtime/logs/memory-map)
   */
  constructor({ directory, name, maxBytes, maxFiles }) {
    this.directory = directory;
    this.name = name;
    this.maxBytes = maxBytes;
    this.maxFiles = maxFiles;
    this.pattern = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)\\.log$`);
    this.active = 1;
    this.size = 0;
    this.#load();
  }

  /**
   * @param {number} index 1 (oldest) to maxFiles (newest)
   * @returns {string}
   */
  path(index) {
    return join(this.directory, `${this.name}-${index}.log`);
  }

  /**
   * Appends one line, rotating first when it would not fit.
   *
   * @param {string} line without the trailing newline
   */
  write(line) {
    const data = `${line}\n`;
    const bytes = Buffer.byteLength(data);
    if (this.size > 0 && this.size + bytes > this.maxBytes) this.#rotate();
    try {
      appendFileSync(this.path(this.active), data);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      mkdirSync(this.directory, { recursive: true }); // first write, or the directory was deleted meanwhile
      appendFileSync(this.path(this.active), data);
    }
    this.size += bytes;
  }

  /** @returns {{index: number, path: string, size: number}[]} existing files, oldest first */
  files() {
    return this.#indices().map((index) => ({ index, path: this.path(index), size: statSync(this.path(index)).size }));
  }

  #rotate() {
    if (this.active < this.maxFiles) {
      this.active += 1;
    } else {
      if (existsSync(this.path(1))) unlinkSync(this.path(1));
      for (let i = 2; i <= this.maxFiles; i += 1) if (existsSync(this.path(i))) renameSync(this.path(i), this.path(i - 1));
      this.active = this.maxFiles;
    }
    this.size = existsSync(this.path(this.active)) ? statSync(this.path(this.active)).size : 0;
  }

  /** Resumes after a restart: keeps the newest maxFiles files, numbered 1..k without gaps. */
  #load() {
    if (!existsSync(this.directory)) return;
    let indices = this.#indices();
    while (indices.length > this.maxFiles) unlinkSync(this.path(indices.shift()));
    indices.forEach((index, i) => { if (index !== i + 1) renameSync(this.path(index), this.path(i + 1)); });
    indices = this.#indices();
    this.active = indices.at(-1) ?? 1;
    this.size = existsSync(this.path(this.active)) ? statSync(this.path(this.active)).size : 0;
  }

  #indices() {
    if (!existsSync(this.directory)) return [];
    return readdirSync(this.directory)
      .map((file) => file.match(this.pattern)?.[1])
      .filter(Boolean)
      .map(Number)
      .sort((a, b) => a - b);
  }
}
