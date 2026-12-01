import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { OPTION_NAMES } from '../story/config.js';

/** The bundled simulate configuration. */
export const DEFAULT_SIMULATE_CONFIG_PATH = fileURLToPath(new URL('../../../config/simulate.config.json', import.meta.url));

/** Extractors a simulation can use for the mock provider's "extract" task. */
export const EXTRACTORS = Object.freeze(['oracle', 'heuristic']);
/** Run outcomes a simulation can expect. */
export const OUTCOMES = Object.freeze(['completed', 'failed']);
/** Most stories one simulation may generate. */
export const MAX_STORIES = 50;
const FORMATS = ['txt', 'md', 'html', 'rtf', 'docx', 'odt', 'epub'];
const REPORT_FORMATS = ['json', 'md', 'html', 'csv', 'txt'];

/**
 * Loads config/simulate.config.json, optionally deep-merged with overrides.
 *
 * @param {string|object} [override]
 * @returns {object}
 * @throws {Error} listing every problem
 */
export function loadSimulateConfig(override) {
  let config = readJson(DEFAULT_SIMULATE_CONFIG_PATH);
  if (override !== undefined) config = merge(config, typeof override === 'string' ? readJson(override) : override);
  const problems = validateSimulateConfig(config);
  if (problems.length) throw new Error(`Invalid simulate config:\n- ${problems.join('\n- ')}`);
  return config;
}

/**
 * @param {object} config
 * @returns {string[]} every problem, with its path
 */
export function validateSimulateConfig(config) {
  const problems = [];
  const at = (path, message) => problems.push(`${path}: ${message}`);
  const d = config?.defaults ?? {};
  const whole = (v, min) => Number.isInteger(v) && v >= min;
  if (config?.version !== 1) at('version', 'must be 1');
  for (const key of ['model', 'strategy']) if (typeof d[key] !== 'string' || !d[key]) at(`defaults.${key}`, 'must be a non-empty string');
  if (!EXTRACTORS.includes(d.extractor)) at('defaults.extractor', `must be one of ${EXTRACTORS.join(', ')}`);
  if (!FORMATS.includes(d.format)) at('defaults.format', `must be one of ${FORMATS.join(', ')}`);
  if (!OUTCOMES.includes(d.expect)) at('defaults.expect', `must be one of ${OUTCOMES.join(', ')}`);
  if (!(whole(d.stories, 1) && d.stories <= MAX_STORIES)) at('defaults.stories', `must be a whole number from 1 to ${MAX_STORIES}`);
  if (!whole(d.latencyMs, 0)) at('defaults.latencyMs', 'must be a whole number >= 0');
  if (!(typeof d.extractLatencyRatio === 'number' && d.extractLatencyRatio >= 0)) at('defaults.extractLatencyRatio', 'must be a number >= 0 (extraction latency = latency × ratio)');
  if (!whole(d.retryDelayMs, 0)) at('defaults.retryDelayMs', 'must be a whole number >= 0');
  if (!whole(d.pollMs, 1)) at('defaults.pollMs', 'must be a whole number >= 1');
  if (!whole(d.timeoutSeconds, 1)) at('defaults.timeoutSeconds', 'must be a whole number >= 1');
  if (typeof config?.server?.host !== 'string' || !config.server.host) at('server.host', 'must be a host name or address');
  if (!(whole(config?.server?.port, 0) && config.server.port <= 65535)) at('server.port', 'must be 0 (any free port) to 65535');
  const formats = config?.checks?.reportFormats;
  if (!Array.isArray(formats) || !formats.length || !formats.every((f) => REPORT_FORMATS.includes(f))) at('checks.reportFormats', `must list formats from ${REPORT_FORMATS.join(', ')}`);
  if (!whole(config?.checks?.dormantViewBudget, 1)) at('checks.dormantViewBudget', 'must be a whole number >= 1');
  const variations = config?.variations;
  if (!Array.isArray(variations) || !variations.length) at('variations', 'must list at least one story variation');
  else {
    variations.forEach((v, i) => {
      if (typeof v?.label !== 'string' || !v.label) at(`variations[${i}].label`, 'must be a non-empty string');
      if (!v?.story || typeof v.story !== 'object' || Array.isArray(v.story)) at(`variations[${i}].story`, 'must be an object of story options');
      else {
        for (const key of Object.keys(v.story)) {
          if (key === 'seed') at(`variations[${i}].story.seed`, 'is set per story (base seed + story number)');
          else if (!OPTION_NAMES.includes(key)) at(`variations[${i}].story.${key}`, 'is not a story option');
        }
      }
    });
  }
  return problems;
}

function readJson(path) {
  if (!existsSync(path)) throw new Error(`Simulate config not found: ${path}`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

function merge(base, extra) {
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    const nested = value && typeof value === 'object' && !Array.isArray(value) && base[key] && typeof base[key] === 'object' && !Array.isArray(base[key]);
    out[key] = nested ? merge(base[key], value) : value;
  }
  return out;
}

/**
 * The stories of a simulation: story n (from 0) takes variation n (cycling),
 * then the options given on the command line (they win), and seed
 * `baseSeed + n`, so every story differs and every run is reproducible.
 *
 * @param {{count: number, variations: {label: string, story: object}[], explicit: object, baseSeed: number}} input
 * @returns {{number: number, label: string, options: object}[]} `number` counts from 1
 */
export function planStories({ count, variations, explicit, baseSeed }) {
  const { seed = baseSeed, ...given } = explicit;
  return Array.from({ length: count }, (_, n) => {
    const variation = variations[n % variations.length];
    return { number: n + 1, label: variation.label, options: { ...variation.story, ...given, seed: seed + n } };
  });
}
