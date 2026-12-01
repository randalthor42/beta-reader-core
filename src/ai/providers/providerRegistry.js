import { NotFoundError } from '../../shared/errors.js';

/**
 * @typedef {object} CompletionRequest
 * @property {import('../modelCatalog.js').Model} model
 * @property {import('../prompts/promptBuilder.js').Prompt} prompt
 * @property {number} [maxOutputTokens] cap for this call's output, below the model's own limit; providers must honour it
 * @property {{runId?: string, splitId?: string, globalIndex?: number, attempt?: number, pass?: string}} [meta] context for logs and test hooks
 */

/**
 * @typedef {object} CompletionResult
 * @property {string} text raw model output
 * @property {{inputTokens: number, outputTokens: number}} usage billed usage
 */

/**
 * Every provider client implements this. Errors must be ProviderError with
 * `retryable` set correctly so the job runner can decide whether to retry.
 *
 * @typedef {object} AiProvider
 * @property {string} key provider key from the catalog
 * @property {(request: CompletionRequest) => Promise<CompletionResult>} complete
 */

/**
 * Looks up provider clients by catalog provider key.
 */
export class ProviderRegistry {
  /** @param {AiProvider[]} [providers] */
  constructor(providers = []) {
    /** @type {Map<string, AiProvider>} */
    this.providers = new Map();
    providers.forEach((provider) => this.register(provider));
  }

  /** @param {AiProvider} provider */
  register(provider) {
    this.providers.set(provider.key, provider);
  }

  /** @returns {AiProvider[]} every registered client */
  all() {
    return [...this.providers.values()];
  }

  /**
   * @param {string} key
   * @returns {AiProvider}
   * @throws {NotFoundError}
   */
  get(key) {
    const provider = this.providers.get(key);
    if (!provider) throw new NotFoundError('Provider client', key);
    return provider;
  }
}
