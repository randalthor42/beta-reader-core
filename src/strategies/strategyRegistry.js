import { NotFoundError } from '../shared/errors.js';

/**
 * Everything a strategy needs while running. Built by the RunService.
 *
 * @typedef {object} StrategyContext
 * @property {object} run run record
 * @property {object} manuscript manuscript record
 * @property {object[]} chapters chapters ordered by index
 * @property {object[]} splits splits ordered by globalIndex
 * @property {import('../ai/modelCatalog.js').Model} model
 * @property {number} memoryBudgetTokens
 * @property {import('../ai/prompts/promptBuilder.js').PromptBuilder} prompts
 * @property {import('../jobs/jobRunner.js').JobRunner} jobRunner
 * @property {object} options the run's strategy options, as returned by `validateOptions`
 * @property {(split: object) => string} splitText
 * @property {(job: object, attempt: number, prompt: import('../ai/prompts/promptBuilder.js').Prompt, how?: {parse?: (text: string) => any, maxOutputTokens?: number}) => Promise<any>} callProvider
 *   calls the provider, logs usage, charges the budget and returns `parse(text)` (or the raw text); a parse
 *   error is billed and rethrown, so a retryable ProviderError is retried by the job runner
 * @property {(job: object, attempt: number, prompt: import('../ai/prompts/promptBuilder.js').Prompt) => Promise<{review: object, memory: object}>} callReview
 *   callProvider with the standard review response parser
 * @property {(split: object, payload: {review: object, memory: object}) => object} saveResult
 * @property {(split: object) => object|null} getResult
 * @property {import('../shared/runtime.js').Logger} logger
 */

/**
 * A processing strategy decides which calls are made and in what order.
 *
 * @typedef {object} Strategy
 * @property {string} name
 * @property {string} description
 * @property {string} template prompt template used for review calls
 * @property {string[]} passes job passes the strategy creates, in order
 * @property {(ctx: {splits: object[], chapters: object[], model: import('../ai/modelCatalog.js').Model, prompts: import('../ai/prompts/promptBuilder.js').PromptBuilder, options: object, overheadTokens: number, memoryBudgetTokens: number}) => import('../pricing/costEstimator.js').PlannedCall[]} plan
 *   predicts calls for cost estimates; must not under-estimate
 * @property {(ctx: StrategyContext) => Promise<{memory: object}>} run
 *   `memory` becomes `run.finalMemory`; keep it in the small {characters, places, recentEvents} shape reports read
 * @property {(input: {model: import('../ai/modelCatalog.js').Model, prompts: import('../ai/prompts/promptBuilder.js').PromptBuilder, defaults: {promptOverheadTokens: number, memoryBudgetTokens: number}}) => {promptOverheadTokens: number, memoryBudgetTokens: number}} [splitBudget]
 *   optional: the prompt overhead and memory budget passages must leave room for (default: `template` + the app's memory budget)
 * @property {(options: object) => object} [validateOptions]
 *   optional: checks and normalises per-run options, throwing ValidationError; without it a strategy takes no options
 */

/** Looks up strategies by name. */
export class StrategyRegistry {
  /** @param {Strategy[]} [strategies] */
  constructor(strategies = []) {
    /** @type {Map<string, Strategy>} */
    this.strategies = new Map();
    strategies.forEach((strategy) => this.register(strategy));
  }

  /** @param {Strategy} strategy */
  register(strategy) {
    this.strategies.set(strategy.name, strategy);
  }

  /**
   * @param {string} name
   * @returns {Strategy}
   * @throws {NotFoundError}
   */
  get(name) {
    const strategy = this.strategies.get(name);
    if (!strategy) throw new NotFoundError('Strategy', name);
    return strategy;
  }

  /** @returns {{name: string, description: string}[]} */
  list() {
    return [...this.strategies.values()].map(({ name, description }) => ({ name, description }));
  }
}
