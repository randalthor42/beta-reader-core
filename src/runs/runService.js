import { ConflictError, ProviderError, ValidationError } from '../shared/errors.js';
import { estimateCalls } from '../pricing/costEstimator.js';
import { parseReviewResponse } from '../ai/responseParser.js';
import { buildReport } from '../report/reportBuilder.js';

/** Default token budget for story memory inside each prompt. */
export const DEFAULT_MEMORY_BUDGET_TOKENS = 512;
/** Strategy used when a request does not name one. */
export const DEFAULT_STRATEGY = 'one-pass-memory';

/**
 * Builds one extra report section from a completed run. App modules
 * contribute these; return null to add nothing for a run.
 *
 * @typedef {(input: {run: object, manuscript: object, chapters: object[], store: object}) => import('../report/reportBuilder.js').ReportSection|null} ReportSectionBuilder
 */

/**
 * Orchestrates estimates and review runs: splits, budget reservations,
 * jobs, provider calls and report data.
 *
 * Run lifecycle: queued → running → completed | failed.
 */
export class RunService {
  /**
   * @param {{store: object, catalog: import('../ai/modelCatalog.js').ModelCatalog, providers: import('../ai/providers/providerRegistry.js').ProviderRegistry, manuscripts: import('../manuscript/manuscriptService.js').ManuscriptService, budgetGuard: import('../budget/budgetGuard.js').BudgetGuard, ledger: import('../budget/usageLedger.js').UsageLedger, jobRunner: import('../jobs/jobRunner.js').JobRunner, prompts: import('../ai/prompts/promptBuilder.js').PromptBuilder, strategies: import('../strategies/strategyRegistry.js').StrategyRegistry, logger: import('../shared/runtime.js').Logger, clock: import('../shared/runtime.js').Clock, memoryBudgetTokens?: number, reportSections?: ReportSectionBuilder[]}} deps
   */
  constructor(deps) {
    Object.assign(this, deps);
    this.memoryBudgetTokens = deps.memoryBudgetTokens ?? DEFAULT_MEMORY_BUDGET_TOKENS;
    this.reportSections = deps.reportSections ?? [];
  }

  /**
   * Predicts calls and cost for processing a manuscript with a model and strategy.
   *
   * @param {{manuscriptId: string, modelKey: string, strategy?: string, options?: object}} request
   * @returns {object} estimate with totals, per-chapter and per-pass costs, and affordability
   */
  estimate({ manuscriptId, modelKey, strategy = DEFAULT_STRATEGY, options }) {
    const { model, chosen, splits, chapters, budget } = this.#prepare(manuscriptId, modelKey, strategy);
    const planned = chosen.plan({
      splits, chapters, model, prompts: this.prompts, options: this.#options(chosen, options),
      overheadTokens: budget.promptOverheadTokens, memoryBudgetTokens: budget.memoryBudgetTokens,
    });
    const costs = estimateCalls(model, planned, chapters);
    const balance = this.budgetGuard.getBalance(model.provider);
    this.logger.debug('run.estimated', {
      manuscriptId, modelKey, strategy, splits: splits.length, calls: costs.calls, totalMicros: costs.totalMicros, affordable: costs.totalMicros <= balance.available,
    });
    return {
      manuscriptId,
      modelKey,
      providerKey: model.provider,
      strategy,
      chapters: chapters.length,
      splits: splits.length,
      splitTokens: splits[0]?.maxTokens ?? null,
      ...costs,
      availableMicros: balance.available,
      affordable: costs.totalMicros <= balance.available,
    };
  }

  /**
   * Active models with an estimate each, so callers can offer only affordable
   * ones. A model whose context is too small for the strategy is listed with
   * `supported: false` and the reason, instead of failing the whole list.
   *
   * @param {string} manuscriptId
   * @param {string} [strategy]
   * @returns {{modelKey: string, displayName: string, providerKey: string, supported: boolean, reason?: string, totalMicros: number|null, affordable: boolean}[]}
   */
  availableModels(manuscriptId, strategy = DEFAULT_STRATEGY) {
    return this.catalog.listModels({ status: 'active' }).map((model) => {
      const base = { modelKey: model.key, displayName: model.displayName, providerKey: model.provider };
      try {
        const estimate = this.estimate({ manuscriptId, modelKey: model.key, strategy });
        return { ...base, supported: true, totalMicros: estimate.totalMicros, affordable: estimate.affordable };
      } catch (error) {
        if (!(error instanceof ValidationError)) throw error;
        this.logger.debug('models.unsupported', { manuscriptId, modelKey: model.key, strategy, reason: error.message });
        return { ...base, supported: false, reason: error.message, totalMicros: null, affordable: false };
      }
    });
  }

