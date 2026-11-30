import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { ValidationError } from './errors.js';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_MIN_SIZE = 22;
const MAX_COMMENT = 0xffff;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
const FLAG_ENCRYPTED = 0x1;
const FLAG_UTF8 = 0x800;

/** Default limit on the total uncompressed size of all entries read from one archive. */
export const DEFAULT_MAX_UNCOMPRESSED = 50 * 1024 * 1024;

/**
 * @typedef {object} ZipEntry
 * @property {string} name path inside the archive, always with forward slashes
 * @property {number} method 0 = stored, 8 = deflate
 * @property {number} compressedSize
 * @property {number} size uncompressed size
 * @property {number} crc
 * @property {number} localHeaderOffset
 */

/**
 * Minimal, dependency-free ZIP reader for the formats manuscripts arrive in
 * (DOCX and EPUB are both ZIP containers). Supports stored and deflated
 * entries, rejects encrypted, ZIP64 and multi-disk archives, verifies CRCs
 * and refuses archives that expand beyond a size limit (zip bombs).
 */
export class ZipArchive {
  /**
   * @param {Buffer} buffer the whole archive
   * @param {{maxUncompressedBytes?: number}} [options]
   * @throws {ValidationError} when the buffer is not a supported ZIP archive
   */
  constructor(buffer, { maxUncompressedBytes = DEFAULT_MAX_UNCOMPRESSED } = {}) {
    if (!Buffer.isBuffer(buffer)) throw new ValidationError('ZIP content must be binary');
    this.buffer = buffer;
    this.maxUncompressedBytes = maxUncompressedBytes;
    /** @type {Map<string, ZipEntry>} */
    this.entries = new Map();
    this.#readCentralDirectory();
  }

  /** @returns {string[]} entry names in archive order */
  names() {
    return [...this.entries.keys()];
  }

  /**
   * @param {string} name
   * @returns {boolean}
   */
  has(name) {
    return this.entries.has(normalizeName(name));
  }

  /**
   * Returns the uncompressed bytes of an entry.
   *
   * @param {string} name
   * @returns {Buffer}
   * @throws {ValidationError} when the entry is missing or corrupt
   */
  read(name) {
    const entry = this.entries.get(normalizeName(name));
    if (!entry) throw new ValidationError(`Archive has no entry named ${name}`);
    const local = entry.localHeaderOffset;
    this.#require(local + 30, 'local header');
    if (this.buffer.readUInt32LE(local) !== LOCAL_SIGNATURE) throw new ValidationError(`Corrupt local header for ${name}`);
    const nameLength = this.buffer.readUInt16LE(local + 26);
    const extraLength = this.buffer.readUInt16LE(local + 28);
    const start = local + 30 + nameLength + extraLength;
    this.#require(start + entry.compressedSize, `data of ${name}`);
    const raw = this.buffer.subarray(start, start + entry.compressedSize);

    let data;
    if (entry.method === METHOD_STORED) {
      data = Buffer.from(raw);
    } else {
      try {
        data = inflateRawSync(raw, { maxOutputLength: Math.max(entry.size, 1) });
      } catch {
        throw new ValidationError(`Could not decompress ${name}`);
      }
    }
    if (data.length !== entry.size) throw new ValidationError(`Size mismatch in ${name}`);
    if (crc32(data) !== entry.crc) throw new ValidationError(`Checksum mismatch in ${name}`);
    return data;
  }

  /**
   * Reads an entry as UTF-8 text.
   *
   * @param {string} name
   * @returns {string}
   */
  readText(name) {
    return this.read(name).toString('utf8').replace(/^﻿/, '');
  }

  #readCentralDirectory() {
    const eocd = this.#findEndOfCentralDirectory();
    const disk = this.buffer.readUInt16LE(eocd + 4);
    const cdDisk = this.buffer.readUInt16LE(eocd + 6);
    const count = this.buffer.readUInt16LE(eocd + 10);
    const cdSize = this.buffer.readUInt32LE(eocd + 12);
    const cdOffset = this.buffer.readUInt32LE(eocd + 16);
    if (disk !== 0 || cdDisk !== 0) throw new ValidationError('Multi-disk ZIP archives are not supported');
    if (count === 0xffff || cdOffset === 0xffffffff) throw new ValidationError('ZIP64 archives are not supported');
    this.#require(cdOffset + cdSize, 'central directory');

