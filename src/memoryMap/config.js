import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ValidationError } from '../shared/errors.js';

/**
 * Loads and validates config/memory-map.config.json: the map schema (kinds,
 * fields, merge rules, enums, legend), delta limits, the prompt view, the
 * test memory budget and the two-pass strategy defaults.
 *
 * Overrides (a path or an object) are deep-merged over the bundled file:
 * objects merge, arrays and values replace.
 */

/** The bundled configuration file. */
export const DEFAULT_MEMORY_MAP_CONFIG_PATH = fileURLToPath(new URL('../../config/memory-map.config.json', import.meta.url));

/** Field types and the merge rules each may use. */
export const FIELD_TYPES = Object.freeze({
  text: ['latest'],
  texts: ['union'],
  enum: ['latest'],
  int: ['max', 'latest'],
  span: ['span'],
  note: ['stamped'],
  notes: ['notes'],
  refs: ['union'],
});
/** Field types allowed in the chapter, core and voice sections. */
export const SECTION_TYPES = Object.freeze(['text', 'texts', 'enum', 'int', 'ref', 'refs', 'scores']);
/** Fields every kind needs: identity, ranking and presence. */
export const REQUIRED_FIELDS = Object.freeze(['name', 'imp', 'ch']);

let bundled = null;

/**
 * @param {string|object} [override] path to a JSON file, or an object, with some or all keys
 * @returns {object} validated configuration
 * @throws {ValidationError} listing every problem
 */
export function loadMemoryMapConfig(override) {
  bundled ??= readJson(DEFAULT_MEMORY_MAP_CONFIG_PATH);
  let config = bundled;
  if (override !== undefined) {
    const extra = typeof override === 'string' ? readJson(override) : override;
    if (!isObject(extra)) throw new ValidationError('Memory map config override must be an object or a path to a JSON file');
    config = merge(bundled, extra);
  }
  const problems = validateMemoryMapConfig(config);
  if (problems.length) throw new ValidationError(`Invalid memory map config:\n- ${problems.join('\n- ')}`, { problems });
  return structuredClone(config);
}

/**
 * @param {object} config
 * @returns {string[]} every problem, with its path; empty when valid
 */
