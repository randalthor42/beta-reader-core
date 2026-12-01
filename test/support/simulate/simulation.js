import { createApp } from '../../../src/app.js';
import { extractContent } from '../../../src/ai/prompts/promptBuilder.js';
import { MockProvider } from '../../../src/ai/providers/mockProvider.js';
import { ProviderRegistry } from '../../../src/ai/providers/providerRegistry.js';
import { ReplayProvider } from '../../../src/ai/providers/replayProvider.js';
import { createMemoryMapModule } from '../../../src/memoryMap/index.js';
import { createLogger, sleep } from '../../../src/shared/runtime.js';
import { renderStory, uploadBody } from '../story/formats.js';
import { oracleExtractor } from '../story/oracle.js';
import { evaluate } from './evaluate.js';

/**
 * Runs one simulation through a driver (service or HTTP):
 * generate → upload → list strategies and models → estimate → run (polling
 * progress) → budgets → reports → story map → score against the ground truth.
 *
 * @param {{driver: object, story: object, settings: object, onProgress?: (run: object) => void, instrumentation?: object}} input
 *   `settings`: { mode, modelKey, strategy, options, extractor, format, expect, pollMs, timeoutMs, reportFormats,
 *   dormantViewBudget, dormantRule (the memory map config's view.dormant) }
 * @returns {Promise<{checks: object[], metrics: object, passed: boolean, runId: string|null, artifacts: object}>}
 */
export async function simulate({ driver, story, settings, onProgress = () => {}, instrumentation }) {
  const started = Date.now();
  const { fileName, content } = renderStory(story, settings.format);
  const strategies = await driver.strategies();
  const upload = await driver.upload({ fileName, content, body: uploadBody(story, settings.format) });
  const manuscriptId = upload.manuscript.id;
  const models = await driver.models(manuscriptId, settings.strategy);
  const request = { manuscriptId, modelKey: settings.modelKey, strategy: settings.strategy, ...(settings.options && { options: settings.options }) };
  const estimate = await driver.estimate(request);

  const budgetBefore = (await driver.budgets()).find((b) => b.providerKey === estimate.providerKey);
  const runStarted = Date.now();
  const queued = await driver.startRun(request);
  let run = queued;
  while (run.status === 'queued' || run.status === 'running') {
    if (Date.now() - runStarted > settings.timeoutMs) throw new Error(`Run ${queued.id} did not finish within ${settings.timeoutMs / 1000} s`);
    await new Promise((resolve) => setTimeout(resolve, settings.pollMs));
    run = await driver.getRun(queued.id);
    onProgress(run);
  }
  const runMs = Date.now() - runStarted;

  const budgets = await driver.budgets();
  const reports = {};
  if (run.status === 'completed') for (const format of settings.reportFormats) reports[format] = await driver.report(run.id, format);

  let memory = null;
  const map = run.status === 'completed' ? await driver.map(run.id) : null;
  if (map) {
    const offset = Math.max(0, upload.chapters.findIndex((c) => c.title === story.chapters[0].heading));
    const dormant = [];
    for (const plant of story.bible.plants) {
      const through = plant.payoffIn - 1 + offset;
      const rule = settings.dormantRule;
      const item = map.map.items?.[plant.item];
      if (!item || item.imp < rule.minImportance) continue;
      if (through - (plant.plantedIn + offset) < Math.max(rule.minGap, Math.round(through * rule.gap))) continue;
      const { view } = await driver.view(run.id, { through, budgetTokens: settings.dormantViewBudget });
      dormant.push({ item: plant.item, through, flagged: Boolean(view.dormant?.includes(plant.item) || view.dormant?.length >= rule.max) });
    }
    memory = { map, view: await driver.view(run.id), deltas: await driver.deltas(run.id), dormant };
  }

  const result = evaluate({
    story, upload, strategies, models, estimate, run, budgetBefore, budgets, reports, memory,
    options: { ...settings, modelKey: settings.modelKey },
    timings: { runMs, totalMs: Date.now() - started },
    instrumentation: instrumentation?.summary(run.id),
  });
  return { ...result, runId: run.id, artifacts: { run, estimate, reports, map: map?.map ?? null, bible: story.bible } };
}

/**
 * The app a local simulation runs against (in-process, or behind the
 * temporary server of simulate:http). One app serves every story of a
 * simulation, as one server serves many manuscripts. Its mock provider:
 *
 * - waits `latencyMs` per review call and `extractLatencyMs` per extraction
 *   call (a real extraction writes a short delta, a real review a long text);
 * - injects the same `failures` into every run (failure rules are per run);
 * - answers extraction with the BibleOracle of whichever story a passage
 *   comes from, or with its own heuristic;
 * - records, per run, the calls in flight, for the concurrency checks.
 *
 * @param {{stories?: object[], story?: object, extractor: 'oracle'|'heuristic', latencyMs: number, extractLatencyMs?: number,
 *   failures: object[], retryDelayMs: number, memoryConfig?: string|object}} options
 *   `extractLatencyMs` defaults to `latencyMs`; `story` is shorthand for one story
 * @returns {{app: object, instrumentation: {summary: (runId: string) => object|undefined}}}
 */
export function createSimulationApp({ stories, story, extractor, latencyMs, extractLatencyMs = latencyMs, failures, retryDelayMs, memoryConfig }) {
  const tasks = new Map();
  const perRun = new Map();
  const forRun = (runId) => {
    if (!perRun.has(runId)) {
      const provider = new MockProvider({ failures });
      for (const [task, handler] of tasks) provider.registerTask(task, handler);
      perRun.set(runId, { provider, inFlight: { extract: 0, review: 0, all: 0 }, maxCallsInFlight: 0, maxReviewsInFlight: 0, overlap: false });
    }
    return perRun.get(runId);
  };
  const mock = {
    key: 'mock',
    registerTask: (task, handler) => tasks.set(task, handler),
    async complete(request) {
      const pass = request.meta?.pass;
      const state = forRun(request.meta?.runId);
      state.inFlight[pass] = (state.inFlight[pass] ?? 0) + 1;
      state.inFlight.all += 1;
      state.maxCallsInFlight = Math.max(state.maxCallsInFlight, state.inFlight.all);
      if (pass === 'review') state.maxReviewsInFlight = Math.max(state.maxReviewsInFlight, state.inFlight.review);
      if (state.inFlight.review > 0 && state.inFlight.extract > 0) state.overlap = true;
      try {
        await sleep(pass === 'extract' ? extractLatencyMs : latencyMs);
        return await state.provider.complete(request);
      } finally {
        state.inFlight[pass] -= 1;
        state.inFlight.all -= 1;
      }
    },
  };
  const replay = ReplayProvider.fromFile(new URL('../../../fixtures/replay-responses.json', import.meta.url), { fallback: new MockProvider({ key: 'replay-fallback', latencyMs }) });
  const app = createApp({
    providers: new ProviderRegistry([mock, replay]),
    logger: createLogger({ level: 'silent' }),
    retry: { baseDelayMs: retryDelayMs },
    modules: [createMemoryMapModule({ config: memoryConfig })],
  });
  if (extractor === 'oracle') {
    const oracle = oracleExtractor(stories ?? [story], extractContent);
    for (const provider of app.providers.all()) for (const client of [provider, provider.fallback]) client?.registerTask?.('extract', oracle);
  }
  const summary = (runId) => {
    const state = perRun.get(runId);
    return state && { maxCallsInFlight: state.maxCallsInFlight, maxReviewsInFlight: state.maxReviewsInFlight, overlap: state.overlap };
  };
  return { app, instrumentation: { summary } };
}