    let offset = cdOffset;
    let total = 0;
    for (let i = 0; i < count; i += 1) {
      this.#require(offset + 46, 'central directory entry');
      if (this.buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) throw new ValidationError('Corrupt ZIP central directory');
      const flags = this.buffer.readUInt16LE(offset + 8);
      const method = this.buffer.readUInt16LE(offset + 10);
      const crc = this.buffer.readUInt32LE(offset + 16);
      const compressedSize = this.buffer.readUInt32LE(offset + 20);
      const size = this.buffer.readUInt32LE(offset + 24);
      const nameLength = this.buffer.readUInt16LE(offset + 28);
      const extraLength = this.buffer.readUInt16LE(offset + 30);
      const commentLength = this.buffer.readUInt16LE(offset + 32);
      const localHeaderOffset = this.buffer.readUInt32LE(offset + 42);
      this.#require(offset + 46 + nameLength, 'entry name');
      const rawName = this.buffer.subarray(offset + 46, offset + 46 + nameLength);
      const name = normalizeName(rawName.toString(flags & FLAG_UTF8 ? 'utf8' : 'latin1'));
      offset += 46 + nameLength + extraLength + commentLength;

      if (name.endsWith('/')) continue;
      if (flags & FLAG_ENCRYPTED) throw new ValidationError(`Encrypted entry not supported: ${name}`);
      if (method !== METHOD_STORED && method !== METHOD_DEFLATE) {
        throw new ValidationError(`Unsupported compression method ${method} for ${name}`);
      }
      if (isUnsafePath(name)) throw new ValidationError(`Unsafe path in archive: ${name}`);
      total += size;
      if (total > this.maxUncompressedBytes) {
        throw new ValidationError(`Archive expands beyond ${this.maxUncompressedBytes} bytes`);
      }
      this.entries.set(name, { name, method, compressedSize, size, crc, localHeaderOffset });
    }
  }

  #findEndOfCentralDirectory() {
    if (this.buffer.length < EOCD_MIN_SIZE) throw new ValidationError('File is too small to be a ZIP archive');
    const lowest = Math.max(0, this.buffer.length - EOCD_MIN_SIZE - MAX_COMMENT);
    for (let offset = this.buffer.length - EOCD_MIN_SIZE; offset >= lowest; offset -= 1) {
      if (this.buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
    }
    throw new ValidationError('File is not a ZIP archive');
  }

  #require(end, what) {
    if (end > this.buffer.length) throw new ValidationError(`Truncated ZIP archive (${what})`);
  }
}

/**
 * Builds a ZIP archive in memory. Used to create sample DOCX/EPUB files and
 * test fixtures without any third-party tooling.
 *
 * @param {{name: string, data: Buffer|string, store?: boolean}[]} files entries in order
 * @returns {Buffer}
 */
export function createZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(normalizeName(file.name), 'utf8');
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8');
    const method = file.store ? METHOD_STORED : METHOD_DEFLATE;
    const body = method === METHOD_STORED ? data : deflateRawSync(data);
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_SIGNATURE, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(FLAG_UTF8, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL_SIGNATURE, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(FLAG_UTF8, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(EOCD_MIN_SIZE);
  end.writeUInt32LE(EOCD_SIGNATURE, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/**
 * Resolves a path relative to another entry, e.g. an EPUB chapter href
 * relative to the package document.
 *
 * @param {string} base entry the reference was found in
 * @param {string} href relative reference
 * @returns {string} normalized entry name
 */
export function resolveEntryPath(base, href) {
  const clean = decodeURIComponent(href.split('#')[0]);
  const parts = clean.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const part of clean.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

/**
 * Detects the ZIP local-file signature at the start of a buffer.
 *
 * @param {Buffer|string} content
 * @returns {boolean}
 */
export function looksLikeZip(content) {
  return Buffer.isBuffer(content) && content.length >= 4 && content.readUInt32LE(0) === LOCAL_SIGNATURE;
}

function normalizeName(name) {
  return name.replace(/\\/g, '/').replace(/^\.\//, '');
}

function isUnsafePath(name) {
  return name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..');
}
