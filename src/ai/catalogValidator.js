import { TEMPLATES } from './prompts/templates.js';

const PROVIDER_STATUSES = ['active', 'disabled'];
const MODEL_STATUSES = ['active', 'retired'];
const KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const USD_PATTERN = /^\d+(\.\d{1,6})?$/;
const MIN_CONTEXT = 512;

/**
 * @typedef {object} CatalogProblem
 * @property {string} path where the problem is, e.g. "models[2].contextSize"
 * @property {string} message
 * @property {'error'|'warning'} level errors make the catalog unusable; warnings are suspicious but allowed
 */

/**
 * Checks a raw catalog (as found in config/catalog.json) and reports every
 * problem at once, instead of stopping at the first one. Used by
 * ModelCatalog and by `beta-reader check-config`.
 *
 * @param {unknown} raw
 * @param {{templates?: Record<string, unknown>}} [options] known prompt templates
 * @returns {CatalogProblem[]}
 */
export function validateCatalog(raw, { templates = TEMPLATES } = {}) {
  const problems = [];
  const error = (path, message) => problems.push({ path, message, level: 'error' });
  const warning = (path, message) => problems.push({ path, message, level: 'warning' });

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    error('$', 'Catalog must be a JSON object with "providers" and "models" arrays');
    return problems;
  }
  if (!Array.isArray(raw.providers)) error('providers', 'Must be an array');
  if (!Array.isArray(raw.models)) error('models', 'Must be an array');
  if (problems.length) return problems;

  const providerKeys = new Set();
  raw.providers.forEach((provider, i) => {
    const at = `providers[${i}]`;
    if (!isObject(provider)) return error(at, 'Must be an object');
    checkKey(provider.key, `${at}.key`, providerKeys, 'provider', error);
    if (typeof provider.name !== 'string' || !provider.name.trim()) error(`${at}.name`, 'Must be a non-empty string');
    if (!PROVIDER_STATUSES.includes(provider.status)) error(`${at}.status`, `Must be one of: ${PROVIDER_STATUSES.join(', ')}`);
    checkUsd(provider.budgetUsd, `${at}.budgetUsd`, error);
    if (USD_PATTERN.test(String(provider.budgetUsd ?? '')) && Number(provider.budgetUsd) === 0) {
      warning(`${at}.budgetUsd`, 'Budget is zero: no run can be started for this provider');
    }
    return undefined;
  });

  const modelKeys = new Set();
  const activeByProvider = new Map();
  raw.models.forEach((model, i) => {
    const at = `models[${i}]`;
    if (!isObject(model)) return error(at, 'Must be an object');
    checkKey(model.key, `${at}.key`, modelKeys, 'model', error);
    if (typeof model.provider !== 'string' || !providerKeys.has(model.provider)) {
      error(`${at}.provider`, `Unknown provider "${model.provider}"`);
    }
    if (!MODEL_STATUSES.includes(model.status)) error(`${at}.status`, `Must be one of: ${MODEL_STATUSES.join(', ')}`);
    if (!Number.isInteger(model.contextSize) || model.contextSize < MIN_CONTEXT) {
      error(`${at}.contextSize`, `Must be a whole number of at least ${MIN_CONTEXT} tokens`);
    }
    if (!Number.isInteger(model.maxOutputTokens) || model.maxOutputTokens < 1) {
      error(`${at}.maxOutputTokens`, 'Must be a positive whole number');
    } else if (Number.isInteger(model.contextSize) && model.maxOutputTokens >= model.contextSize) {
      error(`${at}.maxOutputTokens`, `Must be smaller than contextSize (${model.contextSize})`);
    } else if (Number.isInteger(model.contextSize) && model.maxOutputTokens > model.contextSize / 2) {
      warning(`${at}.maxOutputTokens`, 'Uses more than half the context window, leaving little room for passages');
    }
    checkUsd(model.inputUsdPerMTok, `${at}.inputUsdPerMTok`, error);
    checkUsd(model.outputUsdPerMTok, `${at}.outputUsdPerMTok`, error);
    if (USD_PATTERN.test(String(model.inputUsdPerMTok ?? '')) && USD_PATTERN.test(String(model.outputUsdPerMTok ?? ''))
      && Number(model.outputUsdPerMTok) < Number(model.inputUsdPerMTok)) {
      warning(`${at}.outputUsdPerMTok`, 'Output is cheaper than input, which is unusual; check the prices');
    }
    if (model.promptTemplate !== undefined && !Object.hasOwn(templates, model.promptTemplate)) {
      error(`${at}.promptTemplate`, `Unknown template "${model.promptTemplate}". Known: ${Object.keys(templates).join(', ')}`);
    }
    if (model.displayName !== undefined && (typeof model.displayName !== 'string' || !model.displayName.trim())) {
      error(`${at}.displayName`, 'Must be a non-empty string when given');
    }
    if (model.status === 'active' && typeof model.provider === 'string') {
      activeByProvider.set(model.provider, (activeByProvider.get(model.provider) ?? 0) + 1);
    }
    return undefined;
  });

  raw.providers.forEach((provider, i) => {
    if (isObject(provider) && provider.status === 'active' && !activeByProvider.get(provider.key)) {
      warning(`providers[${i}]`, `Active provider "${provider.key}" has no active models`);
    }
  });
  if (!raw.models.some((m) => isObject(m) && m.status === 'active')) warning('models', 'No active models: nothing can be run');
  return problems;
}

/**
 * Human-readable list of problems, one per line.
 *
 * @param {CatalogProblem[]} problems
 * @returns {string}
 */
export function formatProblems(problems) {
  return problems.map((p) => `${p.level === 'error' ? 'error  ' : 'warning'} ${p.path}: ${p.message}`).join('\n');
}

function checkKey(key, path, seen, kind, error) {
  if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
    error(path, `${kind} key must be 1-40 lower-case letters, digits or dashes`);
    return;
  }
  if (seen.has(key)) error(path, `Duplicate ${kind} key "${key}"`);
  seen.add(key);
}

function checkUsd(value, path, error) {
  if (value === undefined || value === null) {
    error(path, 'Is required');
  } else if (typeof value === 'number') {
    error(path, `Write dollar amounts as strings (e.g. "${value}") so they are not rounded as floats`);
  } else if (!USD_PATTERN.test(String(value))) {
    error(path, `"${value}" is not a dollar amount with at most 6 decimals`);
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
