/**
 * Compiles the schema section of the memory map config into lookups the
 * other core functions use. Nothing in the core names a field or a kind
 * directly: everything comes from here.
 */

/**
 * @typedef {object} Kind
 * @property {string} name collection name in the map, e.g. "cast"
 * @property {string} prefix ID prefix, e.g. "c"
 * @property {string} label human label, e.g. "character"
 * @property {boolean} named whether names identify it (aka, name-based matching)
 * @property {string[]} fields field names, in output order
 * @property {boolean} resolvable has a status field
 */

/**
 * @param {object} config validated memory map config
 * @returns {object} compiled schema
 */
export function compileSchema(config) {
  const source = config.schema;
  /** @type {Kind[]} */
  const kinds = Object.entries(source.kinds).map(([name, kind]) => ({
    name, prefix: kind.prefix, label: kind.label, named: kind.named, fields: [...kind.fields], resolvable: kind.fields.includes('status'),
  }));
  const byPrefix = new Map(kinds.map((k) => [k.prefix, k]));
  const idPattern = new RegExp(`^([a-z]):([a-z0-9]+(?:-[a-z0-9]+)*)$`);
  return {
    version: source.version,
    scoreKeys: [...source.scoreKeys],
    scoreRange: [...source.scoreRange],
    resolvedStatus: source.resolvedStatus,
    maxIdLength: source.maxIdLength,
    kinds,
    kind: (name) => kinds.find((k) => k.name === name) ?? null,
    fields: source.fields,
    chapter: source.chapter,
    core: source.core,
    voice: source.voice,
    rels: source.rels,
    legend: source.legend,

    /**
     * @param {unknown} id
     * @returns {Kind|null} the kind an ID belongs to, or null when the ID is not valid
     */
    kindOf(id) {
      if (typeof id !== 'string') return null;
      const match = id.match(idPattern);
      if (!match || match[2].length > source.maxIdLength) return null;
      return byPrefix.get(match[1]) ?? null;
    },
  };
}

/**
 * "c:isolde-father" → "isolde father": what an ID spells.
 *
 * @param {string} id
 * @returns {string}
 */
export function idWords(id) {
  return id.slice(id.indexOf(':') + 1).split('-').join(' ');
}
