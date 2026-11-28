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
    /** @type {{task: string, globalIndex: number|undefined, outcome: string}[]} every call received, in order */
    this.calls = [];
  }

  /**
   * @param {import('./providerRegistry.js').CompletionRequest} request
   * @returns {Promise<import('./providerRegistry.js').CompletionResult>}
   */
  async complete({ model, prompt, meta = {} }) {
    const call = { task: prompt.task, globalIndex: meta.globalIndex, outcome: 'ok' };
    this.calls.push(call);
    await sleep(this.latencyMs);

    const failure = this.#takeFailure(meta.globalIndex);
    if (failure && failure !== 'malformed') {
      call.outcome = failure;
      throw new ProviderError(failure, `Simulated ${failure} for split ${meta.globalIndex}`, { retryable: FAILURE_KINDS[failure] });
    }
    if (prompt.task !== 'review') {
      call.outcome = 'bad_request';
      throw new ProviderError('bad_request', `Mock provider does not support task "${prompt.task}"`, { retryable: false });
    }

    const text = failure === 'malformed'
      ? 'I am sorry, I could not format that as JSON.'
      : JSON.stringify(analyzeText(extractContent(prompt.user)));
    if (failure) call.outcome = failure;
    return { text, usage: { inputTokens: prompt.inputTokens, outputTokens: Math.min(model.maxOutputTokens, estimateTokens(text)) } };
  }

  /**
   * @param {{task?: string, globalIndex?: number, outcome?: string}} [filter]
   * @returns {number} calls matching every given field
   */
  callCount(filter = {}) {
    return this.calls.filter((call) => Object.entries(filter).every(([key, value]) => call[key] === value)).length;
  }

  #takeFailure(globalIndex) {
    const rule = this.failures.find((r) => r.globalIndex === globalIndex && r.remaining > 0);
    if (!rule) return null;
    rule.remaining -= 1;
    return rule.kind;
  }
}

/**
 * Parses CLI failure specs like "2:3:rate_limit" (split 2 fails 3 times).
 *
 * @param {string[]} specs
 * @returns {FailureRule[]}
 * @throws {Error} on malformed specs
 */
export function parseFailureSpecs(specs = []) {
  return specs.map((spec) => {
    const [index, times, kind] = spec.split(':');
    if (!/^\d+$/.test(index) || !/^\d+$/.test(times) || !(kind in FAILURE_KINDS)) {
      throw new Error(`Invalid failure spec "${spec}". Use <splitIndex>:<times>:<${Object.keys(FAILURE_KINDS).join('|')}>`);
    }
    return { globalIndex: Number(index), times: Number(times), kind };
  });
}
