import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { parseArgs } from '../scripts/make-story.js';
import {
  DEFAULT_CONFIG_PATH, EVENT_TYPES, FORMAT_NAMES, OPTION_NAMES, loadStoryConfig, portion, validateStoryConfig,
} from './support/story/config.js';
import { STORY_FORMATS } from './support/story/formats.js';
import { DEFAULT_OPTIONS, generateStory } from './support/story/generator.js';
import { listKits, loadKit } from './support/story/kit.js';

const bundled = () => JSON.parse(readFileSync(DEFAULT_CONFIG_PATH, 'utf8'));
const events = (story, type) => story.bible.chapters.flatMap((c) => c.events).filter((e) => e.type === type);

describe('story generator config: file', () => {
  it('lives in config/ and is valid', () => {
    assert.match(DEFAULT_CONFIG_PATH, /[\\/]config[\\/]story-generator\.config\.json$/);
    assert.deepEqual(validateStoryConfig(bundled()), []);
  });

  it('is where the option defaults come from', () => {
    assert.deepEqual({ ...DEFAULT_OPTIONS }, bundled().defaults);
    assert.deepEqual(Object.keys(DEFAULT_OPTIONS).sort(), [...OPTION_NAMES].sort());
  });

  it('agrees with the code on formats and event types', () => {
    assert.deepEqual([...FORMAT_NAMES].sort(), Object.keys(STORY_FORMATS).sort());
    const story = generateStory({ seed: 3, chapters: 12, plants: 2, reveals: 1, deaths: 1, groups: 1, lore: 2 });
    const produced = new Set(story.bible.chapters.flatMap((c) => c.events.map((e) => e.type)));
    assert.deepEqual([...produced].sort(), [...EVENT_TYPES].sort(), 'every declared event type is produced, and nothing else');
  });

  it('applies fractions without float noise', () => {
    assert.equal(90 * 0.7, 62.99999999999999);
    assert.equal(Math.floor(portion(90, 0.7)), 63);
    assert.equal(Math.floor(portion(12, 0.3333333333)), 4);
  });
});

describe('story generator config: validation', () => {
  it('reports every problem at once, with its path', () => {
    const config = bundled();
    config.prose.dialogueBeatChance = 1.5;
    config.cast.importanceTiers.major = 0;
    config.reveals.importance = [4, 2];
    config.threads.subplots.types = ['sub', 'sub'];
    config.chapters.eventOrder = config.chapters.eventOrder.slice(1);
    config.continuityErrors.kinds = ['time-travel'];
    config.cli.format = 'pdf';
    config.colour = 'blue';
    delete config.lore;
    const problems = validateStoryConfig(config);
    for (const expected of [
      'prose.dialogueBeatChance: must be a probability from 0 to 1',
      'cast.importanceTiers.major: must be a fraction of the book',
      'reveals.importance: must be a [min, max] pair of importances',
      'threads.subplots.types: must be a non-empty list of distinct strings',
      'chapters.eventOrder: must be every event type exactly once',
      'continuityErrors.kinds: must be a non-empty list of distinct values from: dead-character-returns, changed-detail',
      'cli.format: must be one of: txt',
      'colour: unknown key',
      'lore: missing',
    ]) assert.ok(problems.some((p) => p.startsWith(expected)), `missing "${expected}" in:\n${problems.join('\n')}`);
  });

  it('checks the defaults and cross-field rules', () => {
    const config = bundled();
    config.defaults.chapters = 0;
    config.defaults.numbering = 'hex';
    delete config.defaults.seed;
    config.cast.importanceTiers = { major: 0.6, supporting: 0.5, minor: 0.8 };
    config.threads.subplots.types = ['main', 'rivalry'];
    const problems = validateStoryConfig(config);
    for (const expected of ['defaults.chapters: must be an integer >= 1', 'defaults.numbering: must be one of', 'defaults: missing seed',
      'cast.importanceTiers: major <= supporting <= minor', 'threads.subplots.types: main is reserved']) {
      assert.ok(problems.some((p) => p.startsWith(expected)), `missing "${expected}" in:\n${problems.join('\n')}`);
    }
  });

  it('throws a readable error from loadStoryConfig and generateStory', () => {
    assert.throws(() => loadStoryConfig({ prose: { quoteFirstChance: -1 } }), /Invalid story generator config:\n- prose\.quoteFirstChance/);
    assert.throws(() => generateStory({}, { config: { dialogue: { maxExchangesPerChapter: 0 } } }), /dialogue\.maxExchangesPerChapter/);
    assert.throws(() => loadStoryConfig('/no/such/file.json'), /Story config not found/);
  });
});

