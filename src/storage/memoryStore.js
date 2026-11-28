import { ConflictError, NotFoundError, ValidationError } from '../shared/errors.js';

/** Collection name to id prefix. Every store implementation supports exactly these collections. */
export const COLLECTIONS = Object.freeze({
  manuscripts: 'man',
  chapters: 'chp',
  splits: 'spl',
  runs: 'run',
  jobs: 'job',
  aiCalls: 'call',
  splitResults: 'res',
  budgets: 'bud',
  reservations: 'rsv',
});

/**
 * In-memory implementation of the store contract.
 *
 * Contract (shared by every store): synchronous methods, records are plain
 * JSON-serialisable objects, returned records are copies, `find` returns rows
 * in insertion order, and `transaction` rolls back all writes when it throws.
 */
export class MemoryStore {
  constructor() {
    /** @type {Record<string, Map<string, object>>} */
    this.data = Object.fromEntries(Object.keys(COLLECTIONS).map((name) => [name, new Map()]));
    /** @type {Record<string, number>} */
    this.counters = {};
    this.txDepth = 0;
  }

  /**
   * Inserts a record. An id is generated when the record has none.
   *
   * @param {string} collection
   * @param {object} record
   * @returns {object} a copy of the stored record
   * @throws {ConflictError} when the id already exists
   */
  insert(collection, record) {
    const rows = this.#collection(collection);
    const id = record.id ?? this.#nextId(collection);
    if (rows.has(id)) throw new ConflictError(`Duplicate id in ${collection}: ${id}`, { collection, id });
    const row = { ...structuredClone(record), id };
    rows.set(id, row);
    this.#changed();
    return structuredClone(row);
  }

  /**
   * @param {string} collection
   * @param {string} id
   * @returns {object|null} a copy of the record, or null
   */
  get(collection, id) {
    const row = this.#collection(collection).get(id);
    return row ? structuredClone(row) : null;
  }

  /**
   * @param {string} collection
   * @param {string} id
   * @returns {object} a copy of the record
   * @throws {NotFoundError} when missing
   */
  require(collection, id) {
    const row = this.get(collection, id);
    if (!row) throw new NotFoundError(collection, id);
    return row;
  }

  /**
   * Shallow-merges a patch into a record. The id cannot change.
   *
   * @param {string} collection
   * @param {string} id
   * @param {object} patch
   * @returns {object} a copy of the updated record
   * @throws {NotFoundError} when missing
   */
  update(collection, id, patch) {
    const rows = this.#collection(collection);
    const current = rows.get(id);
    if (!current) throw new NotFoundError(collection, id);
    const next = { ...current, ...structuredClone(patch), id };
    rows.set(id, next);
    this.#changed();
    return structuredClone(next);
  }

  /**
   * Finds records whose fields strictly equal every field in `where`.
   *
   * @param {string} collection
   * @param {object} [where={}]
   * @returns {object[]} copies, in insertion order
   */
  find(collection, where = {}) {
    const entries = Object.entries(where);
    const result = [];
    for (const row of this.#collection(collection).values()) {
      if (entries.every(([key, value]) => row[key] === value)) result.push(structuredClone(row));
    }
    return result;
  }

  /**
   * @param {string} collection
   * @param {object} [where={}]
   * @returns {object|null} first match or null
   */
  findOne(collection, where = {}) {
    return this.find(collection, where)[0] ?? null;
  }

  /**
   * @param {string} collection
   * @param {string} id
   * @returns {boolean} true when a record was removed
   */
  remove(collection, id) {
    const removed = this.#collection(collection).delete(id);
    if (removed) this.#changed();
    return removed;
  }

  /**
   * Runs `fn` atomically. Nested calls join the outer transaction.
   *
   * @template T
   * @param {(store: this) => T} fn synchronous work
   * @returns {T}
   */
  transaction(fn) {
    if (this.txDepth > 0) return fn(this);
    const snapshot = this.#snapshot();
    this.txDepth = 1;
    try {
      const result = fn(this);
      this.txDepth = 0;
      this.#changed();
      return result;
    } catch (error) {
      this.txDepth = 0;
      this.#restore(snapshot);
      throw error;
    }
  }

  /** Hook for persistent subclasses. Called after every committed write. */
  persist() {}

  /** @returns {{counters: object, data: Record<string, object[]>}} serialisable state */
  exportState() {
    return {
      counters: { ...this.counters },
      data: Object.fromEntries(Object.entries(this.data).map(([name, rows]) => [name, [...rows.values()]])),
    };
  }

  /** @param {{counters?: object, data?: Record<string, object[]>}} state */
  importState(state) {
    this.counters = { ...(state.counters ?? {}) };
    for (const name of Object.keys(COLLECTIONS)) {
      this.data[name] = new Map((state.data?.[name] ?? []).map((row) => [row.id, row]));
    }
  }

  #collection(name) {
    const rows = this.data[name];
    if (!rows) throw new ValidationError(`Unknown collection: ${name}`);
    return rows;
  }

  #nextId(collection) {
    const next = (this.counters[collection] ?? 0) + 1;
    this.counters[collection] = next;
    return `${COLLECTIONS[collection]}_${String(next).padStart(4, '0')}`;
  }

  #changed() {
    if (this.txDepth === 0) this.persist();
  }

  #snapshot() {
    return structuredClone(this.exportState());
  }

  #restore(snapshot) {
    this.importState(snapshot);
  }
}