export function validateMemoryMapConfig(config) {
  const problems = [];
  const at = (path, message) => problems.push(`${path}: ${message}`);
  const positive = (v) => Number.isInteger(v) && v >= 1;
  const fraction = (v) => typeof v === 'number' && v > 0 && v <= 1;
  const text = (v) => typeof v === 'string' && v.trim() !== '';
  if (!isObject(config)) return ['config: must be an object'];
  if (config.version !== 1) at('version', 'must be 1');

  const schema = config.schema;
  if (!isObject(schema)) return [...problems, 'schema: must be an object'];
  if (!positive(schema.version)) at('schema.version', 'must be a whole number >= 1');
  if (!Array.isArray(schema.scoreKeys) || !schema.scoreKeys.length || !schema.scoreKeys.every(text) || new Set(schema.scoreKeys).size !== schema.scoreKeys.length) {
    at('schema.scoreKeys', 'must be a non-empty list of distinct names');
  }
  if (!isRange(schema.scoreRange)) at('schema.scoreRange', 'must be [min, max] whole numbers with min < max');
  if (!text(schema.resolvedStatus)) at('schema.resolvedStatus', 'must be a status name');
  if (!positive(schema.maxIdLength)) at('schema.maxIdLength', 'must be a whole number >= 1');

  const fields = isObject(schema.fields) ? schema.fields : {};
  if (!isObject(schema.fields)) at('schema.fields', 'must be an object');
  for (const [name, field] of Object.entries(fields)) {
    const path = `schema.fields.${name}`;
    if (!FIELD_TYPES[field?.type]) { at(path, `type must be one of ${Object.keys(FIELD_TYPES).join(', ')}`); continue; }
    if (!FIELD_TYPES[field.type].includes(field.merge)) at(`${path}.merge`, `a ${field.type} field merges with ${FIELD_TYPES[field.type].join(' or ')}`);
    checkParams(field, path, at);
    if (field.legend !== undefined && !text(field.legend)) at(`${path}.legend`, 'must be a non-empty string');
  }

  const kinds = isObject(schema.kinds) ? schema.kinds : {};
  if (!isObject(schema.kinds) || !Object.keys(kinds).length) at('schema.kinds', 'must define at least one kind');
  const prefixes = new Map();
  for (const [name, kind] of Object.entries(kinds)) {
    const path = `schema.kinds.${name}`;
    if (!/^[a-z][a-zA-Z]*$/.test(name)) at(path, 'kind names are letters, starting lower case');
    if (!/^[a-z]$/.test(kind?.prefix ?? '')) at(`${path}.prefix`, 'must be one lower-case letter');
    else if (prefixes.has(kind.prefix)) at(`${path}.prefix`, `"${kind.prefix}" is already used by ${prefixes.get(kind.prefix)}`);
    else prefixes.set(kind.prefix, name);
    if (!text(kind?.label)) at(`${path}.label`, 'must be a non-empty string');
    if (typeof kind?.named !== 'boolean') at(`${path}.named`, 'must be true or false');
    if (!Array.isArray(kind?.fields)) { at(`${path}.fields`, 'must be a list of field names'); continue; }
    for (const field of kind.fields) if (!fields[field]) at(`${path}.fields`, `unknown field "${field}"`);
    for (const field of REQUIRED_FIELDS) if (!kind.fields.includes(field)) at(`${path}.fields`, `must include "${field}"`);
    if (kind.fields.includes('status') && !fields.status?.values?.includes(schema.resolvedStatus)) {
      at('schema.fields.status.values', `must include the resolved status "${schema.resolvedStatus}"`);
    }
  }

  for (const section of ['chapter', 'core', 'voice']) {
    const spec = schema[section];
    if (!isObject(spec)) { at(`schema.${section}`, 'must be an object'); continue; }
    for (const [name, field] of Object.entries(spec)) {
      const path = `schema.${section}.${name}`;
      if (!SECTION_TYPES.includes(field?.type)) at(path, `type must be one of ${SECTION_TYPES.join(', ')}`);
      else checkParams(field, path, at);
    }
  }
  if (!positive(schema.rels?.words)) at('schema.rels.words', 'must be a whole number >= 1');
  const legend = schema.legend;
  if (!text(legend?.intro)) at('schema.legend.intro', 'must be a non-empty string');
  if (!text(legend?.ids) || !legend.ids.includes('{kinds}')) at('schema.legend.ids', 'must be a string containing "{kinds}"');
  if (!Array.isArray(legend?.sections) || !legend.sections.every(text)) at('schema.legend.sections', 'must be a list of strings');

  const { delta = {}, view = {}, budget = {}, strategy = {}, summary = {} } = config;
  if (!(Number.isInteger(delta.defaultImportance) && delta.defaultImportance >= 1 && delta.defaultImportance <= 5)) at('delta.defaultImportance', 'must be 1 to 5');
  if (!(Number.isInteger(delta.maxCoreEntities) && delta.maxCoreEntities >= 0)) at('delta.maxCoreEntities', 'must be a whole number >= 0');
  if (!positive(delta.maxOutputTokens)) at('delta.maxOutputTokens', 'must be a whole number >= 1');

  if (!kinds[summary.characters]) at('summary.characters', 'must name a kind');
  if (!kinds[summary.places]) at('summary.places', 'must name a kind');
  if (!(Number.isInteger(summary.recentEvents) && summary.recentEvents >= 0)) at('summary.recentEvents', 'must be a whole number >= 0');

  if (!(Number.isInteger(view.recentChapters) && view.recentChapters >= 0)) at('view.recentChapters', 'must be a whole number >= 0');
  if (!(Number.isInteger(view.olderChapters) && view.olderChapters >= 0)) at('view.olderChapters', 'must be a whole number >= 0');
  if (!fraction(view.timelineShare)) at('view.timelineShare', 'must be above 0 and at most 1');
  const tiers = view.tiers ?? {};
  if (!(fraction(tiers.full) && fraction(tiers.stub) && fraction(tiers.index) && tiers.full <= tiers.stub && tiers.stub <= tiers.index)) {
    at('view.tiers', 'must be fractions with full <= stub <= index');
  }
  if (!Array.isArray(view.stubFields) || !view.stubFields.every((f) => fields[f])) at('view.stubFields', 'must be a list of known fields');
  if (!Array.isArray(view.stubLastNote) || !view.stubLastNote.every((f) => fields[f]?.type === 'notes')) at('view.stubLastNote', 'must be a list of notes fields');
  if (!positive(view.indexWords)) at('view.indexWords', 'must be a whole number >= 1');
  for (const key of ['importance', 'planted', 'resolved', 'recency', 'presence', 'recent']) {
    if (typeof view.rank?.[key] !== 'number') at(`view.rank.${key}`, 'must be a number');
  }
  for (const key of ['planted', 'dormant']) {
    const rule = view[key];
    if (!Array.isArray(rule?.kinds) || !rule.kinds.every((k) => kinds[k])) at(`view.${key}.kinds`, 'must be a list of known kinds');
    if (!(Number.isInteger(rule?.minImportance) && rule.minImportance >= 1 && rule.minImportance <= 5)) at(`view.${key}.minImportance`, 'must be 1 to 5');
  }
  if (!fraction(view.dormant?.gap)) at('view.dormant.gap', 'must be above 0 and at most 1');
  if (!positive(view.dormant?.minGap)) at('view.dormant.minGap', 'must be a whole number >= 1');
  if (!positive(view.dormant?.max)) at('view.dormant.max', 'must be a whole number >= 1');

  if (!positive(config.report?.listSize)) at('report.listSize', 'must be a whole number >= 1');
  if (!positive(budget.memoryTokens)) at('budget.memoryTokens', 'must be a whole number >= 1');
  if (!fraction(budget.maxShareOfAvailable)) at('budget.maxShareOfAvailable', 'must be above 0 and at most 1');
  if (!positive(budget.minimumTokens)) at('budget.minimumTokens', 'must be a whole number >= 1');

  if (!positive(strategy.maxConcurrency)) at('strategy.maxConcurrency', 'must be a whole number >= 1');
  if (!(positive(strategy.concurrency) && strategy.concurrency <= strategy.maxConcurrency)) at('strategy.concurrency', 'must be 1 to maxConcurrency');
  return problems;
}

