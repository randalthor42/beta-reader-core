import { createHash } from 'node:crypto';

/** Store collections the module owns (name → id prefix). */
export const COLLECTIONS = Object.freeze({ memoryDeltas: 'mmd', memoryMaps: 'mmp' });

/**
 * Persistence for the memory map module. Deltas are the source of truth
 * (decision 5); the final map of a completed run is stored for quick reads;
 * prefix maps are folded on demand (D3).
 *
 * Each delta records what produced it (model, schema and prompt versions, a
 * hash of the passage) so deltas can later be reused across runs (D4).
 */
export class MemoryMapRepository {
  /** @param {object} store app store with the module's collections defined */
  constructor(store) {
    this.store = store;
  }

  /**
   * @param {{runId: string, split: object, chapter: number, part: number, parts: number, delta: object, warnings: string[], modelKey: string, schemaVersion: number, promptVersion: string, text: string, createdAt: number}} input
   * @returns {object} stored record
   */
  saveDelta({ runId, split, chapter, part, parts, delta, warnings, modelKey, schemaVersion, promptVersion, text, createdAt }) {
    return this.store.insert('memoryDeltas', {
      runId, splitId: split.id, globalIndex: split.globalIndex, chapter, part, parts, delta, warnings,
      modelKey, schemaVersion, promptVersion, contentHash: createHash('sha256').update(text).digest('hex').slice(0, 16), createdAt,
    });
  }

  /**
   * @param {string} runId
   * @param {string} splitId
   * @returns {object|null}
   */
  getDelta(runId, splitId) {
    return this.store.findOne('memoryDeltas', { runId, splitId });
  }

  /**
   * @param {string} runId
   * @returns {object[]} in split order
   */
  deltasFor(runId) {
    return this.store.find('memoryDeltas', { runId }).sort((a, b) => a.globalIndex - b.globalIndex);
  }

  /**
   * @param {string} runId
   * @param {object} map
   * @param {number} createdAt
   * @returns {object} stored record
   */
  saveMap(runId, map, createdAt) {
    const existing = this.store.findOne('memoryMaps', { runId });
    if (existing) return this.store.update('memoryMaps', existing.id, { map, span: map.span, createdAt });
    return this.store.insert('memoryMaps', { runId, map, span: map.span, createdAt });
  }

  /**
   * @param {string} runId
   * @returns {object|null} the final map of a completed run
   */
  getMap(runId) {
    return this.store.findOne('memoryMaps', { runId })?.map ?? null;
  }
}
