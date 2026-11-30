import { readFileSync } from 'node:fs';
import { NotFoundError, ValidationError } from '../shared/errors.js';
import { usdToMicros } from '../shared/money.js';
import { formatProblems, validateCatalog } from './catalogValidator.js';

/**
 * @typedef {object} Provider
 * @property {string} key
 * @property {string} name
 * @property {string} status "active" | "disabled"
 * @property {number} budgetMicros starting budget in micro-dollars
 */

/**
 * @typedef {object} Model
 * @property {string} key
 * @property {string} provider provider key
 * @property {string} displayName
 * @property {number} contextSize total context window in tokens
 * @property {number} maxOutputTokens
 * @property {number} inputMicrosPerMTok input price in micros per 1M tokens
 * @property {number} outputMicrosPerMTok output price in micros per 1M tokens
 * @property {string} status "active" | "retired"
 * @property {string} promptTemplate default prompt template name
 */

/**
 * Reads a catalog JSON file.
 *
 * @param {string|URL} path
 * @returns {object} raw catalog
 */
export function loadCatalogFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * Read-only view over providers and models defined in configuration.
 */
export class ModelCatalog {
  /**
   * @param {{providers: object[], models: object[]}} raw catalog as found in config/catalog.json
   * @throws {ValidationError} when the catalog is inconsistent
   */
  constructor(raw) {
    const errors = validateCatalog(raw).filter((p) => p.level === 'error');
    if (errors.length) {
      throw new ValidationError(`Invalid model catalog:
${formatProblems(errors)}`, { problems: errors });
    }
    /** @type {Map<string, Provider>} */
    this.providers = new Map(raw.providers.map((p) => [p.key, normalizeProvider(p)]));
    /** @type {Map<string, Model>} */
    this.models = new Map(raw.models.map((m) => [m.key, normalizeModel(m)]));
    for (const model of this.models.values()) {
      if (!this.providers.has(model.provider)) {
        throw new ValidationError(`Model ${model.key} references unknown provider ${model.provider}`);
      }
    }
  }

  /** @returns {Provider[]} */
  listProviders() {
    return [...this.providers.values()];
  }

  /**
   * @param {string} key
   * @returns {Provider}
   * @throws {NotFoundError}
   */
  getProvider(key) {
    const provider = this.providers.get(key);
    if (!provider) throw new NotFoundError('Provider', key);
    return provider;
  }

  /**
   * @param {{status?: string}} [filter]
   * @returns {Model[]}
   */
  listModels({ status } = {}) {
    return [...this.models.values()].filter((m) => !status || m.status === status);
  }

  /**
   * @param {string} key
   * @returns {Model}
   * @throws {NotFoundError}
   */
  getModel(key) {
    const model = this.models.get(key);
    if (!model) throw new NotFoundError('Model', key);
    return model;
  }

  /**
   * Returns a model that can take new work.
   *
   * @param {string} key
   * @returns {Model}
   * @throws {ValidationError} when the model or its provider is not active
   */
  requireActiveModel(key) {
    const model = this.getModel(key);
    if (model.status !== 'active' || this.getProvider(model.provider).status !== 'active') {
      throw new ValidationError(`Model ${key} is not available`, { modelKey: key });
    }
    return model;
  }
}

function normalizeProvider(raw) {
  requireFields(raw, ['key', 'name', 'status', 'budgetUsd'], 'provider');
  return { key: raw.key, name: raw.name, status: raw.status, budgetMicros: usdToMicros(raw.budgetUsd) };
}

function normalizeModel(raw) {
  requireFields(raw, ['key', 'provider', 'contextSize', 'maxOutputTokens', 'inputUsdPerMTok', 'outputUsdPerMTok', 'status'], 'model');
  if (!Number.isInteger(raw.contextSize) || !Number.isInteger(raw.maxOutputTokens) || raw.maxOutputTokens >= raw.contextSize) {
    throw new ValidationError(`Model ${raw.key} has invalid token limits`);
  }
  return {
    key: raw.key,
    provider: raw.provider,
    displayName: raw.displayName ?? raw.key,
    contextSize: raw.contextSize,
    maxOutputTokens: raw.maxOutputTokens,
    inputMicrosPerMTok: usdToMicros(raw.inputUsdPerMTok),
    outputMicrosPerMTok: usdToMicros(raw.outputUsdPerMTok),
    status: raw.status,
    promptTemplate: raw.promptTemplate ?? 'beta-reader-v1',
  };
}

function requireFields(raw, fields, kind) {
  const missing = fields.filter((field) => raw[field] === undefined);
  if (missing.length) throw new ValidationError(`Catalog ${kind} ${raw.key ?? '?'} is missing: ${missing.join(', ')}`);
}