function checkParams(field, path, at) {
  const positive = (v) => Number.isInteger(v) && v >= 1;
  if (['text', 'texts', 'note', 'notes'].includes(field.type) && !positive(field.words)) at(`${path}.words`, 'must be a whole number >= 1');
  if (['texts', 'refs'].includes(field.type) && !positive(field.max)) at(`${path}.max`, 'must be a whole number >= 1');
  if (field.type === 'enum' && !(Array.isArray(field.values) && field.values.length && field.values.every((v) => typeof v === 'string' && v))) at(`${path}.values`, 'must be a non-empty list of strings');
  if (field.type === 'int' && !isRange(field.range)) at(`${path}.range`, 'must be [min, max] whole numbers with min < max');
  if (field.type === 'notes' && !(Array.isArray(field.keep) && field.keep.length === 2 && field.keep.every((n) => Number.isInteger(n) && n >= 0) && field.keep[0] + field.keep[1] >= 1)) {
    at(`${path}.keep`, 'must be [first, last] counts to keep');
  }
}

function isRange(value) {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isInteger) && value[0] < value[1];
}

function merge(base, extra) {
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) out[key] = isObject(value) && isObject(base[key]) ? merge(base[key], value) : value;
  return out;
}

function readJson(path) {
  if (!existsSync(path)) throw new ValidationError(`Memory map config not found: ${path}`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new ValidationError(`Memory map config ${path} is not valid JSON: ${error.message}`);
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
