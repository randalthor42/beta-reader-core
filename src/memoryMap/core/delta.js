import { ProviderError } from '../../shared/errors.js';
import { capWords } from './text.js';
import { emptyMap, isObject, sanitizeField, sanitizeSection } from './map.js';

/**
 * Turns untrusted extraction output into a clean delta. Anything that does
 * not fit the schema is dropped and listed in `warnings`; output that is not
 * a JSON object at all is a retryable `malformed_response`.
 *
 * Rules (memory-map-module.md §4):
 * - unknown sections, kinds and fields are dropped;
 * - IDs must match their kind's prefix and the `<prefix>:lowercase-words` shape;
 * - enums, numbers and score ranges are checked; text is cut to its word cap;
 * - every note is stamped with the current chapter, whatever the model wrote;
 * - `ch` is ignored: code computes presence;
 * - at most `maxCoreEntities` entities may be rated 5 in one delta (the rest become 4).
 *
 * @param {object} schema compiled schema
 * @param {{defaultImportance: number, maxCoreEntities: number}} limits config.delta
 * @param {string|object} raw model output (text, with or without code fences) or an object
 * @param {{chapter: number, split: number, part?: number, parts?: number}} context where the passage sits
 * @returns {{delta: object, warnings: string[]}}
 * @throws {ProviderError} kind "malformed_response" (retryable)
 */
export function parseDelta(schema, limits, raw, { chapter, split, parts = 1 }) {
  const data = typeof raw === 'string' ? parseJson(raw) : raw;
  if (!isObject(data)) throw malformed('Delta must be a JSON object');

  const warnings = [];
  const delta = emptyMap(schema);
  delta.span = [chapter, chapter];
  delta.splits = [split, split];

  const sections = new Set(['core', 'voice', 'chapter', 'rels', ...schema.kinds.map((k) => k.name)]);
  const unknown = Object.keys(data).filter((key) => !sections.has(key));
  if (unknown.length) warnings.push(`ignored unknown section(s) ${unknown.join(', ')}`);

  let core = 0;
  for (const kind of schema.kinds) {
    const section = data[kind.name];
    if (section === undefined || section === null) continue;
    if (!isObject(section)) {
      warnings.push(`${kind.name}: ignored, must be an object keyed by ID`);
      continue;
    }
    for (const [id, value] of Object.entries(section)) {
      if (schema.kindOf(id) !== kind) {
        warnings.push(`${kind.name}: dropped "${capWords(id, 6)}", not a ${kind.label} ID (${kind.prefix}:lowercase-words)`);
        continue;
      }
      if (!isObject(value)) {
        warnings.push(`${id}: dropped, must be an object`);
        continue;
      }
      const entity = sanitizeEntity(schema, kind, id, value, chapter, warnings);
      if (kind.fields.includes('imp')) {
        entity.imp ??= limits.defaultImportance;
        if (entity.imp === 5 && ++core > limits.maxCoreEntities) {
          entity.imp = 4;
          warnings.push(`${id}: importance lowered to 4, at most ${limits.maxCoreEntities} entities may be rated 5 in one delta`);
        }
      }
      entity.ch = [chapter, chapter, 1];
      delta[kind.name][id] = entity;
    }
  }

  const record = sanitizeSection(schema, schema.chapter, data.chapter, chapter, 'chapter', warnings);
  if (parts > 1) record.parts = parts;
  delta.chs[String(chapter)] = record;
  delta.core = sanitizeSection(schema, schema.core, data.core, chapter, 'core', warnings);
  delta.voice = sanitizeSection(schema, schema.voice, data.voice, chapter, 'voice', warnings);
  delta.rels = sanitizeRels(schema, data.rels, chapter, warnings);
  return { delta, warnings };
}

function sanitizeEntity(schema, kind, id, value, chapter, warnings) {
  const entity = {};
  const ignored = Object.keys(value).filter((key) => key !== 'same' && key !== 'ch' && !kind.fields.includes(key));
  if (ignored.length) warnings.push(`${id}: ignored field(s) ${ignored.join(', ')}`);
  for (const name of kind.fields) {
    if (name === 'ch' || value[name] === undefined || value[name] === null) continue;
    const result = sanitizeField(schema, schema.fields[name], value[name], chapter);
    if (result.value === undefined) warnings.push(`${id}.${name}: dropped, ${result.problem}`);
    else entity[name] = result.value;
  }
  if (value.same !== undefined) {
    const same = (Array.isArray(value.same) ? value.same : [value.same]).filter((other) => other !== id && schema.kindOf(other) === kind);
    if (same.length) entity.same = [...new Set(same)];
    else warnings.push(`${id}.same: dropped, must list other ${kind.label} IDs`);
  }
  return entity;
}

function sanitizeRels(schema, value, chapter, warnings) {
  const out = {};
  if (value === undefined || value === null) return out;
  if (!isObject(value)) {
    warnings.push('rels: ignored, must be an object keyed by "idA|idB"');
    return out;
  }
  for (const [key, note] of Object.entries(value)) {
    const ids = key.split('|');
    if (ids.length !== 2 || ids[0] === ids[1] || !ids.every((id) => schema.kindOf(id))) {
      warnings.push(`rels: dropped "${capWords(key, 6)}", keys are two different IDs joined by "|"`);
      continue;
    }
    const result = sanitizeField(schema, { type: 'note', words: schema.rels.words }, note, chapter);
    if (result.value === undefined) warnings.push(`rels.${key}: dropped, ${result.problem}`);
    else out[[...ids].sort().join('|')] = result.value;
  }
  return out;
}

function parseJson(text) {
  const cleaned = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    throw malformed('Delta is not valid JSON');
  }
}

function malformed(message) {
  return new ProviderError('malformed_response', message, { retryable: true });
}
