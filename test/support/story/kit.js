import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RESERVED_THREAD_TYPES, loadStoryConfig } from './config.js';

/**
 * A story kit holds every word the generator may write: names, places,
 * items, rules, sentence templates, dialogue and titles. The generator
 * itself contains no story text, so a new genre or language is a new kit
 * file, not a code change. See kits/*.json for complete examples.
 *
 * Templates use `{slot}` or `{slot.field}` placeholders. Which slots a
 * template may use depends on where it sits in the kit (see SLOTS), and
 * validateKit() rejects anything else so kit mistakes fail fast.
 */

/** Fields available on character slots (`{a.role}`, `{pov.possessive}`...). */
export const CHARACTER_FIELDS = ['subject', 'object', 'possessive', 'reflexive', 'role', 'trait'];
/** Fields available on other entity slots. */
export const ENTITY_FIELDS = { place: ['type', 'feature'], item: ['detail'] };
const CHARACTER_SLOTS = new Set(['a', 'b', 'pov']);

/** Slots allowed in each template location. A `*` key applies to every child list. */
export const SLOTS = {
  aliases: ['colour', 'trait'],
  groups: ['family', 'place'],
  'lore.rule': ['place'],
  'threads.questions.*': ['a', 'b', 'place', 'item', 'group', 'alias'],
  'threads.beats.*': ['pov', 'a', 'question', 'place'],
  'threads.recall': ['pov', 'question'],
  'templates.opening': ['pov', 'place', 'time', 'weather', 'smell'],
  'templates.introduceCharacter': ['a', 'pov', 'place'],
  'templates.introduceStranger': ['a', 'pov', 'place'],
  'templates.introducePlace': ['place', 'pov'],
  'templates.revisitPlace': ['place', 'pov'],
  'templates.plant': ['a', 'item', 'place'],
  'templates.payoff': ['a', 'item', 'place'],
  'templates.reveal': ['alias', 'name', 'pov'],
  'templates.death': ['a', 'place'],
  'templates.loreStated': ['pov', 'lore', 'rule', 'place'],
  'templates.loreRecalled': ['pov', 'lore', 'place'],
  'templates.group': ['a', 'group'],
  'templates.motif': ['motif', 'pov', 'place'],
  'templates.filler': ['pov', 'place', 'time', 'weather', 'sound', 'smell', 'sight'],
  'relationships.*': ['a', 'b'],
  arcs: ['a'],
  'dialogue.lines.*': ['a', 'b', 'place'],
  'dialogue.tags.*': ['a', 'b'],
  'dialogue.beats': ['a', 'b'],
  'titles.book': ['motif', 'place'],
  'titles.chapter.item': ['item'],
  'titles.chapter.character': ['a'],
  'titles.chapter.place': ['place'],
  'titles.chapter.death': [],
  'titles.chapter.reveal': [],
  'titles.chapter.default': [],
};

/** Thread statuses the planner writes beats for. */
export const THREAD_STATUSES = ['hinted', 'open', 'developing', 'resolved'];
/** Dialogue intents and tag kinds the prose writer uses. */
export const DIALOGUE_INTENTS = ['greeting', 'question', 'warning', 'confession', 'plan'];
export const TAG_KINDS = ['statement', 'question', 'exclamation'];
/** Plain word lists the prose writer draws from. */
export const VOCABULARY_KEYS = ['time', 'weather', 'sound', 'smell', 'sight'];

const PLACEHOLDER = /\{(\w+)(?:\.(\w+))?\}/g;

/**
 * @param {object} [config] loaded configuration (defaults to the bundled one)
 * @returns {string[]} names of the kits in the configured kits directory
 */
export function listKits(config = loadStoryConfig()) {
  return readdirSync(config.kits.directory).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
}

/**
 * Loads and validates a kit.
 *
 * @param {string|object} kit kit name (from the configured kits directory), path to a kit JSON file, or a kit object
 * @param {object} [config] loaded configuration (defaults to the bundled one)
 * @returns {object} the validated kit
 * @throws {Error} listing every problem found
 */
export function loadKit(kit, config = loadStoryConfig()) {
  let value = kit;
  if (typeof kit === 'string') {
    const path = existsSync(kit) ? kit : join(config.kits.directory, `${kit}.json`);
    if (!existsSync(path)) throw new Error(`Unknown story kit "${kit}". Kits in ${config.kits.directory}: ${listKits(config).join(', ')}`);
    value = JSON.parse(readFileSync(path, 'utf8'));
  }
  const problems = validateKit(value, config);
  if (problems.length) throw new Error(`Invalid story kit "${value?.name ?? '?'}":\n- ${problems.join('\n- ')}`);
  return value;
}

