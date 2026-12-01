import { ValidationError } from '../../shared/errors.js';
import { EXTRACT_TEMPLATE, REVIEW_TEMPLATE, extractionGuide } from '../prompts/templates.js';
import { createLimiter } from './limiter.js';

/** Room left in prompt overhead estimates for titles and numbers. */
const VARIABLE_MARGIN_TOKENS = 64;

/**
 * The two-pass memory strategy (memory-map-module.md §3.4):
 *
 *   pass 1 "extract", sequential: passage n + view(map before n) → delta n, folded into the map
 *   pass 2 "review", concurrent:  passage n + view(map before n) → review n
 *
 * Review n is queued as soon as the map before n exists, so reviews run while
 * extraction continues. At most `concurrency` provider calls of the run are in
 * flight at once, extraction included; the next extraction takes the first
 * free slot ahead of queued reviews (D9). A permanent failure stops new work,
 * lets in-flight work finish, then fails the run (D8).
 *
 * @param {{mm: object, repository: import('../storage/repository.js').MemoryMapRepository, budgetPolicy: import('./budget.js').MemoryBudgetPolicy, clock: object, name?: string, logger?: object}} deps
 *   `logger` writes to the module's own log channel ("memory-map"); the run's logger is used without it
 * @returns {import('../../strategies/strategyRegistry.js').Strategy & {memoryBudget: Function}}
 */
