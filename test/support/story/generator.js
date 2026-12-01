import { checkOptions, loadStoryConfig, portion } from './config.js';
import { loadKit } from './kit.js';
import { planStory } from './planner.js';
import { countWords, createWriter } from './prose.js';
import { createRandom } from './random.js';

/**
 * Synthetic manuscript generator for tests.
 *
 *   const story = generateStory({ seed: 7, chapters: 12 });
 *   story.text    // the manuscript, as a .txt upload would contain it
 *   story.bible   // ground truth: entities, threads, plants, reveals, deaths... per chapter
 *
 * Everything is deterministic for a given seed, options and configuration.
 * All words come from a story kit (kits/*.json); pass `kit` to switch genre.
 * Defaults and tuning come from config/story-generator.config.json; pass
 * `{ config }` to override any of it.
 */

/** Option defaults, from config/story-generator.config.json. */
export const DEFAULT_OPTIONS = Object.freeze({ ...loadStoryConfig().defaults });

/**
 * @typedef {object} GeneratedChapter
 * @property {number} number 1-based
 * @property {string} title
 * @property {string} heading the heading line as written, e.g. "Chapter 3: The Brass Key"
 * @property {string[]} paragraphs body paragraphs (scene breaks included)
 * @property {string} text heading + body
 * @property {number} words body word count
 */

/**
 * @typedef {object} Story
 * @property {string} title
 * @property {string} language the kit's language tag, e.g. "en"
 * @property {string} text full manuscript as plain text
 * @property {GeneratedChapter[]} chapters
 * @property {object} bible ground truth (see docs in README.md)
 * @property {object} options resolved options
 */

/**
 * @param {Partial<typeof DEFAULT_OPTIONS> & {kit?: string|object}} [input]
 * @param {{config?: string|object}} [settings] configuration overrides (a path or an object, merged over the bundled file)
 * @returns {Story}
 */
export function generateStory(input = {}, { config } = {}) {
  const settings = loadStoryConfig(config);
  const options = resolveOptions(input, settings);
  const kit = loadKit(options.kit, settings);
  const random = createRandom(options.seed);
  const plan = planStory(options, kit, random.fork('plan'), settings);
  const writer = createWriter({ kit, plan, random: random.fork('prose'), config: settings });

  const title = writer.renderPhrase(plan.bookTitle, { chapter: 0, titled: true });
  const written = plan.chapters.map((chapter) => ({ plan: chapter, ...writer.writeChapter(chapter) }));
  const chapters = written.map(({ plan: chapter, title: chapterTitle, scenes }) => {
    const heading = headingFor(chapter.number, chapterTitle, options, kit);
    const paragraphs = scenes.flatMap((scene, i) => (i === 0 ? scene : [kit.sceneBreak, ...scene]));
    return { number: chapter.number, title: chapterTitle, heading, paragraphs, text: [heading, ...paragraphs].join('\n\n'), words: paragraphs.reduce((sum, p) => sum + countWords(p), 0) };
  });

  const front = [title.text];
  if (options.tableOfContents) front.push([kit.headings.contentsLabel, ...chapters.map((c) => c.heading)].join('\n'));
  const frontMatter = front.join('\n\n');
  const text = [frontMatter, ...chapters.map((c) => c.text)].join('\n\n\n');

  return {
    title: title.text,
    language: kit.language,
    text,
    chapters,
    bible: buildBible({ options, kit, plan, written, chapters, writer, title, frontMatter }),
    options,
  };
}

/**
 * Applies the configured defaults and checks option values.
 *
 * @param {object} input
 * @param {object} [config] loaded configuration
 * @returns {object} resolved options
 * @throws {Error} for unknown or invalid options
 */
export function resolveOptions(input, config = loadStoryConfig()) {
  const options = { ...config.defaults, ...input };
  const problems = checkOptions(options);
  if (problems.length) throw new Error(problems[0].startsWith('Unknown') ? problems[0] : `Invalid story options:\n- ${problems.join('\n- ')}`);
  if (typeof options.wordsPerChapter === 'number') options.wordsPerChapter = [options.wordsPerChapter, options.wordsPerChapter];
  if (typeof options.scenesPerChapter === 'number') options.scenesPerChapter = [options.scenesPerChapter, options.scenesPerChapter];
  options.plantGap ??= Math.max(config.plants.minimumGap, Math.floor(portion(options.chapters, config.plants.defaultGap)));
  return options;
}

