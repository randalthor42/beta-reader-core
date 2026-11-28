import { emptyMemory, mergeMemory, serializeMemory, trimMemory } from '../ai/memory.js';

/**
 * Reviews splits one after another. Each call receives the story memory
 * built from every earlier split, and returns an update to it.
 *
 * Slow (strictly sequential) but simple and continuity-aware.
 *
 * @type {import('./strategyRegistry.js').Strategy}
 */
export const onePassMemory = {
  name: 'one-pass-memory',
  description: 'Sequential review; each call carries a rolling story memory.',
  template: 'beta-reader-v1',
  passes: ['review'],

  plan({ splits, model, overheadTokens, memoryBudgetTokens }) {
    return splits.map((split) => ({
      splitId: split.id,
      chapterId: split.chapterId,
      pass: 'review',
      inputTokens: overheadTokens + memoryBudgetTokens + split.tokenCount,
      outputTokens: model.maxOutputTokens,
    }));
  },

  async run(ctx) {
    const jobs = new Map(ctx.jobRunner.jobsFor(ctx.run.id, 'review').map((job) => [job.splitId, job]));
    const partsPerChapter = countBy(ctx.splits, 'chapterId');
    const titles = new Map(ctx.chapters.map((c) => [c.id, c.title]));
    let memory = emptyMemory();

    for (const split of ctx.splits) {
      const memoryForCall = trimMemory(memory, ctx.memoryBudgetTokens);
      await ctx.jobRunner.execute(jobs.get(split.id).id, async (job, attempt) => {
        const prompt = ctx.prompts.build(this.template, {
          title: ctx.manuscript.title,
          chapterTitle: titles.get(split.chapterId),
          part: split.orderIndex + 1,
          parts: partsPerChapter.get(split.chapterId),
          memory: serializeMemory(memoryForCall),
          content: ctx.splitText(split),
        });
        const parsed = await ctx.callReview(job, attempt, prompt);
        return ctx.saveResult(split, parsed);
      });
      const result = ctx.getResult(split);
      memory = mergeMemory(memory, result.memory);
    }
    return { memory };
  },
};

function countBy(items, key) {
  const counts = new Map();
  for (const item of items) counts.set(item[key], (counts.get(item[key]) ?? 0) + 1);
  return counts;
}
