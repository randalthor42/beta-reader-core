import { fileURLToPath } from 'node:url';
import { ModelCatalog, loadCatalogFile } from './ai/modelCatalog.js';
import { PromptBuilder } from './ai/prompts/promptBuilder.js';
import { TEMPLATES } from './ai/prompts/templates.js';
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
import { createMemoryMapModule } from './memoryMap/index.js';
import { RunService } from './runs/runService.js';
import { PROJECT_ROOT, loadAppConfig } from './config/appConfig.js';
import { createLogSystem, logSystemFromLogger } from './log/index.js';
import { systemClock } from './shared/runtime.js';
import { MemoryStore } from './storage/memoryStore.js';
import { onePassMemory } from './strategies/onePassMemory.js';
import { StrategyRegistry } from './strategies/strategyRegistry.js';

/** Default catalog shipped with the project. */
export const DEFAULT_CATALOG_PATH = fileURLToPath(new URL('../config/catalog.json', import.meta.url));
/** Default recorded responses for the replay provider. */
export const DEFAULT_FIXTURES_PATH = fileURLToPath(new URL('../fixtures/replay-responses.json', import.meta.url));

/**
 * A feature that plugs into the app as a whole: it can own store collections,
 * prompt templates, strategies, HTTP routes and report sections. Registered in
 * one list; removing it from the list removes the feature and nothing else.
 *
 * @typedef {object} AppModule
 * @property {string} name unique module name
 * @property {Record<string, string>} [collections] store collections it owns: name to id prefix
 * @property {Record<string, import('./ai/prompts/templates.js').PromptTemplate>} [templates] prompt templates (names must be new)
 * @property {(deps: {store: object, catalog: ModelCatalog, prompts: PromptBuilder, logger: object, log: import('./log/logSystem.js').LogSystem, clock: object}) => import('./strategies/strategyRegistry.js').Strategy[]} [strategies]
 *   `log.channel(name)` gives the module a logger on its own channel
 * @property {(app: object) => {method: string, path: string, handler: Function}[]} [routes] extra HTTP routes (":name" path params)
 * @property {import('./runs/runService.js').ReportSectionBuilder[]} [reportSections]
 * @property {(app: object) => void} [register] anything else, once the app is built (e.g. teach the mock provider a task)
 */

/**
 * Modules every app gets unless `createApp({ modules })` says otherwise.
 *
 * @returns {AppModule[]}
 */
export function defaultModules() {
  return [createMemoryMapModule()];
}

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
 * @param {{store?: MemoryStore, catalog?: object, providers?: ProviderRegistry, logger?: import('./shared/runtime.js').Logger, log?: import('./log/logSystem.js').LogSystem, appConfig?: string|object, clock?: import('./shared/runtime.js').Clock, retry?: object, sleep?: (ms: number) => Promise<void>, memoryBudgetTokens?: number, maxUploadBytes?: number, modules?: AppModule[]}} [options]
 *   `modules` defaults to defaultModules(); pass [] for the bare app.
 *   Logging: `log` (a log system), or `logger` (one logger for every channel, as tests do), or else the log
 *   component built from config/app.config.json (`appConfig` overrides it).
 * @returns {{store: MemoryStore, catalog: ModelCatalog, providers: ProviderRegistry, manuscripts: ManuscriptService, runs: RunService, budget: BudgetGuard, ledger: UsageLedger, jobs: JobRunner, strategies: StrategyRegistry, prompts: PromptBuilder, modules: AppModule[], log: object, logger: object, clock: object}}
 */
export function createApp(options = {}) {
  const store = options.store ?? new MemoryStore();
  const clock = options.clock ?? systemClock;
  const log = options.log
    ?? (options.logger ? logSystemFromLogger(options.logger) : createLogSystem(loadAppConfig(options.appConfig).components.log, { root: PROJECT_ROOT, clock }));
  const logger = log.channel('app');
  const catalog = new ModelCatalog(options.catalog ?? loadCatalogFile(DEFAULT_CATALOG_PATH));
  const providers = options.providers ?? createDefaultProviders();
  const modules = options.modules ?? defaultModules();
  checkModules(modules);
  for (const module of modules) {
    for (const [name, prefix] of Object.entries(module.collections ?? {})) store.defineCollection(name, prefix);
  }
  const prompts = new PromptBuilder({ ...TEMPLATES, ...Object.assign({}, ...modules.map((m) => m.templates ?? {})) });

  const budget = new BudgetGuard({ store, clock, logger });
  catalog.listProviders().forEach((provider) => budget.ensureBudget(provider.key, provider.budgetMicros));
  const ledger = new UsageLedger({ store, budgetGuard: budget, clock, logger });
  const jobs = new JobRunner({ store, logger, clock, retry: options.retry, sleep: options.sleep });
  const strategies = new StrategyRegistry([onePassMemory]);
  for (const strategy of modules.flatMap((m) => m.strategies?.({ store, catalog, prompts, logger, log, clock }) ?? [])) {
    if (strategies.strategies.has(strategy.name)) throw new Error(`Strategy ${strategy.name} is registered twice`);
    strategies.register(strategy);
  }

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
    prompts, strategies, logger, clock, memoryBudgetTokens: options.memoryBudgetTokens,
    reportSections: modules.flatMap((m) => m.reportSections ?? []),
  });

  const app = { store, catalog, providers, manuscripts, runs, budget, ledger, jobs, strategies, prompts, modules, log, logger, clock };
  for (const module of modules) module.register?.(app);
  logger.info('app.started', {
    modules: modules.map((m) => m.name),
    strategies: strategies.list().map((s) => s.name),
    providers: providers.all().map((p) => p.key),
    models: catalog.listModels({ status: 'active' }).length,
  });
  return app;
}

function checkModules(modules) {
  const names = new Set();
  const templates = new Set(Object.keys(TEMPLATES));
  for (const module of modules) {
    if (!module?.name) throw new Error('Every app module needs a name');
    if (names.has(module.name)) throw new Error(`App module ${module.name} is registered twice`);
    names.add(module.name);
    for (const name of Object.keys(module.templates ?? {})) {
      if (templates.has(name)) throw new Error(`Prompt template ${name} from module ${module.name} already exists`);
      templates.add(name);
    }
  }
}