describe('story generator config: overrides change the story', () => {
  const base = { seed: 21, chapters: 10 };

  it('merges a partial override over the bundled values', () => {
    const config = loadStoryConfig({ prose: { dialogueBeatChance: 1 } });
    assert.equal(config.prose.dialogueBeatChance, 1);
    assert.equal(config.prose.quoteFirstChance, bundled().prose.quoteFirstChance, 'untouched keys keep their value');
  });

  it('uses defaults from the config', () => {
    const story = generateStory({}, { config: { defaults: { chapters: 3, kit: 'orbital-station' } } });
    assert.equal(story.chapters.length, 3);
    assert.equal(story.bible.kit, 'orbital-station');
  });

  it('uses probabilities from the config', () => {
    assert.equal(events(generateStory(base, { config: { threads: { recallChance: 0 } } }), 'recall').length, 0);
    assert.ok(events(generateStory(base, { config: { threads: { recallChance: 1 } } }), 'recall').length > 5);
    const exchanges = (chance) => events(generateStory(base, { config: { cast: { presenceChance: { 1: chance, 2: chance, 3: chance, 4: chance, 5: chance } } } }), 'dialogue').length;
    assert.ok(exchanges(1) > exchanges(0));
  });

  it('uses importance and book fractions from the config', () => {
    const story = generateStory({ ...base, deaths: 2 }, { config: { deaths: { earliest: 0.9 } } });
    for (const death of story.bible.deaths) assert.ok(death.chapter >= 9, `death in chapter ${death.chapter}`);
    const threads = Object.values(generateStory(base, { config: { threads: { main: { importance: 3 } } } }).bible.threads);
    assert.equal(threads.find((t) => t.type === 'main').importance, 3);
  });

  it('uses configured subplot types, which kits must then provide', () => {
    const config = { threads: { subplots: { types: ['rivalry'] } } };
    assert.throws(() => generateStory(base, { config }), /threads\.questions\.rivalry: a non-empty list/);
    const kit = structuredClone(loadKit('coastal-gothic'));
    kit.threads.questions.rivalry = ['Who will win the race between {a} and {b}?'];
    const story = generateStory({ ...base, kit, subplots: 2, unresolvedSubplots: 0 }, { config });
    assert.deepEqual(Object.values(story.bible.threads).filter((t) => t.type === 'rivalry').length, 2);
  });

  it('reads kits from the configured directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kits-'));
    after(() => rmSync(dir, { recursive: true, force: true }));
    const kit = loadKit('orbital-station');
    writeFileSync(join(dir, 'tiny-station.json'), JSON.stringify({ ...kit, name: 'tiny-station' }));
    const config = loadStoryConfig({ kits: { directory: dir } });
    assert.deepEqual(listKits(config), ['tiny-station']);
    assert.equal(generateStory({ kit: 'tiny-station', chapters: 3 }, { config: { kits: { directory: dir } } }).bible.kit, 'tiny-station');
    assert.throws(() => generateStory({ kit: 'coastal-gothic' }, { config: { kits: { directory: dir } } }), /Unknown story kit "coastal-gothic"\. Kits in .*: tiny-station/);
  });

  it('accepts a config file path, in the API and the CLI', () => {
    const dir = mkdtempSync(join(tmpdir(), 'story-config-'));
    after(() => rmSync(dir, { recursive: true, force: true }));
    cpSync(DEFAULT_CONFIG_PATH, join(dir, 'full.config.json'));
    const file = join(dir, 'custom.config.json');
    writeFileSync(file, JSON.stringify({ cli: { format: 'epub', outputDirectory: 'out/books' }, defaults: { chapters: 3 } }));
    assert.equal(generateStory({}, { config: file }).chapters.length, 3);
    assert.equal(generateStory({}, { config: join(dir, 'full.config.json') }).chapters.length, DEFAULT_OPTIONS.chapters);
    const args = parseArgs(['--config', file, '--seed', '4']);
    assert.deepEqual(args, { options: { seed: 4 }, format: 'epub', out: 'out/books', config: file, http: null });
    assert.deepEqual(parseArgs([]).format, bundled().cli.format);
  });
});
