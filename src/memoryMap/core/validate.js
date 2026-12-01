import { isObject } from './map.js';

/**
 * Structural check of a map: known sections and kinds, IDs that belong to
 * their kind, known fields, well-formed presence tuples and chapter keys.
 *
 * @param {object} schema compiled schema
 * @param {object} map
 * @returns {string[]} problems, empty when the map is well formed
 */
export function validateMap(schema, map) {
  const problems = [];
  if (!isObject(map)) return ['map: must be an object'];
  if (map.v !== schema.version) problems.push(`v: expected ${schema.version}, got ${map.v}`);
  const known = new Set(['v', 'span', 'splits', 'scoreKeys', 'core', 'voice', 'rels', 'chs', 'moved', ...schema.kinds.map((k) => k.name)]);
  for (const key of Object.keys(map)) if (!known.has(key)) problems.push(`${key}: unknown section`);
  for (const kind of schema.kinds) {
    for (const [id, entity] of Object.entries(map[kind.name] ?? {})) {
      if (schema.kindOf(id) !== kind) problems.push(`${kind.name}.${id}: not a ${kind.label} ID`);
      for (const field of Object.keys(entity)) if (!kind.fields.includes(field)) problems.push(`${kind.name}.${id}.${field}: not a ${kind.label} field`);
      const ch = entity.ch;
      if (!(Array.isArray(ch) && ch.length === 3 && ch.every(Number.isInteger) && ch[0] <= ch[1] && ch[2] >= 1 && ch[2] <= ch[1] - ch[0] + 1)) {
        problems.push(`${kind.name}.${id}.ch: must be [first, last, present] with first <= last and 1 <= present <= last - first + 1`);
      }
    }
  }
  for (const key of Object.keys(map.chs ?? {})) if (!/^\d+$/.test(key)) problems.push(`chs.${key}: chapter keys are numbers`);
  for (const [from, to] of Object.entries(map.moved ?? {})) if (map.moved[to]) problems.push(`moved.${from}: points to ${to}, which has itself moved`);
  return problems;
}