/**
 * Thread question types a kit must provide: the reserved ones plus the
 * configured subplot types.
 *
 * @param {object} [config]
 * @returns {string[]}
 */
export function requiredThreadTypes(config = loadStoryConfig()) {
  return [...RESERVED_THREAD_TYPES, ...config.threads.subplots.types];
}

/**
 * Checks a kit's shape, its template slots and the rules the generator's
 * ground truth depends on.
 *
 * @param {object} kit
 * @param {object} [config] loaded configuration (defaults to the bundled one)
 * @returns {string[]} problems, empty when the kit is valid
 */
export function validateKit(kit, config = loadStoryConfig()) {
  const problems = [];
  const need = (path, check, message) => {
    if (!check(get(kit, path))) problems.push(`${path}: ${message}`);
  };
  const list = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x.trim());
  const object = (v) => v && typeof v === 'object' && !Array.isArray(v);

  if (!object(kit)) return ['kit must be an object'];
  need('name', (v) => typeof v === 'string' && /^[a-z0-9-]+$/.test(v), 'lowercase letters, digits and hyphens');
  need('language', (v) => typeof v === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/.test(v), 'a language tag such as "en" or "pt-BR"');
  need('quotes', (v) => Array.isArray(v) && v.length === 2 && v.every((q) => typeof q === 'string' && q), 'an [open, close] pair');
  need('sceneBreak', (v) => typeof v === 'string' && v.trim(), 'required');
  need('headings.chapterLabel', (v) => typeof v === 'string' && v.trim(), 'required');
  need('headings.contentsLabel', (v) => typeof v === 'string' && v.trim(), 'required');
  need('headings.numberWords', list, 'a non-empty list of words');
  need('headings.lowercaseInTitles', (v) => Array.isArray(v), 'a list (may be empty)');
  need('headings.articles', (v) => Array.isArray(v), 'a list of leading articles dropped from IDs (may be empty)');
  need('pronouns', (v) => object(v) && Object.keys(v).length > 0, 'at least one pronoun set');
  for (const [key, set] of Object.entries(kit.pronouns ?? {})) {
    for (const field of ['subject', 'object', 'possessive', 'reflexive']) {
      if (typeof set?.[field] !== 'string' || !set[field]) problems.push(`pronouns.${key}.${field}: required`);
    }
    if (!list(kit.names?.given?.[key])) problems.push(`names.given.${key}: a non-empty list of names for pronoun set "${key}"`);
  }
  need('names.family', list, 'a non-empty list');
  need('roles', list, 'a non-empty list');
  need('traits', list, 'a non-empty list');
  need('colours', list, 'a non-empty list');
  need('aliases', list, 'a non-empty list');
  need('places.prefixes', list, 'a non-empty list');
  need('places.suffixes', list, 'a non-empty list');
  need('places.types', (v) => Array.isArray(v) && v.length > 0 && v.every((t) => typeof t?.type === 'string' && list(t.features)), 'a list of {type, features[]}');
  need('items.materials', list, 'a non-empty list');
  need('items.nouns', list, 'a non-empty list');
  need('items.details', (v) => list(v) && v.length >= 2, 'at least two details');
  need('groups', list, 'a non-empty list');
  need('lore', (v) => Array.isArray(v) && v.length > 0 && v.every((l) => typeof l?.name === 'string' && typeof l?.rule === 'string'), 'a list of {name, rule}');
  need('motifs.words', list, 'a non-empty list');
  need('motifs.nameable', (v) => Array.isArray(v) && v.every((w) => kit.motifs?.words?.includes(w)), 'must be a subset of motifs.words');
  need('relationships', (v) => object(v) && Object.keys(v).length >= 2 && Object.values(v).every(list), 'at least two states, each a list of templates');
  need('arcs', list, 'a non-empty list');
  for (const type of requiredThreadTypes(config)) need(`threads.questions.${type}`, list, 'a non-empty list');
  for (const status of THREAD_STATUSES) need(`threads.beats.${status}`, list, 'a non-empty list');
  for (const key of Object.keys(SLOTS).filter((k) => k.startsWith('templates.'))) need(key, list, 'a non-empty list');
  for (const intent of DIALOGUE_INTENTS) need(`dialogue.lines.${intent}`, list, 'a non-empty list');
  for (const kind of TAG_KINDS) need(`dialogue.tags.${kind}`, list, 'a non-empty list');
  need('dialogue.beats', list, 'a non-empty list');
  need('dialogue.exchanges', (v) => Array.isArray(v) && v.length > 0 && v.every((shape) => Array.isArray(shape) && shape.length >= 2 && shape.every((intent) => DIALOGUE_INTENTS.includes(intent))),
    `a list of intent sequences (2+ of: ${DIALOGUE_INTENTS.join(', ')})`);
  need('threads.recall', list, 'a non-empty list');
  need('titles.book', list, 'a non-empty list');
  for (const key of ['item', 'character', 'place', 'death', 'reveal', 'default']) need(`titles.chapter.${key}`, list, 'a non-empty list');
  for (const key of VOCABULARY_KEYS) need(`vocabulary.${key}`, list, 'a non-empty list');
  if (problems.length) return problems;

  // Placeholders: only the slots each location allows, and only known fields.
  for (const [path, allowed] of Object.entries(SLOTS)) {
    const entries = path.endsWith('.*') ? Object.entries(get(kit, path.slice(0, -2)) ?? {}) : [[null, get(kit, path)]];
    for (const [child, value] of entries) {
      const where = child ? `${path.slice(0, -2)}.${child}` : path;
      const templates = path === 'lore.rule' ? kit.lore.map((l) => l.rule) : value;
      for (const template of templates) {
        for (const [, slot, field] of template.matchAll(PLACEHOLDER)) {
          if (!allowed.includes(slot)) problems.push(`${where}: "{${slot}}" is not allowed here (allowed: ${allowed.join(', ') || 'none'}) in "${template}"`);
          else if (field && !fieldAllowed(slot, field)) problems.push(`${where}: unknown field "{${slot}.${field}}" in "${template}"`);
        }
        if (/^\{motif\}/.test(template)) problems.push(`${where}: must not start with {motif}: a capitalised motif word reads as a name ("${template}")`);
      }
    }
  }

  // The acting character is often the point-of-view character, so these
  // groups need a template that does not name both.
  const both = (t) => /\{a[.}]/.test(t) && /\{pov[.}]/.test(t);
  for (const path of ['templates.introduceCharacter', 'templates.plant', 'templates.payoff', 'templates.group', ...THREAD_STATUSES.map((s) => `threads.beats.${s}`)]) {
    if (get(kit, path).every(both)) problems.push(`${path}: needs at least one template that does not use both {a} and {pov}`);
  }

  // Names must be unique and must not double as ordinary template words, or
  // mentions in the ground truth would be ambiguous. Nameable motifs are the
  // deliberate exception.
  const given = Object.values(kit.names.given).flat();
  const duplicates = given.filter((name, i) => given.indexOf(name) !== i);
  if (duplicates.length) problems.push(`names.given: duplicate names ${[...new Set(duplicates)].join(', ')}`);
  const nameable = new Set(kit.motifs.nameable.map((w) => w.toLowerCase()));
  const ordinary = new Set(nonNameStrings(kit).flatMap((t) => t.replace(PLACEHOLDER, ' ').toLowerCase().match(/[a-z]+/g) ?? []));
  const clashes = [...given, ...kit.names.family].filter((name) => ordinary.has(name.toLowerCase()) && !nameable.has(name.toLowerCase()));
  if (clashes.length) problems.push(`names used as ordinary words elsewhere in the kit: ${clashes.join(', ')}`);
  return problems;
}

