import { extractContent } from '../ai/prompts/promptBuilder.js';
import { loadMemoryMapConfig } from './config.js';
import { createMemoryMap } from './core/index.js';
import { memoryRoutes } from './http/routes.js';
import { createMockExtractor } from './mock/extractor.js';
import { TEMPLATES } from './prompts/templates.js';
import { storyMemorySection } from './report/section.js';
import { MemoryMapService } from './service.js';
import { COLLECTIONS, MemoryMapRepository } from './storage/repository.js';
import { createMemoryBudgetPolicy } from './strategy/budget.js';
import { createTwoPassMemory } from './strategy/twoPassMemory.js';

export { loadMemoryMapConfig, validateMemoryMapConfig, DEFAULT_MEMORY_MAP_CONFIG_PATH } from './config.js';
export { createMemoryMap } from './core/index.js';
export { createMemoryBudgetPolicy } from './strategy/budget.js';
export { MemoryMapService } from './service.js';

/** Name of the strategy this module adds. */
export const STRATEGY_NAME = 'two-pass-memory';

/**
 * The memory map as an app module (memory-map-module.md §3.2): two store
 * collections, two prompt templates, the two-pass-memory strategy, the
 * /runs/:id/memory routes, the "Story memory" report section and an offline
 * extractor for the mock provider.
 *
 * Create one instance per app: it keeps the app's repository. Once the app is
 * built, `module.service` reads maps in-process (the same data as the routes).
 *
 * @param {{config?: string|object, budgetPolicy?: import('./strategy/budget.js').MemoryBudgetPolicy}} [options]
 *   `config` overrides config/memory-map.config.json; `budgetPolicy` replaces the test memory budget (D10)
 * @returns {import('../app.js').AppModule & {mm: object, service: MemoryMapService|null}}
 */
export function createMemoryMapModule({ config, budgetPolicy } = {}) {
  const mm = createMemoryMap(loadMemoryMapConfig(config));
  const policy = budgetPolicy ?? createMemoryBudgetPolicy(mm.config.budget);
  let repository = null;

  const module = {
    name: 'memory-map',
    mm,
    /** @type {MemoryMapService|null} set when the app is built */
    service: null,
    /** @type {object|null} logger of the "memory-map" channel, set when the app is built */
    logger: null,
    collections: COLLECTIONS,
    templates: TEMPLATES,
    strategies: ({ store, clock, catalog, prompts, log, logger }) => {
      module.logger = log?.channel('memory-map') ?? logger;
      repository = new MemoryMapRepository(store);
      const strategy = createTwoPassMemory({ mm, repository, budgetPolicy: policy, clock, name: STRATEGY_NAME, logger: module.logger });
      module.service = new MemoryMapService({ store, mm, repository, strategy, catalog, prompts, logger: module.logger });
      return [strategy];
    },
    routes: () => memoryRoutes({ service: () => module.service }),
    reportSections: [storyMemorySection({ mm, repository: () => repository, strategyName: STRATEGY_NAME })],
    register(app) {
      const extractor = createMockExtractor(extractContent);
      const taught = [];
      for (const provider of app.providers.all()) {
        for (const client of [provider, provider.fallback]) {
          if (!client?.registerTask) continue;
          client.registerTask('extract', extractor);
          taught.push(client.key);
        }
      }
      module.logger?.info('memory.module_ready', {
        strategy: STRATEGY_NAME, schemaVersion: mm.schema.version, kinds: mm.schema.kinds.map((k) => k.name),
        memoryTokens: mm.config.budget.memoryTokens, concurrency: mm.config.strategy.concurrency, offlineExtractor: taught,
      });
    },
  };
  return module;
}