  /**
   * Reserves budget and creates a queued run with its jobs.
   *
   * @param {{manuscriptId: string, modelKey: string, strategy?: string, options?: object}} request
   * @returns {object} run record
   * @throws {import('../shared/errors.js').BudgetError} when the provider budget is insufficient
   * @throws {ValidationError} when the strategy rejects the options
   */
  startRun(request) {
    try {
      return this.#startRun(request);
    } catch (error) {
      const { manuscriptId, modelKey, strategy = DEFAULT_STRATEGY } = request;
      this.logger.warn('run.refused', { manuscriptId, modelKey, strategy, code: error.code ?? 'INTERNAL', reason: error.message });
      throw error;
    }
  }

  #startRun({ manuscriptId, modelKey, strategy = DEFAULT_STRATEGY, options }) {
    const estimate = this.estimate({ manuscriptId, modelKey, strategy, options });
    const chosen = this.strategies.get(strategy);
    const runOptions = this.#options(chosen, options);
    const model = this.catalog.getModel(modelKey);
    const splits = this.manuscripts.prepareSplits(manuscriptId, model, this.#budgetOptions(chosen, model));

    return this.store.transaction((store) => {
      const run = store.insert('runs', {
        manuscriptId, modelKey, providerKey: estimate.providerKey, strategy, status: 'queued',
        estimatedMicros: estimate.totalMicros, actualMicros: 0, reservationId: null,
        error: null, createdAt: this.clock.now(), startedAt: null, completedAt: null,
        options: runOptions, splitTokens: estimate.splitTokens,
      });
      const reservation = this.budgetGuard.reserve(estimate.providerKey, estimate.totalMicros, { runId: run.id });
      chosen.passes.forEach((pass) => this.jobRunner.createJobs(run.id, splits, pass));
      this.logger.info('run.queued', { runId: run.id, modelKey, strategy, estimatedMicros: estimate.totalMicros });
      return store.update('runs', run.id, { reservationId: reservation.id });
    });
  }

  /**
   * Executes a queued run to completion or failure. Always releases the
   * reservation and records the actual cost.
   *
   * @param {string} runId
   * @returns {Promise<object>} final run record
   * @throws {ConflictError} when the run is not queued
   */
  async executeRun(runId) {
    const run = this.store.require('runs', runId);
    if (run.status !== 'queued') throw new ConflictError(`Run ${runId} is ${run.status}`, { runId });
    const started = this.store.update('runs', runId, { status: 'running', startedAt: this.clock.now() });
    const log = this.logger.child({ runId });
    log.info('run.started', { manuscriptId: run.manuscriptId, modelKey: run.modelKey, strategy: run.strategy, options: run.options ?? {} });
    let outcome;
    try {
      const memory = await this.strategies.get(run.strategy).run(this.#context(started, log));
      outcome = { status: 'completed', finalMemory: memory.memory, error: null };
    } catch (error) {
      log.danger('run.failed', { code: error.code ?? 'INTERNAL', kind: error.kind, message: error.message });
      outcome = { status: 'failed', error: { code: error.code ?? 'INTERNAL', message: error.message } };
    }
    this.budgetGuard.release(run.reservationId);
    const totals = this.ledger.totalsForRun(runId);
    const summary = { actualMicros: totals.costMicros, estimatedMicros: run.estimatedMicros, calls: totals.calls, failedCalls: totals.failedCalls, ms: this.clock.now() - started.startedAt };
    if (outcome.status === 'completed') log.success('run.completed', summary);
    else log.info('run.settled', summary);
    return this.store.update('runs', runId, { ...outcome, actualMicros: totals.costMicros, completedAt: this.clock.now() });
  }

  /**
   * Convenience: start and execute in one call.
   *
   * @param {{manuscriptId: string, modelKey: string, strategy?: string, options?: object}} request
   * @returns {Promise<object>} final run record
   */
  async process(request) {
    const run = this.startRun(request);
    return this.executeRun(run.id);
  }

  /**
   * @param {string} runId
   * @returns {object} run with job counts (overall and per pass) and usage totals
   */
  getRun(runId) {
    const run = this.store.require('runs', runId);
    const jobs = this.store.find('jobs', { runId });
    const count = (list) => list.reduce((counts, job) => ({ ...counts, [job.status]: (counts[job.status] ?? 0) + 1 }), {});
    const jobsByPass = {};
    for (const pass of [...new Set(jobs.map((job) => job.pass))]) jobsByPass[pass] = count(jobs.filter((job) => job.pass === pass));
    return { ...run, jobs: count(jobs), jobsByPass, usage: this.ledger.totalsForRun(runId) };
  }

  /**
   * Lists runs, newest first, with the manuscript title and usage totals.
   *
   * @param {{status?: string, manuscriptId?: string, limit?: number}} [filter]
   * @returns {object[]}
   */
  listRuns({ status, manuscriptId, limit = 50 } = {}) {
    const where = {};
    if (status) where.status = status;
    if (manuscriptId) where.manuscriptId = manuscriptId;
    return this.store.find('runs', where)
      .sort((a, b) => b.createdAt - a.createdAt || idNumber(b.id) - idNumber(a.id))
      .slice(0, Math.max(0, limit))
      .map((run) => ({
        id: run.id,
        status: run.status,
        manuscriptId: run.manuscriptId,
        manuscriptTitle: this.store.get('manuscripts', run.manuscriptId)?.title ?? null,
        modelKey: run.modelKey,
        strategy: run.strategy,
        estimatedMicros: run.estimatedMicros,
        actualMicros: run.actualMicros,
        calls: this.ledger.totalsForRun(run.id).calls,
        createdAt: run.createdAt,
        completedAt: run.completedAt,
      }));
  }

  /**
   * Builds the report data for a completed run.
   *
   * @param {string} runId
   * @returns {object} report (see report/reportBuilder.js)
   * @throws {ConflictError} when the run has not completed
   */
  getReport(runId) {
    const run = this.store.require('runs', runId);
    if (run.status !== 'completed') throw new ConflictError(`Run ${runId} is ${run.status}; report not available`, { runId });
    const manuscript = this.manuscripts.getManuscript(run.manuscriptId);
    const chapters = this.manuscripts.getChapters(run.manuscriptId);
    this.logger.debug('report.built', { runId, chapters: chapters.length, sections: this.reportSections.length });
    return buildReport({
      run,
      manuscript,
      model: this.catalog.getModel(run.modelKey),
      chapters,
      splits: this.manuscripts.getSplits(run.manuscriptId, run.modelKey, run.splitTokens),
      results: this.store.find('splitResults', { runId }),
      usage: this.ledger.totalsForRun(runId),
      sections: this.reportSections.map((build) => build({ run, manuscript, chapters, store: this.store })).filter(Boolean),
    });
  }

  #options(strategy, options) {
    if (strategy.validateOptions) return strategy.validateOptions(options ?? {});
    if (options && Object.keys(options).length) throw new ValidationError(`Strategy ${strategy.name} takes no options`, { options });
    return {};
  }

