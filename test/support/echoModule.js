import { CONTENT_END, CONTENT_START } from '../../src/ai/prompts/templates.js';
import { ValidationError } from '../../src/shared/errors.js';

/**
 * A small module exercising every seam: a collection, a template, a two-pass
 * strategy with options and its own split budget, a route and a report section.
 */
export function echoModule({ registered = [] } = {}) {
  return {
    name: 'echo',
    collections: { echoes: 'ech' },
    templates: {
      'echo-v1': { task: 'echo', system: 'Repeat the passage length.', user: `${CONTENT_START}\n{{content}}\n${CONTENT_END}` },
    },
    strategies: ({ store }) => [{
      name: 'two-pass-echo',
      description: 'Echo every passage, then review it.',
      template: 'echo-v1',
      passes: ['echo', 'review'],
      splitBudget: ({ defaults }) => ({ ...defaults, memoryBudgetTokens: 900 }),
      validateOptions(options) {
        const { loud = false, ...rest } = options;
        if (Object.keys(rest).length) throw new ValidationError(`Unknown options: ${Object.keys(rest).join(', ')}`);
        if (typeof loud !== 'boolean') throw new ValidationError('loud must be true or false');
        return { loud };
      },
      plan: ({ splits, model, prompts, options }) => splits.flatMap((split) => [
        { splitId: split.id, chapterId: split.chapterId, pass: 'echo', inputTokens: prompts.overheadTokens('echo-v1') + split.tokenCount, outputTokens: options.loud ? 20 : 10 },
        { splitId: split.id, chapterId: split.chapterId, pass: 'review', inputTokens: prompts.overheadTokens('beta-reader-v1') + 900 + split.tokenCount, outputTokens: model.maxOutputTokens },
      ]),
      async run(ctx) {
        for (const pass of ['echo', 'review']) {
          const jobs = new Map(ctx.jobRunner.jobsFor(ctx.run.id, pass).map((job) => [job.splitId, job]));
          for (const split of ctx.splits) {
            await ctx.jobRunner.execute(jobs.get(split.id).id, async (job, attempt) => {
              if (pass === 'echo') {
                const prompt = ctx.prompts.build('echo-v1', { content: ctx.splitText(split) });
                const length = await ctx.callProvider(job, attempt, prompt, { parse: Number, maxOutputTokens: 5 });
                return store.insert('echoes', { runId: ctx.run.id, splitId: split.id, length, loud: ctx.options.loud });
              }
              const prompt = ctx.prompts.build('beta-reader-v1', { title: '', chapterTitle: '', part: 1, parts: 1, memory: '{}', content: ctx.splitText(split) });
              return ctx.saveResult(split, await ctx.callReview(job, attempt, prompt));
            });
          }
        }
        return { memory: { characters: { Echo: ctx.splits.length }, places: {}, recentEvents: [] } };
      },
    }],
    routes: (app) => [{
      method: 'GET',
      path: '/runs/:id/echoes',
      handler: ({ params }) => ({ json: app.store.find('echoes', { runId: params.id }) }),
    }],
    reportSections: [({ run }) => (run.strategy === 'two-pass-echo'
      ? { id: 'echo', title: 'Echoes', blocks: [{ heading: 'Passages', items: [`${run.id} echoed every passage`] }] }
      : null)],
    register(app) {
      registered.push(app);
      app.providers.get('mock').registerTask('echo', (prompt) => String(prompt.user.length));
    },
  };
}
