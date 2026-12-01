import { existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateLogConfig } from '../log/config.js';
import { ValidationError } from '../shared/errors.js';

/**
 * The main configuration of the app: config/app.config.json. Each key of
 * `components` configures one component, and each component brings its own
 * validator (registered in COMPONENTS below).
 *
 *   { "version": 1, "components": { "log": { ... } } }
 *
 * An override (a path or an object, or the APP_CONFIG environment variable
 * naming a file) is deep-merged over the bundled file: objects merge, arrays
 * and values replace.
 */

/** The bundled main configuration. */
export const DEFAULT_APP_CONFIG_PATH = fileURLToPath(new URL('../../config/app.config.json', import.meta.url));
/** Relative paths in the configuration resolve against the project root. */
export const PROJECT_ROOT = dirname(dirname(DEFAULT_APP_CONFIG_PATH));

/** Component name → validator returning problems with their paths. */
export const COMPONENTS = Object.freeze({
  log: validateLogConfig,
});

/**
 * @param {string|object} [override] path to a JSON file, or an object
 * @returns {object} validated configuration
 * @throws {ValidationError} listing every problem
 */
export function loadAppConfig(override = process.env.APP_CONFIG || undefined) {
  let config = readJson(DEFAULT_APP_CONFIG_PATH);
  if (override !== undefined) config = merge(config, typeof override === 'string' ? readJson(override) : override);
  const problems = validateAppConfig(config);
  if (problems.length) throw new ValidationError(`Invalid app config:\n- ${problems.join('\n- ')}`, { problems });
  return config;
}

/**
 * @param {object} config
 * @returns {string[]} every problem with its path
 */
export function validateAppConfig(config) {
  if (!isObject(config)) return ['config: must be an object'];
  const problems = [];
  if (config.version !== 1) problems.push('version: must be 1');
  for (const key of Object.keys(config)) if (!['version', 'description', 'components'].includes(key)) problems.push(`${key}: unknown key`);
  if (!isObject(config.components)) return [...problems, 'components: must be an object'];
  for (const name of Object.keys(config.components)) {
    if (!COMPONENTS[name]) problems.push(`components.${name}: unknown component (known: ${Object.keys(COMPONENTS).join(', ')})`);
  }
  for (const [name, validate] of Object.entries(COMPONENTS)) {
    if (!(name in config.components)) problems.push(`components.${name}: missing`);
    else problems.push(...validate(config.components[name], `components.${name}`));
  }
  return problems;
}

function readJson(path) {
  if (!existsSync(path)) throw new ValidationError(`App config not found: ${path}`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new ValidationError(`App config ${path} is not valid JSON: ${error.message}`);
  }
}

function merge(base, extra) {
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) out[key] = isObject(value) && isObject(base[key]) ? merge(base[key], value) : value;
  return out;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
