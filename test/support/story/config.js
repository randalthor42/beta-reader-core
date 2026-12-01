import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Loads and validates the story generator's configuration: option defaults
 * and every tuning value (probabilities, book fractions, importance levels,
 * event order, prose rhythm, CLI defaults). The values live in
 * config/story-generator.config.json; this module only knows their shape.
 *
 * What the code implements (option names, numbering styles, event types,
 * continuity error kinds) is declared here, because configuration can choose
 * among those but cannot add new ones.
 */

/** The bundled configuration file. */
export const DEFAULT_CONFIG_PATH = fileURLToPath(new URL('../../../config/story-generator.config.json', import.meta.url));
/** Relative paths in the configuration resolve against the project root. */
export const PROJECT_ROOT = dirname(dirname(DEFAULT_CONFIG_PATH));

/** Options generateStory() accepts; `defaults` must give each a value. */
export const OPTION_NAMES = Object.freeze(['seed', 'kit', 'chapters', 'wordsPerChapter', 'oversizedChapters', 'oversizeFactor', 'cast', 'places', 'groups',
  'lore', 'motifs', 'subplots', 'unresolvedSubplots', 'plants', 'plantGap', 'reveals', 'deaths', 'nameCollisions', 'sharedNames', 'relationships',
  'arcs', 'continuityErrors', 'povCharacters', 'scenesPerChapter', 'numbering', 'chapterTitles', 'tableOfContents', 'openEnding']);
/** Chapter heading numbering styles the generator can write. */
export const NUMBERING_STYLES = Object.freeze(['digits', 'words', 'roman', 'none']);
/** Event types the planner creates and the prose writer renders. */
export const EVENT_TYPES = Object.freeze(['introduceCharacter', 'loreStated', 'group', 'plant', 'thread', 'recall', 'dialogue', 'relationship', 'arc',
  'motif', 'loreRecalled', 'payoff', 'death', 'reveal']);
/** Continuity errors the planner knows how to inject. */
export const CONTINUITY_ERROR_KINDS = Object.freeze(['dead-character-returns', 'changed-detail']);
/** Thread types with dedicated behaviour; subplot types must be different. */
export const RESERVED_THREAD_TYPES = Object.freeze(['main', 'identity', 'setup']);
/** Upload formats the CLI can write (kept in sync with formats.js by a test). */
export const FORMAT_NAMES = Object.freeze(['txt', 'md', 'html', 'rtf', 'docx', 'odt', 'epub']);

// Value kinds used by the shape below.
const is = {
  string: (v) => (typeof v === 'string' && v.trim() !== '') || 'a non-empty string',
  chance: (v) => (typeof v === 'number' && v >= 0 && v <= 1) || 'a probability from 0 to 1',
  fraction: (v) => (typeof v === 'number' && v > 0 && v <= 1) || 'a fraction of the book, above 0 and at most 1',
  importance: (v) => (Number.isInteger(v) && v >= 1 && v <= 5) || 'an importance from 1 to 5',
  count: (v) => (Number.isInteger(v) && v >= 0) || 'a whole number >= 0',
  positive: (v) => (Number.isInteger(v) && v >= 1) || 'a whole number >= 1',
  range: (v) => (Array.isArray(v) && v.length === 2 && v.every((x) => Number.isInteger(x) && x >= 0) && v[0] <= v[1]) || 'a [min, max] pair of whole numbers with min <= max',
  importanceRange: (v) => (Array.isArray(v) && v.length === 2 && v.every((x) => is.importance(x) === true) && v[0] <= v[1]) || 'a [min, max] pair of importances',
  importanceList: (v) => (Array.isArray(v) && v.length > 0 && v.every((x) => is.importance(x) === true)) || 'a non-empty list of importances',
  stringList: (v) => (Array.isArray(v) && v.length > 0 && v.every((x) => is.string(x) === true) && new Set(v).size === v.length) || 'a non-empty list of distinct strings',
  oneOf: (values) => (v) => values.includes(v) || `one of: ${values.join(', ')}`,
  anyOf: (values) => (v) => (Array.isArray(v) && v.length > 0 && v.every((x) => values.includes(x)) && new Set(v).size === v.length) || `a non-empty list of distinct values from: ${values.join(', ')}`,
};

