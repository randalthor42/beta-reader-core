import { capWords, textKey } from './text.js';

/**
 * The map shape and the field sanitisers shared by delta parsing and map
 * validation. A map and a delta have the same shape: a delta is a map that
 * covers one split.
 *
 * Map keys: v, span [firstChapter, lastChapter], splits [firstSplit, lastSplit],
 * scoreKeys, core, voice, one object per kind (keyed by ID), rels, chs
 * (keyed by chapter number) and moved (absorbed ID → surviving ID).
 */

/** Keys that are bookkeeping for merging and never shown to a model. */
export const STORED_ONLY_KEYS = Object.freeze(['splits', 'moved']);

/**
 * @param {object} schema compiled schema
 * @returns {object} a map covering nothing
 */
export function emptyMap(schema) {
  return {
    v: schema.version,
    span: null,
    splits: null,
    scoreKeys: [...schema.scoreKeys],
    core: {},
    voice: {},
    ...Object.fromEntries(schema.kinds.map((kind) => [kind.name, {}])),
    rels: {},
    chs: {},
    moved: {},
  };
}

/**
 * Cleans one field value from untrusted input according to its descriptor.
 * Notes are stamped with `chapter`: everything in a delta was learned there.
 *
 * @param {object} schema compiled schema
 * @param {object} field field descriptor ({type, words, max, values, range, keep})
 * @param {unknown} value
 * @param {number} chapter
 * @returns {{value?: unknown, problem?: string}} `value` undefined means "drop the field"
 */
export function sanitizeField(schema, field, value, chapter) {
  switch (field.type) {
    case 'text': {
      const text = capWords(value, field.words);
      return text ? { value: text } : { problem: 'must be non-empty text' };
    }
    case 'texts': {
      const list = (Array.isArray(value) ? value : [value]).map((v) => capWords(v, field.words)).filter(Boolean);
      const unique = dedupe(list, textKey).slice(0, field.max);
      return unique.length ? { value: unique } : { problem: 'must be a list of text' };
    }
    case 'enum': {
      const match = typeof value === 'string' ? field.values.find((v) => v.toLowerCase() === value.trim().toLowerCase()) : undefined;
      return match ? { value: match } : { problem: `must be one of ${field.values.join(', ')}` };
    }
    case 'int': {
      const number = typeof value === 'string' ? Number(value) : value;
      if (typeof number !== 'number' || !Number.isFinite(number)) return { problem: `must be a number from ${field.range[0]} to ${field.range[1]}` };
      return { value: Math.min(field.range[1], Math.max(field.range[0], Math.round(number))) };
    }
    case 'note': {
      const text = capWords(noteText(value), field.words);
      return text ? { value: [chapter, text] } : { problem: 'must be text or [chapter, text]' };
    }
    case 'notes': {
      const list = (Array.isArray(value) && !isNote(value) ? value : [value]).map((v) => capWords(noteText(v), field.words)).filter(Boolean);
      const keep = field.keep[0] + field.keep[1];
      const unique = dedupe(list, textKey).slice(-keep).map((text) => [chapter, text]);
      return unique.length ? { value: unique } : { problem: 'must be a list of text or [chapter, text]' };
    }
    case 'refs': {
      const list = (Array.isArray(value) ? value : [value]).filter((id) => schema.kindOf(id));
      const unique = [...new Set(list)].slice(0, field.max);
      return unique.length ? { value: unique } : { problem: 'must be a list of IDs' };
    }
    case 'ref':
      return schema.kindOf(value) ? { value } : { problem: 'must be an ID' };
    case 'scores':
      return sanitizeScores(schema, value);
    default:
      return { problem: `has unsupported type ${field.type}` };
  }
}

/**
 * Cleans a section (chapter, core, voice) field by field.
 *
 * @param {object} schema
 * @param {Record<string, object>} spec section descriptor
 * @param {unknown} value
 * @param {number} chapter
 * @param {string} where label for warnings
 * @param {string[]} warnings collects what was dropped
 * @returns {object}
 */
export function sanitizeSection(schema, spec, value, chapter, where, warnings) {
  const out = {};
  if (value === undefined) return out;
  if (!isObject(value)) {
    warnings.push(`${where}: ignored, must be an object`);
    return out;
  }
  const unknown = Object.keys(value).filter((key) => !spec[key]);
  if (unknown.length) warnings.push(`${where}: ignored unknown field(s) ${unknown.join(', ')}`);
  for (const [name, field] of Object.entries(spec)) {
    if (value[name] === undefined || value[name] === null) continue;
    const result = sanitizeField(schema, field, value[name], chapter);
    if (result.value === undefined) warnings.push(`${where}.${name}: dropped, ${result.problem}`);
    else out[name] = result.value;
  }
  return out;
}

/**
 * @param {object} schema
 * @param {unknown} value an array in scoreKeys order, or an object keyed by score name
 * @returns {{value?: (number|null)[], problem?: string}}
 */
export function sanitizeScores(schema, value) {
  const [min, max] = schema.scoreRange;
  const raw = Array.isArray(value) ? value : isObject(value) ? schema.scoreKeys.map((key) => value[key]) : null;
  if (!raw) return { problem: 'must be a list of scores or an object keyed by score name' };
  const scores = schema.scoreKeys.map((_, i) => {
    const n = typeof raw[i] === 'string' ? Number(raw[i]) : raw[i];
    return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : null;
  });
  return scores.some((s) => s !== null) ? { value: scores } : { problem: `must hold numbers from ${min} to ${max}` };
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNote(value) {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'number' && typeof value[1] === 'string';
}

function noteText(value) {
  if (typeof value === 'string') return value;
  if (isNote(value)) return value[1];
  if (isObject(value) && typeof value.text === 'string') return value.text;
  return '';
}

function dedupe(list, key) {
  const seen = new Set();
  return list.filter((item) => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
