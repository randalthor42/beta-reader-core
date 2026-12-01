import { ConflictError } from '../shared/errors.js';

const CACHE_SIZE = 32;

/**
 * Reads memory maps of runs: the service behind the module's HTTP routes,
 * usable directly in-process (tests, `npm run simulate`).
 *
 * Prefix maps are folded from the stored deltas on demand and cached (D3);
 * the final map of a completed run is read as stored.
 */
export class MemoryMapService {
  /**
   * @param {{store: object, mm: object, repository: import('./storage/repository.js').MemoryMapRepository, strategy: object, catalog: object, prompts: object}} deps
   */
  constructor({ store, mm, repository, strategy, catalog, prompts, logger = null }) {
    Object.assign(this, { store, mm, repository, strategy, catalog, prompts, logger });
    this.cache = new Map();
  }

  /**
   * @param {string} runId
   * @returns {object} the run, when its strategy builds a map
   * @throws {import('../shared/errors.js').NotFoundError} unknown run
   * @throws {ConflictError} the run's strategy has no map
   */
  requireMapRun(runId) {
    const run = this.store.require('runs', runId);
    if (run.strategy !== this.strategy.name) throw new ConflictError(`Run ${runId} uses ${run.strategy}; it has no memory map`, { runId });
    return run;
  }

  /**
   * The final map, the map so far while the run is going, or the map of chapters 1..through.
   *
   * @param {string} runId
   * @param {{through?: number}} [options]
   * @returns {{runId: string, status: string, through: number|null, deltas: number, span: number[]|null, map: object}}
   */
  map(runId, { through } = {}) {
    const run = this.requireMapRun(runId);
    const { map, deltas } = this.#mapFor(run, through);
    return { runId: run.id, status: run.status, through: through ?? map.span?.[1] ?? null, deltas, span: map.span, map };
  }

  /**
   * The view a prompt would get, by default with the run's own memory budget.
   *
   * @param {string} runId
   * @param {{through?: number, budgetTokens?: number}} [options]
   * @returns {{runId: string, through: number|null, budgetTokens: number, tokens: number, tiers: object, view: object}}
   */
  view(runId, { through, budgetTokens } = {}) {
    const run = this.requireMapRun(runId);
    const budget = budgetTokens ?? this.strategy.memoryBudget(this.catalog.getModel(run.modelKey), this.prompts);
    const { map } = this.#mapFor(run, through);
    const { view, tokens, tiers } = this.mm.view(map, { budgetTokens: budget });
    return { runId: run.id, through: through ?? map.span?.[1] ?? null, budgetTokens: budget, tokens, tiers, view };
  }

  /**
   * @param {string} runId
   * @returns {{runId: string, status: string, deltas: object[]}} every delta with its chapter, part and parse warnings
   */
  deltas(runId) {
    const run = this.requireMapRun(runId);
    const deltas = this.repository.deltasFor(run.id).map(({ splitId, globalIndex, chapter, part, parts, warnings, delta, modelKey, promptVersion }) => ({
      splitId, globalIndex, chapter, part, parts, warnings, modelKey, promptVersion, delta,
    }));
    return { runId: run.id, status: run.status, deltas };
  }

  #mapFor(run, through) {
    const deltas = this.repository.deltasFor(run.id);
    const upTo = through ?? deltas.at(-1)?.chapter ?? 0;
    const included = deltas.filter((d) => d.chapter <= upTo);
    if (through === undefined && run.status === 'completed') {
      const stored = this.repository.getMap(run.id);
      if (stored) return { map: stored, deltas: included.length };
    }
    const key = `${run.id}:${upTo}:${included.length}`;
    if (!this.cache.has(key)) {
      const started = Date.now();
      this.cache.set(key, this.mm.fold(included.map((d) => d.delta)));
      this.logger?.debug('memory.map_folded', { runId: run.id, through: upTo, deltas: included.length, ms: Date.now() - started });
      if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value);
    }
    return { map: this.cache.get(key), deltas: included.length };
  }
}