/** Expected shape of the configuration. Leaves are value kinds; objects nest. */
const SHAPE = {
  version: (v) => v === 1 || 'must be 1',
  description: is.string,
  kits: { directory: is.string },
  defaults: null, // checked by checkOptions()
  cli: { outputDirectory: is.string, format: is.oneOf(FORMAT_NAMES), apiUrl: (v) => (typeof v === 'string' && /^https?:\/\/[^\s/]+/.test(v)) || 'an http(s) URL' },
  ids: { maxSlugLength: (v) => (Number.isInteger(v) && v >= 8) || 'a whole number >= 8' },
  cast: {
    importanceTiers: { major: is.fraction, supporting: is.fraction, minor: is.fraction },
    introducedBy: { major: is.fraction, supporting: is.fraction, other: is.fraction },
    presenceChance: { 1: is.chance, 2: is.chance, 3: is.chance, 4: is.chance, 5: is.chance },
    povMinImportance: is.importance,
    actorMinImportance: is.importance,
    actorChance: is.chance,
  },
  places: { homeImportance: is.importance, topImportance: is.importance, introducedBy: is.fraction },
  motifs: { leading: is.count, leadingImportance: is.importance, otherImportance: is.importance, echoesPerChapter: is.range },
  groups: { importance: is.importance, introducedBy: is.fraction, extraMentions: is.count },
  lore: { importance: is.importance, recalls: is.count },
  plants: { defaultGap: is.fraction, minimumGap: is.positive, majorGap: is.fraction, majorImportance: is.importance, minorImportance: is.importance },
  reveals: { importance: is.importanceRange, window: is.fraction },
  deaths: { maxImportance: is.importance, earliest: is.fraction },
  nameCollisions: { minImportance: is.importance },
  threads: {
    main: { importance: is.importance, developingChance: is.chance, developingEvery: is.positive, partnerMinImportance: is.importance },
    identity: { importance: is.importance, developingChance: is.chance },
    setup: { importance: is.importance },
    subplots: { types: is.stringList, importanceChoices: is.importanceList, minImportance: is.importance, developingChance: is.chance, maxLength: is.fraction },
    recallChance: is.chance,
  },
  relationships: { minImportance: is.importance, changes: is.range },
  arcs: { minImportance: is.importance, beats: is.range },
  dialogue: { maxExchangesPerChapter: is.positive },
  continuityErrors: { kinds: is.anyOf(CONTINUITY_ERROR_KINDS) },
  chapters: { eventOrder: (v) => (Array.isArray(v) && v.length === EVENT_TYPES.length && EVENT_TYPES.every((t) => v.includes(t))) || `every event type exactly once: ${EVENT_TYPES.join(', ')}` },
  prose: {
    fillerSentencesPerParagraph: (v) => (is.range(v) === true && v[0] >= 1) || 'a [min, max] pair with min >= 1',
    fillerAfterEventChance: is.chance,
    revisitPlaceChance: is.chance,
    quoteFirstChance: is.chance,
    dialogueBeatChance: is.chance,
  },
};

let bundled = null;

/**
 * Returns the configuration: the bundled file, optionally with overrides
 * deep-merged on top (objects merge, arrays and values replace).
 *
 * @param {string|object} [override] path to a JSON file, or an object, with some or all keys
 * @returns {object} validated configuration; `kits.directory` is absolute
 * @throws {Error} listing every problem
 */
export function loadStoryConfig(override) {
  bundled ??= readJson(DEFAULT_CONFIG_PATH);
  let config = bundled;
  if (override !== undefined) {
    const extra = typeof override === 'string' ? readJson(override) : override;
    if (!isObject(extra)) throw new Error('Story config override must be an object or a path to a JSON file');
    config = merge(bundled, extra);
  }
  const problems = validateStoryConfig(config);
  if (problems.length) throw new Error(`Invalid story generator config:\n- ${problems.join('\n- ')}`);
  const directory = config.kits.directory;
  return { ...config, kits: { ...config.kits, directory: isAbsolute(directory) ? directory : resolve(PROJECT_ROOT, directory) } };
}

/**
 * @param {object} config complete configuration
 * @returns {string[]} problems with a path each, empty when valid
 */
export function validateStoryConfig(config) {
  const problems = [];
  walk(SHAPE, config, '', problems);
  if (problems.length) return problems;

  problems.push(...checkOptions(config.defaults, 'defaults.'));
  const missing = OPTION_NAMES.filter((name) => !(name in config.defaults));
  if (missing.length) problems.push(`defaults: missing ${missing.join(', ')}`);

  const { major, supporting, minor } = config.cast.importanceTiers;
  if (!(major <= supporting && supporting <= minor)) problems.push('cast.importanceTiers: major <= supporting <= minor');
  const reserved = config.threads.subplots.types.filter((t) => RESERVED_THREAD_TYPES.includes(t));
  if (reserved.length) problems.push(`threads.subplots.types: ${reserved.join(', ')} ${reserved.length > 1 ? 'are' : 'is'} reserved`);
  if (config.places.topImportance > config.places.homeImportance) problems.push('places.topImportance: cannot exceed homeImportance');
  return problems;
}

