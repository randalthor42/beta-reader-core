import { fileURLToPath } from 'node:url';
import { ModelCatalog, loadCatalogFile } from './ai/modelCatalog.js';
import { PromptBuilder } from './ai/prompts/promptBuilder.js';
import { MockProvider } from './ai/providers/mockProvider.js';
import { ProviderRegistry } from './ai/providers/providerRegistry.js';
import { ReplayProvider } from './ai/providers/replayProvider.js';
import { BudgetGuard } from './budget/budgetGuard.js';
import { UsageLedger } from './budget/usageLedger.js';
import { JobRunner } from './jobs/jobRunner.js';
import { DetectorRegistry } from './manuscript/detection/detectorRegistry.js';
import { markdownHeadingDetector } from './manuscript/detection/markdownHeadingDetector.js';
import { numberedHeadingDetector } from './manuscript/detection/numberedHeadingDetector.js';
import { partHeadingDetector } from './manuscript/detection/partHeadingDetector.js';
import { sceneBreakDetector } from './manuscript/detection/sceneBreakDetector.js';
import { tocDetector } from './manuscript/detection/tocDetector.js';
import { ManuscriptService } from './manuscript/manuscriptService.js';
import { docxReader } from './manuscript/readers/docxReader.js';
import { epubReader } from './manuscript/readers/epubReader.js';
import { htmlReader } from './manuscript/readers/htmlReader.js';
import { markdownReader } from './manuscript/readers/markdownReader.js';
import { odtReader } from './manuscript/readers/odtReader.js';
import { ReaderRegistry } from './manuscript/readers/readerRegistry.js';
import { rtfReader } from './manuscript/readers/rtfReader.js';
import { txtReader } from './manuscript/readers/txtReader.js';
import { RunService } from './runs/runService.js';
import { createLogger, systemClock } from './shared/runtime.js';
import { MemoryStore } from './storage/memoryStore.js';
import { onePassMemory } from './strategies/onePassMemory.js';
import { StrategyRegistry } from './strategies/strategyRegistry.js';

/** Default catalog shipped with the project. */
export const DEFAULT_CATALOG_PATH = fileURLToPath(new URL('../config/catalog.json', import.meta.url));
/** Default recorded responses for the replay provider. */
export const DEFAULT_FIXTURES_PATH = fileURLToPath(new URL('../fixtures/replay-responses.json', import.meta.url));

/**
 * Builds the default provider clients: mock, and replay falling back to mock.
 *
 * @param {{failures?: import('./ai/providers/mockProvider.js').FailureRule[], latencyMs?: number, fixturesPath?: string}} [options]
 * @returns {ProviderRegistry}
 */
export function createDefaultProviders({ failures = [], latencyMs = 0, fixturesPath = DEFAULT_FIXTURES_PATH } = {}) {
  const mock = new MockProvider({ failures, latencyMs });
  const replay = ReplayProvider.fromFile(fixturesPath, { fallback: new MockProvider({ key: 'replay-fallback' }) });
  return new ProviderRegistry([mock, replay]);
}

/**
 * Composition root. Every dependency can be overridden, which is how tests
 * swap in manual clocks, failing providers or custom catalogs.
 *
 * @param {{store?: MemoryStore, catalog?: object, providers?: ProviderRegistry, logger?: import('./shared/runtime.js').Logger, clock?: import('./shared/runtime.js').Clock, retry?: object, sleep?: (ms: number) => Promise<void>, memoryBudgetTokens?: number, maxUploadBytes?: number}} [options]
 * @returns {{store: MemoryStore, catalog: ModelCatalog, providers: ProviderRegistry, manuscripts: ManuscriptService, runs: RunService, budget: BudgetGuard, ledger: UsageLedger, jobs: JobRunner, strategies: StrategyRegistry, logger: object, clock: object}}
 */
export function createApp(options = {}) {
  const store = options.store ?? new MemoryStore();
  const clock = options.clock ?? systemClock;
  const logger = options.logger ?? createLogger({ level: process.env.LOG_LEVEL ?? 'warn', clock });
  const catalog = new ModelCatalog(options.catalog ?? loadCatalogFile(DEFAULT_CATALOG_PATH));
  const providers = options.providers ?? createDefaultProviders();

  const budget = new BudgetGuard({ store, clock, logger });
  catalog.listProviders().forEach((provider) => budget.ensureBudget(provider.key, provider.budgetMicros));
  const ledger = new UsageLedger({ store, budgetGuard: budget, clock });
  const jobs = new JobRunner({ store, logger, clock, retry: options.retry, sleep: options.sleep });
  const strategies = new StrategyRegistry([onePassMemory]);

  const manuscripts = new ManuscriptService({
    store,
    clock,
    logger,
    maxBytes: options.maxUploadBytes,
    readers: new ReaderRegistry([txtReader, markdownReader, docxReader, epubReader, odtReader, rtfReader, htmlReader]),
    detectors: new DetectorRegistry([tocDetector, numberedHeadingDetector, markdownHeadingDetector, partHeadingDetector, sceneBreakDetector]),
  });

  const runs = new RunService({
    store, catalog, providers, manuscripts, budgetGuard: budget, ledger, jobRunner: jobs,
    prompts: new PromptBuilder(), strategies, logger, clock, memoryBudgetTokens: options.memoryBudgetTokens,
  });

  return { store, catalog, providers, manuscripts, runs, budget, ledger, jobs, strategies, logger, clock };
}
