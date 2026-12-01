import { ProviderError } from '../../shared/errors.js';
import { sleep } from '../../shared/runtime.js';
import { estimateTokens } from '../../shared/text.js';
import { extractContent } from '../prompts/promptBuilder.js';
import { analyzeText } from './textAnalysis.js';

/** Failure kinds the mock can simulate, and whether each is retryable. */
export const FAILURE_KINDS = Object.freeze({
  rate_limit: true,
  timeout: true,
  server_error: true,
  malformed: true,
  bad_request: false,
});

/**
 * @typedef {object} FailureRule
 * @property {number} globalIndex split position in the manuscript (0-based)
 * @property {number} times how many calls for that split fail before succeeding
 * @property {keyof FAILURE_KINDS} kind
 * @property {string} [pass] only calls of this job pass (e.g. "review"); any pass when absent
 */

/**
 * Answers a prompt for a task other than "review". Returns the raw response text.
 *
 * @typedef {(prompt: import('../prompts/promptBuilder.js').Prompt, request: import('./providerRegistry.js').CompletionRequest) => string} TaskHandler
 */

/**
 * Offline provider that reviews passages with deterministic heuristics.
 * Can inject failures per split to exercise retries and error handling.
 *
 * @implements {import('./providerRegistry.js').AiProvider}
 */
export class MockProvider {
  /**
   * @param {{key?: string, failures?: FailureRule[], latencyMs?: number}} [options]
   */
  constructor({ key = 'mock', failures = [], latencyMs = 0 } = {}) {
    this.key = key;
    this.latencyMs = latencyMs;
    this.failures = failures.map((rule) => ({ ...rule, remaining: rule.times }));
    /** @type {Map<string, TaskHandler>} handlers for tasks other than "review" */
    this.tasks = new Map();
    /** @type {{task: string, globalIndex: number|undefined, pass: string|undefined, outcome: string}[]} every call received, in order */
    this.calls = [];
  }

  /**
   * Teaches the mock another task (app modules use this for their own prompts).
   *
   * @param {string} task prompt task name
   * @param {TaskHandler} handler
   */
  registerTask(task, handler) {
    this.tasks.set(task, handler);
  }

  /**
   * @param {import('./providerRegistry.js').CompletionRequest} request
   * @returns {Promise<import('./providerRegistry.js').CompletionResult>}
   */
  async complete(request) {
    const { model, prompt, maxOutputTokens, meta = {} } = request;
    const call = { task: prompt.task, globalIndex: meta.globalIndex, pass: meta.pass, outcome: 'ok' };
    this.calls.push(call);
    await sleep(this.latencyMs);

    const failure = this.#takeFailure(meta.globalIndex, meta.pass);
    if (failure && failure !== 'malformed') {
      call.outcome = failure;
      throw new ProviderError(failure, `Simulated ${failure} for split ${meta.globalIndex}`, { retryable: FAILURE_KINDS[failure] });
    }
    const handler = prompt.task === 'review' ? (p) => JSON.stringify(analyzeText(extractContent(p.user))) : this.tasks.get(prompt.task);
    if (!handler) {
      call.outcome = 'bad_request';
      throw new ProviderError('bad_request', `Mock provider does not support task "${prompt.task}"`, { retryable: false });
    }

    const text = failure === 'malformed' ? 'I am sorry, I could not format that as JSON.' : handler(prompt, request);
    if (failure) call.outcome = failure;
    const limit = Math.min(model.maxOutputTokens, maxOutputTokens ?? Infinity);
    return { text, usage: { inputTokens: prompt.inputTokens, outputTokens: Math.min(limit, estimateTokens(text)) } };
  }

  /**
   * @param {{task?: string, globalIndex?: number, outcome?: string}} [filter]
   * @returns {number} calls matching every given field
   */
  callCount(filter = {}) {
    return this.calls.filter((call) => Object.entries(filter).every(([key, value]) => call[key] === value)).length;
  }

  #takeFailure(globalIndex, pass) {
    const rule = this.failures.find((r) => r.globalIndex === globalIndex && r.remaining > 0 && (!r.pass || r.pass === pass));
    if (!rule) return null;
    rule.remaining -= 1;
    return rule.kind;
  }
}

/**
 * Parses CLI failure specs like "2:3:rate_limit" (split 2 fails 3 times) or
 * "2:1:timeout:extract" (only calls of the "extract" pass).
 *
 * @param {string[]} specs
 * @returns {FailureRule[]}
 * @throws {Error} on malformed specs
 */
export function parseFailureSpecs(specs = []) {
  return specs.map((spec) => {
    const [index, times, kind, pass, ...rest] = spec.split(':');
    if (!/^\d+$/.test(index) || !/^\d+$/.test(times) || !(kind in FAILURE_KINDS) || rest.length || (pass !== undefined && !/^[a-z-]+$/.test(pass))) {
      throw new Error(`Invalid failure spec "${spec}". Use <splitIndex>:<times>:<${Object.keys(FAILURE_KINDS).join('|')}>[:<pass>]`);
    }
    return { globalIndex: Number(index), times: Number(times), kind, ...(pass && { pass }) };
  });
}