/**
 * Checks generator option values (names and ranges), whether they come from
 * the config's defaults or from a caller.
 *
 * @param {object} options
 * @param {string} [prefix] prepended to each problem path
 * @returns {string[]}
 */
export function checkOptions(options, prefix = '') {
  const problems = [];
  const add = (key, message) => problems.push(`${prefix}${key}: ${message}`);
  const unknown = Object.keys(options).filter((key) => !OPTION_NAMES.includes(key));
  if (unknown.length) problems.push(`${prefix ? `${prefix.slice(0, -1)}: unknown` : 'Unknown story option(s):'} ${unknown.join(', ')}`);
  const int = (key, min) => { if (key in options && (!Number.isInteger(options[key]) || options[key] < min)) add(key, `must be an integer >= ${min}`); };
  int('chapters', 1);
  for (const key of ['oversizedChapters', 'groups', 'lore', 'subplots', 'unresolvedSubplots', 'plants', 'reveals', 'deaths', 'nameCollisions', 'sharedNames', 'relationships', 'continuityErrors', 'motifs']) int(key, 0);
  int('cast', 2);
  int('places', 1);
  int('povCharacters', 1);
  if (options.plantGap !== null && options.plantGap !== undefined) int('plantGap', 1);
  const pair = (key, min) => {
    if (!(key in options)) return;
    const value = typeof options[key] === 'number' ? [options[key], options[key]] : options[key];
    const [lo, hi] = Array.isArray(value) ? value : [];
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi < lo) add(key, `must be [min, max] integers with ${min} <= min <= max`);
  };
  pair('wordsPerChapter', 20);
  pair('scenesPerChapter', 1);
  if ('oversizeFactor' in options && !(options.oversizeFactor >= 1)) add('oversizeFactor', 'must be >= 1');
  if ('numbering' in options && !NUMBERING_STYLES.includes(options.numbering)) add('numbering', `must be one of ${NUMBERING_STYLES.join(', ')}`);
  for (const key of ['arcs', 'chapterTitles', 'tableOfContents', 'openEnding']) if (key in options && typeof options[key] !== 'boolean') add(key, 'must be true or false');
  if ('kit' in options && !(typeof options.kit === 'string' || isObject(options.kit))) add('kit', 'must be a kit name, a path or a kit object');
  if ('seed' in options && !['number', 'string'].includes(typeof options.seed)) add('seed', 'must be a number or a string');
  if (options.unresolvedSubplots > options.subplots) add('unresolvedSubplots', 'cannot exceed subplots');
  if (options.motifs < options.nameCollisions) add('motifs', 'must be at least nameCollisions (each collision name is a motif word)');
  if (options.deaths && options.chapters < 2) add('deaths', 'need at least 2 chapters');
  if (options.numbering === 'none' && options.chapterTitles === false) add('numbering', '"none" needs chapterTitles');
  return problems;
}

/**
 * A fraction of a count, rounded to 6 decimals so float noise (90 × 0.7 =
 * 62.99999999999999) does not change floor/ceil results.
 *
 * @param {number} count
 * @param {number} fraction
 * @returns {number}
 */
export function portion(count, fraction) {
  return Number((count * fraction).toFixed(6));
}

function walk(shape, value, path, problems) {
  if (!isObject(value)) {
    problems.push(`${path || 'config'}: must be an object`);
    return;
  }
  for (const key of Object.keys(value)) if (!(key in shape)) problems.push(`${path}${key}: unknown key`);
  for (const [key, rule] of Object.entries(shape)) {
    const at = `${path}${key}`;
    if (!(key in value)) {
      problems.push(`${at}: missing`);
    } else if (rule === null) {
      if (!isObject(value[key])) problems.push(`${at}: must be an object`);
    } else if (typeof rule === 'function') {
      const result = rule(value[key]);
      if (result !== true) problems.push(`${at}: must be ${result}`);
    } else {
      walk(rule, value[key], `${at}.`, problems);
    }
  }
}

function merge(base, extra) {
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) out[key] = isObject(value) && isObject(base[key]) ? merge(base[key], value) : value;
  return out;
}

function readJson(path) {
  if (!existsSync(path)) throw new Error(`Story config not found: ${path}`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`Story config ${path} is not valid JSON: ${error.message}`);
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