  #budgetOptions(strategy, model) {
    const defaults = { promptOverheadTokens: this.prompts.overheadTokens(strategy.template), memoryBudgetTokens: this.memoryBudgetTokens };
    return strategy.splitBudget?.({ model, prompts: this.prompts, defaults }) ?? defaults;
  }

  #prepare(manuscriptId, modelKey, strategyName) {
    const model = this.catalog.requireActiveModel(modelKey);
    const chosen = this.strategies.get(strategyName);
    const budget = this.#budgetOptions(chosen, model);
    const splits = this.manuscripts.prepareSplits(manuscriptId, model, budget);
    return { model, chosen, splits, chapters: this.manuscripts.getChapters(manuscriptId), budget };
  }

  #context(run, log) {
    const model = this.catalog.getModel(run.modelKey);
    const provider = this.providers.get(model.provider);
    const manuscript = this.manuscripts.getManuscript(run.manuscriptId);
    const splits = this.manuscripts.getSplits(run.manuscriptId, run.modelKey, run.splitTokens);
    const splitsById = new Map(splits.map((s) => [s.id, s]));

    const callProvider = async (job, attempt, prompt, { parse, maxOutputTokens } = {}) => {
      const split = splitsById.get(job.splitId);
      const base = { runId: run.id, jobId: job.id, splitId: job.splitId, pass: job.pass, attempt, model, reservationId: run.reservationId };
      let response;
      try {
        response = await provider.complete({ model, prompt, maxOutputTokens, meta: { runId: run.id, splitId: split.id, globalIndex: split.globalIndex, attempt, pass: job.pass } });
      } catch (error) {
        this.ledger.record({ ...base, usage: error.usage ?? null, ok: false, errorKind: error.kind ?? 'unknown' });
        throw error instanceof ProviderError ? error : new ProviderError('unknown', error.message, { retryable: false });
      }
      try {
        const parsed = parse ? parse(response.text) : response.text;
        this.ledger.record({ ...base, usage: response.usage, ok: true });
        return parsed;
      } catch (error) {
        this.ledger.record({ ...base, usage: response.usage, ok: false, errorKind: error.kind });
        throw error;
      }
    };

    return {
      run,
      manuscript,
      chapters: this.manuscripts.getChapters(run.manuscriptId),
      splits,
      model,
      options: run.options ?? {},
      memoryBudgetTokens: this.memoryBudgetTokens,
      prompts: this.prompts,
      jobRunner: this.jobRunner,
      splitText: (split) => manuscript.text.slice(split.startOffset, split.endOffset),
      callProvider,
      callReview: (job, attempt, prompt) => callProvider(job, attempt, prompt, { parse: parseReviewResponse }),
      saveResult: (split, { review, memory }) => this.store.insert('splitResults', {
        runId: run.id, splitId: split.id, chapterId: split.chapterId, globalIndex: split.globalIndex, review, memory, createdAt: this.clock.now(),
      }),
      getResult: (split) => this.store.findOne('splitResults', { runId: run.id, splitId: split.id }),
      logger: log,
    };
  }
}

function idNumber(id) {
  return Number(String(id).match(/(\d+)$/)?.[1] ?? 0);
}