/**
 * Every template string in a kit, for vocabulary checks.
 *
 * @param {object} kit
 * @returns {string[]}
 */
export function allTemplates(kit) {
  const out = [];
  for (const path of Object.keys(SLOTS)) {
    if (path === 'lore.rule') out.push(...kit.lore.map((l) => l.rule));
    else if (path.endsWith('.*')) out.push(...Object.values(get(kit, path.slice(0, -2)) ?? {}).flat());
    else out.push(...(get(kit, path) ?? []));
  }
  return out;
}

/**
 * Every string in a kit except character names: templates, vocabularies,
 * item, place and role words. Used to keep names unambiguous.
 *
 * @param {object} kit
 * @returns {string[]}
 */
export function nonNameStrings(kit) {
  return [
    ...allTemplates(kit),
    ...kit.roles, ...kit.traits, ...kit.colours,
    ...kit.places.prefixes, ...kit.places.suffixes, ...kit.places.types.flatMap((t) => [t.type, ...t.features]),
    ...kit.items.materials, ...kit.items.nouns, ...kit.items.details,
    ...kit.lore.map((l) => l.name), ...kit.motifs.words,
    ...VOCABULARY_KEYS.flatMap((key) => kit.vocabulary[key]),
    kit.headings.chapterLabel, kit.headings.contentsLabel, ...kit.headings.numberWords,
  ];
}

function fieldAllowed(slot, field) {
  if (CHARACTER_SLOTS.has(slot)) return CHARACTER_FIELDS.includes(field);
  return ENTITY_FIELDS[slot]?.includes(field) ?? false;
}

function get(object, path) {
  return path.split('.').reduce((value, key) => value?.[key], object);
}