export function createTwoPassMemory({ mm, repository, budgetPolicy, clock, name = 'two-pass-memory', logger: moduleLogger = null }) {
  const config = mm.config;
  const guide = extractionGuide(mm.schema);
  const legend = mm.legend();
  const constants = { guide, legend };

  const overhead = (prompts, template) => prompts.build(template, {
    ...constants, title: '', chapterTitle: '', chapter: 0, chapters: 0, part: 0, parts: 0, memory: '', content: '',
  }).inputTokens + VARIABLE_MARGIN_TOKENS;
  const overheadTokens = (prompts) => Math.max(overhead(prompts, EXTRACT_TEMPLATE), overhead(prompts, REVIEW_TEMPLATE));
  const memoryBudget = (model, prompts) => budgetPolicy(model, { overheadTokens: overheadTokens(prompts) });
  const extractOutputTokens = (model) => Math.min(model.maxOutputTokens, config.delta.maxOutputTokens);

  return {
    name,
    description: 'Sequential memory extraction builds a story map; reviews then run concurrently, each with the map of everything before it.',
    template: REVIEW_TEMPLATE,
    passes: ['extract', 'review'],

    /** Tokens of map a prompt for `model` may carry. */
    memoryBudget,

    splitBudget: ({ model, prompts }) => ({ promptOverheadTokens: overheadTokens(prompts), memoryBudgetTokens: memoryBudget(model, prompts) }),

    validateOptions(options) {
      const { concurrency = config.strategy.concurrency, ...rest } = options ?? {};
      const unknown = Object.keys(rest);
      if (unknown.length) throw new ValidationError(`Unknown ${name} option(s): ${unknown.join(', ')}. Options: concurrency`, { options });
      if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > config.strategy.maxConcurrency) {
        throw new ValidationError(`concurrency must be a whole number from 1 to ${config.strategy.maxConcurrency}`, { options });
      }
      return { concurrency };
    },

    plan({ splits, model, prompts }) {
      const memory = memoryBudget(model, prompts);
      const extract = overhead(prompts, EXTRACT_TEMPLATE) + memory;
      const review = overhead(prompts, REVIEW_TEMPLATE) + memory;
      return splits.flatMap((split) => [
        { splitId: split.id, chapterId: split.chapterId, pass: 'extract', inputTokens: extract + split.tokenCount, outputTokens: extractOutputTokens(model) },
        { splitId: split.id, chapterId: split.chapterId, pass: 'review', inputTokens: review + split.tokenCount, outputTokens: model.maxOutputTokens },
      ]);
    },

    async run(ctx) {
      const { run, splits, chapters, model, manuscript, options } = ctx;
      const log = moduleLogger ? moduleLogger.child({ runId: run.id }) : ctx.logger;
      const numberOf = new Map(chapters.map((c) => [c.id, c.index + 1]));
      const titleOf = new Map(chapters.map((c) => [c.id, c.title]));
      const partsOf = new Map();
      for (const split of splits) partsOf.set(split.chapterId, (partsOf.get(split.chapterId) ?? 0) + 1);
      const jobs = (pass) => new Map(ctx.jobRunner.jobsFor(run.id, pass).map((job) => [job.splitId, job]));
      const extractJobs = jobs('extract');
      const reviewJobs = jobs('review');
      const budgetTokens = memoryBudget(model, ctx.prompts);
      // Extraction and review of a passage share one map, so its view is built once.
      const views = new WeakMap();
      const viewOf = (map) => {
        if (!views.has(map)) {
          const { view, tokens, tiers } = mm.view(map, { budgetTokens });
          views.set(map, { json: JSON.stringify(view), tokens, tiers });
        }
        return views.get(map);
      };
      const where = (split) => ({ chapter: numberOf.get(split.chapterId), part: split.orderIndex + 1, parts: partsOf.get(split.chapterId) });
      const vars = (split, map) => ({
        ...constants,
        ...where(split),
        title: manuscript.title,
        chapterTitle: titleOf.get(split.chapterId),
        chapters: chapters.length,
        memory: viewOf(map).json,
        content: ctx.splitText(split),
      });

      const counts = (map) => Object.fromEntries(mm.schema.kinds.map((k) => [k.name, Object.keys(map[k.name] ?? {}).length]).filter(([, n]) => n));

      const extract = async (split, before) => {
        const prompt = ctx.prompts.build(EXTRACT_TEMPLATE, vars(split, before));
        const { tokens, tiers } = viewOf(before);
        log.debug('memory.extract_started', { split: split.globalIndex, ...where(split), viewTokens: tokens, budgetTokens, leftOut: tiers.dropped });
        await ctx.jobRunner.execute(extractJobs.get(split.id).id, async (job, attempt) => {
          const { delta, warnings } = await ctx.callProvider(job, attempt, prompt, {
            parse: (text) => mm.parseDelta(text, { ...where(split), split: split.globalIndex }),
            maxOutputTokens: extractOutputTokens(model),
          });
          if (warnings.length) log.warn('memory.delta_warnings', { split: split.globalIndex, ...where(split), count: warnings.length, first: warnings[0] });
          log.success('memory.delta_saved', { split: split.globalIndex, ...where(split), entities: counts(delta), warnings: warnings.length });
          return repository.saveDelta({
            runId: run.id, split, ...where(split), delta, warnings, modelKey: model.key, schemaVersion: mm.schema.version,
            promptVersion: EXTRACT_TEMPLATE, text: ctx.splitText(split), createdAt: clock.now(),
          });
        });
        return repository.getDelta(run.id, split.id).delta;
      };

      const review = async (split, before) => {
        const prompt = ctx.prompts.build(REVIEW_TEMPLATE, vars(split, before));
        log.debug('memory.review_started', { split: split.globalIndex, ...where(split), mapSpan: before.span });
        await ctx.jobRunner.execute(reviewJobs.get(split.id).id, async (job, attempt) => {
          const { review: parsed } = await ctx.callReview(job, attempt, prompt);
          return ctx.saveResult(split, { review: parsed, memory: null });
        });
        log.debug('memory.review_done', { split: split.globalIndex, ...where(split) });
      };

      const concurrency = options.concurrency ?? config.strategy.concurrency;
      log.info('memory.run_started', { splits: splits.length, chapters: chapters.length, concurrency, budgetTokens, modelKey: model.key });
      const slot = createLimiter(concurrency);
      const reviews = [];
      let failure = null;
      const fail = (stage, split, error) => {
        if (failure) return;
        failure = error;
        log.danger('memory.pipeline_failed', { stage, split: split.globalIndex, ...where(split), code: error.code ?? 'INTERNAL', message: error.message });
        log.info('memory.pipeline_stopping', { reason: 'a permanent failure: no new extractions or reviews start; running ones finish', reviewsQueued: reviews.length });
      };
      let map = mm.empty();
      for (const split of splits) {
        if (failure) break;
        const before = map;
        log.debug('memory.review_queued', { split: split.globalIndex, ...where(split) });
        reviews.push(slot(() => (failure ? undefined : review(split, before))).catch((error) => fail('review', split, error)));
        try {
          map = mm.merge(map, await slot(() => extract(split, before), { first: true }));
          const links = Object.entries(map.moved).filter(([from]) => !before.moved?.[from]);
          if (links.length) log.info('memory.identity_linked', { split: split.globalIndex, ...where(split), links: Object.fromEntries(links) });
          log.debug('memory.merged', { split: split.globalIndex, span: map.span, entities: counts(map) });
        } catch (error) {
          fail('extract', split, error);
        }
      }
      await Promise.all(reviews);
      if (failure) throw failure;

      repository.saveMap(run.id, map, clock.now());
      const threads = mm.schema.kinds.filter((k) => k.resolvable).flatMap((k) => Object.values(map[k.name]));
      log.success('memory.map_saved', {
        span: map.span, splits: splits.length, entities: counts(map), openThreads: threads.filter((t) => t.status !== mm.schema.resolvedStatus).length,
        identities: Object.keys(map.moved).length, warnings: repository.deltasFor(run.id).reduce((sum, d) => sum + d.warnings.length, 0),
      });
      return { memory: mm.summarize(map) };
    },
  };
}
