import { parseDelta } from './delta.js';
import { buildLegend } from './legend.js';
import { emptyMap, STORED_ONLY_KEYS } from './map.js';
import { fold, merge } from './merge.js';
import { compileSchema } from './schema.js';
import { summarize } from './summary.js';
import { estimateTokens } from './tokens.js';
import { validateMap } from './validate.js';
import { buildView } from './view.js';

/**
 * The memory map core: pure functions over maps, configured by the memory
 * map config (see ../config.js). No I/O, no store, no providers, no clock.
 *
 * @param {object} config validated memory map config (loadMemoryMapConfig())
 */
export function createMemoryMap(config) {
  const schema = compileSchema(config);
  const legend = buildLegend(schema);
  return {
    config,
    schema,
    /** @returns {object} a map covering nothing */
    empty: () => emptyMap(schema),
    /**
     * @param {string|object} raw extraction output
     * @param {{chapter: number, split: number, part?: number, parts?: number}} context
     * @returns {{delta: object, warnings: string[]}}
     */
    parseDelta: (raw, context) => parseDelta(schema, config.delta, raw, context),
    /** @returns {object} base with incoming folded in */
    merge: (base, incoming) => merge(schema, base, incoming),
    /** @returns {object} the deltas folded in split order */
    fold: (deltas) => fold(schema, deltas),
    /** @returns {{view: object, tokens: number, tiers: object}} */
    view: (map, { budgetTokens }) => buildView(schema, config.view, map, { budgetTokens }),
    /** @returns {string} */
    legend: () => legend,
    /** @returns {{characters: object, places: object, recentEvents: string[]}} */
    summarize: (map) => summarize(schema, config.summary, map),
    estimateTokens,
    /** @returns {string[]} */
    validate: (map) => validateMap(schema, map),
    /** @returns {object} the map without bookkeeping keys, as shown over the API */
    publicMap: (map) => Object.fromEntries(Object.entries(map).filter(([key]) => !STORED_ONLY_KEYS.includes(key))),
  };
}