function headingFor(number, title, { numbering, chapterTitles }, kit) {
  if (numbering === 'none') return title;
  let label;
  if (numbering === 'digits') label = String(number);
  else if (numbering === 'roman') label = roman(number);
  else {
    label = kit.headings.numberWords[number - 1];
    if (!label) throw new Error(`Kit "${kit.name}" has number words up to ${kit.headings.numberWords.length}; use numbering "digits" for chapter ${number}`);
  }
  const base = `${kit.headings.chapterLabel} ${label}`;
  return chapterTitles ? `${base}: ${title}` : base;
}

function roman(value) {
  const table = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let rest = value;
  let out = '';
  for (const [amount, symbol] of table) while (rest >= amount) { out += symbol; rest -= amount; }
  return out;
}

/**
 * Ground truth of a generated story. First, last and per-chapter entity
 * appearances come from the mentions recorded while writing, so they match
 * the text exactly.
 */
function buildBible({ options, kit, plan, written, chapters, writer, title, frontMatter }) {
  const appearances = new Map();
  written.forEach(({ plan: chapter, mentions }) => {
    for (const id of mentions.keys()) appearances.set(id, [...(appearances.get(id) ?? []), chapter.number]);
  });

  const entities = {};
  for (const entity of plan.entities.values()) {
    const seen = appearances.get(entity.id) ?? [];
    const record = { id: entity.id, kind: entity.kind, name: entity.name, importance: entity.importance, firstChapter: seen[0] ?? null, lastChapter: seen.at(-1) ?? null, chapters: seen };
    if (entity.kind === 'character') {
      Object.assign(record, { pronoun: entity.pronoun, role: entity.role, trait: entity.trait, family: entity.family });
      if (entity.aliasText) Object.assign(record, { alias: entity.aliasText, revealedIn: entity.revealChapter });
      if (entity.deathChapter) record.diedIn = entity.deathChapter;
    }
    if (entity.kind === 'place') record.type = entity.type;
    if (entity.kind === 'item') record.detail = entity.detail;
    if (entity.kind === 'lore') record.rule = writer.renderPhrase(entity.rule).text;
    entities[entity.id] = record;
  }

  const threads = {};
  for (const thread of plan.threads) {
    const beats = [...thread.beats].sort((a, b) => a.chapter - b.chapter);
    const last = beats.at(-1);
    threads[thread.id] = {
      id: thread.id, type: thread.type, importance: thread.importance, question: writer.renderPhrase(thread.question).text,
      subjects: thread.subjects, beats, status: last?.status ?? 'hinted', resolvedIn: last?.status === 'resolved' ? last.chapter : null,
    };
  }

  const eventRecord = (event, texts) => {
    const { chapter, ...rest } = event;
    return { ...rest, text: texts.get(event) };
  };
  const arcs = {};
  for (const [id] of Object.entries(plan.arcs)) arcs[id] = [];

  const chapterRecords = written.map(({ plan: chapter, mentions, eventTexts }, i) => {
    const events = chapter.scenes.flatMap((scene) => scene.events).map((event) => eventRecord(event, eventTexts));
    for (const event of events.filter((e) => e.type === 'arc')) arcs[event.character].push({ chapter: chapter.number, text: event.text });
    const present = new Set([chapter.pov]);
    for (const event of events) for (const key of ['character', 'by', 'member', 'a', 'b', 'speaker', 'listener']) if (plan.entities.get(event[key])?.kind === 'character') present.add(event[key]);
    return {
      number: chapter.number,
      title: chapters[i].title,
      heading: chapters[i].heading,
      pov: chapter.pov,
      places: chapter.scenes.map((s) => s.place),
      words: chapters[i].words,
      oversized: Boolean(chapter.oversized),
      present: [...present],
      mentions: Object.fromEntries([...mentions.entries()].sort(([a], [b]) => a.localeCompare(b))),
      events,
    };
  });

  return {
    version: 1,
    seed: options.seed,
    kit: kit.name,
    language: kit.language,
    options: { ...options, kit: kit.name },
    title: title.text,
    frontMatter: { words: countWords(frontMatter), mentions: Object.fromEntries(title.mentions) },
    povCharacters: plan.povCharacters,
    entities,
    threads,
    chapters: chapterRecords,
    plants: plan.plants,
    reveals: plan.reveals,
    deaths: plan.deaths,
    collisions: plan.collisions,
    sharedNames: plan.sharedNames,
    relationships: plan.relationships,
    arcs,
    errors: plan.errors,
  };
}
