import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { ProviderError } from '../../shared/errors.js';
import { estimateTokens } from '../../shared/text.js';
import { extractContent } from '../prompts/promptBuilder.js';

/**
 * Stable key for a passage, used to look up recorded responses.
 *
 * @param {string} text passage text
 * @returns {string} 16 hex characters
 */
export function contentHash(text) {
  return createHash('sha256').update(text.trim()).digest('hex').slice(0, 16);
}

/**
 * Replays recorded responses keyed by passage hash. Lets reviewers see
 * realistic model output without network access or API keys.
 *
 * Recordings are per task: review responses use the bare passage hash (the
 * original fixture format); other tasks use "<task>:<hash>". A prompt for a
 * task without a recording goes to the fallback, never to another task's answer.
 *
 * @implements {import('./providerRegistry.js').AiProvider}
 */
export class ReplayProvider {
  /**
   * @param {{key?: string, fixtures?: {responses: Record<string, {text: string, usage?: object}>}, fallback?: import('./providerRegistry.js').AiProvider|null}} [options]
   */
  constructor({ key = 'replay', fixtures = { responses: {} }, fallback = null } = {}) {
    this.key = key;
    this.responses = fixtures.responses ?? {};
    this.fallback = fallback;
    this.hits = 0;
    this.misses = 0;
  }

  /**
   * @param {string} path fixtures JSON file; a missing file means no fixtures
   * @param {object} [options] same as the constructor, without `fixtures`
   * @returns {ReplayProvider}
   */
  static fromFile(path, options = {}) {
    const fixtures = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { responses: {} };
    return new ReplayProvider({ ...options, fixtures });
  }

  /**
   * @param {import('./providerRegistry.js').CompletionRequest} request
   * @returns {Promise<import('./providerRegistry.js').CompletionResult>}
   */
  async complete(request) {
    const hash = contentHash(extractContent(request.prompt.user));
    const recorded = this.responses[request.prompt.task === 'review' ? hash : `${request.prompt.task}:${hash}`];
    if (recorded) {
      this.hits += 1;
      return {
        text: recorded.text,
        usage: recorded.usage ?? { inputTokens: request.prompt.inputTokens, outputTokens: estimateTokens(recorded.text) },
      };
    }
    this.misses += 1;
    if (this.fallback) return this.fallback.complete(request);
    throw new ProviderError('bad_request', 'No recorded response for this passage', { retryable: false });
  }
}
