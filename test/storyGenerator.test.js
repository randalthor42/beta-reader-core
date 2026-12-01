import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTestApp } from './helpers.js';
import { STORY_FORMATS, renderStory } from './support/story/formats.js';
import { DEFAULT_OPTIONS, generateStory } from './support/story/generator.js';
import { listKits, loadKit, validateKit } from './support/story/kit.js';

const KITS = listKits();
const words = (value) => (typeof value === 'string' ? value.toLowerCase().match(/\p{L}+/gu) ?? []
  : Array.isArray(value) ? value.flatMap(words) : value && typeof value === 'object' ? Object.values(value).flatMap(words) : []);
const named = (name, text) => new RegExp(`(?<![\\p{L}])${name}(?![\\p{L}])`, 'u').test(text);

describe('story generator: determinism and options', () => {
  it('produces the same story for the same seed and a different one for another seed', () => {
    const a = generateStory({ seed: 42 });
    const b = generateStory({ seed: 42 });
    const c = generateStory({ seed: 43 });
    assert.equal(a.text, b.text);
    assert.deepEqual(a.bible, b.bible);
    assert.notEqual(a.text, c.text);
  });

  it('honours chapter count, chapter length and oversized chapters', () => {
    const story = generateStory({ seed: 2, chapters: 9, wordsPerChapter: [400, 600], oversizedChapters: 2, oversizeFactor: 4 });
    assert.equal(story.chapters.length, 9);
    assert.equal(story.bible.chapters.filter((c) => c.oversized).length, 2);
    for (const chapter of story.bible.chapters) {
      const floor = chapter.oversized ? 1600 : 400;
      assert.ok(chapter.words >= floor, `chapter ${chapter.number} has ${chapter.words} words, expected at least ${floor}`);
      assert.ok(chapter.words <= (chapter.oversized ? 2400 : 600) + 150, `chapter ${chapter.number} overshoots: ${chapter.words}`);
    }
  });

  it('creates exactly the requested story elements', () => {
    const story = generateStory({ seed: 5, chapters: 14, cast: 12, places: 6, groups: 2, lore: 3, motifs: 4, plants: 3, reveals: 2, deaths: 2, nameCollisions: 2, sharedNames: 1, subplots: 3, unresolvedSubplots: 1, continuityErrors: 2 });
    const { bible } = story;
    const count = (kind) => Object.values(bible.entities).filter((e) => e.kind === kind).length;
    assert.equal(count('character'), 12);
    assert.equal(count('place'), 6);
    assert.equal(count('group'), 2);
    assert.equal(count('lore'), 3);
    assert.equal(count('motif'), 4);
    assert.equal(count('item'), 3);
    assert.equal(bible.plants.length, 3);
    assert.equal(bible.reveals.length, 2);
    assert.equal(bible.deaths.length, 2);
    assert.equal(bible.collisions.length, 2);
    assert.equal(bible.sharedNames.length, 1);
    assert.deepEqual(bible.errors.map((e) => e.type).sort(), ['changed-detail', 'dead-character-returns']);
    const byType = (type) => Object.values(bible.threads).filter((t) => t.type === type);
    assert.equal(byType('main').length, 1);
    assert.equal(byType('setup').length, 3, 'one setup thread per plant');
    assert.equal(byType('identity').length, 2, 'one identity mystery per reveal');
    assert.equal(Object.values(bible.threads).filter((t) => ['sub', 'romance', 'conflict'].includes(t.type) && t.status !== 'resolved').length, 1);
  });

  it('rejects unknown and impossible options with a clear message', () => {
    assert.throws(() => generateStory({ chapterz: 3 }), /Unknown story option\(s\): chapterz/);
    assert.throws(() => generateStory({ numbering: 'hex' }), /numbering: must be one of/);
    assert.throws(() => generateStory({ wordsPerChapter: [500, 100] }), /wordsPerChapter/);
    assert.throws(() => generateStory({ chapters: 4, plantGap: 9 }), /plantGap 9 does not fit in 4 chapters/);
    assert.throws(() => generateStory({ cast: 500 }), /given names; asked for a cast of 500/);
    assert.throws(() => generateStory({ chapters: 101, numbering: 'words' }), /number words up to 100/);
  });

  it('generates a long book quickly', () => {
    const started = Date.now();
    const story = generateStory({ seed: 65, chapters: 65, wordsPerChapter: [2500, 3500], cast: 40, places: 20, plants: 10, reveals: 4, deaths: 5, subplots: 12, unresolvedSubplots: 3, relationships: 10, povCharacters: 3, tableOfContents: true });
    const total = story.chapters.reduce((sum, c) => sum + c.words, 0);
    assert.ok(total > 160_000, `expected a novel-length book, got ${total} words`);
    assert.ok(Date.now() - started < 5000, 'generation should take seconds, not minutes');
  });
});

describe('story generator: kits', () => {
  it('bundles valid kits in different genres', () => {
    assert.ok(KITS.length >= 2);
    for (const name of KITS) assert.deepEqual(validateKit(loadKit(name)), [], name);
  });

  it('writes only words that come from the kit', () => {
    for (const name of KITS) {
      const kit = loadKit(name);
      const placeNames = kit.places.prefixes.flatMap((p) => kit.places.suffixes.map((s) => `${p}${s}`));
      const vocabulary = new Set(words([kit, placeNames]));
      for (const numbering of ['digits', 'words', 'roman']) {
        const story = generateStory({ seed: 11, kit: name, numbering, tableOfContents: true, sharedNames: 1, continuityErrors: 2 });
        const foreign = [...new Set(words(story.text))].filter((w) => !vocabulary.has(w) && !/^[ivxlcdm]+$/.test(w));
        assert.deepEqual(foreign, [], `${name}/${numbering} wrote words that are not in the kit`);
      }
    }
  });

  it('accepts a kit object and uses its words', () => {
    const kit = structuredClone(loadKit('coastal-gothic'));
    kit.name = 'custom-test';
    kit.headings.chapterLabel = 'Part';
    kit.quotes = ['«', '»'];
    const story = generateStory({ seed: 1, kit, chapters: 4 });
    assert.equal(story.bible.kit, 'custom-test');
    assert.match(story.chapters[0].heading, /^Part 1: /);
    assert.match(story.text, /«[^»]+»/);
  });

  it('reports every kit problem at once', () => {
    const kit = structuredClone(loadKit('coastal-gothic'));
    delete kit.roles;
    kit.templates.death = ['{a} fell near {item}.'];
    kit.templates.motif = ['{motif} everywhere.'];
    kit.names.given.she.push('Salt');
    const problems = validateKit(kit);
    assert.ok(problems.some((p) => p.startsWith('roles:')), problems.join('\n'));
    const fixed = { ...kit, roles: ['keeper'] };
    const slotProblems = validateKit(fixed);
    assert.ok(slotProblems.some((p) => p.includes('"{item}" is not allowed here')), slotProblems.join('\n'));
    assert.ok(slotProblems.some((p) => p.includes('must not start with {motif}')), slotProblems.join('\n'));
    assert.ok(slotProblems.some((p) => p.includes('ordinary words elsewhere in the kit: Salt')), slotProblems.join('\n'));
    assert.throws(() => generateStory({ kit: 'no-such-kit' }), /Unknown story kit "no-such-kit"/);
  });
});

describe('story generator: ground truth', () => {
  const stories = Array.from({ length: 12 }, (_, i) => generateStory({
    seed: 100 + i, kit: KITS[i % KITS.length], chapters: 6 + i, cast: 8 + (i % 5), plants: 2, reveals: 1, deaths: 1,
    sharedNames: i % 3 === 0 ? 1 : 0, continuityErrors: i % 4 === 0 ? 2 : 0, povCharacters: 1 + (i % 2),
  }));
  const chapterText = (story, n) => story.chapters[n - 1].text;

  it('records each entity in exactly the chapters whose text names it', () => {
    for (const story of stories) {
      const collisions = new Set(story.bible.collisions.map((c) => c.character));
      for (const entity of Object.values(story.bible.entities).filter((e) => e.kind === 'character' && !collisions.has(e.id))) {
        for (let n = 1; n <= story.chapters.length; n += 1) {
          const text = chapterText(story, n);
          const inText = named(entity.name, text) || Boolean(entity.alias && text.toLowerCase().includes(entity.alias.toLowerCase()));
          assert.equal(inText, entity.chapters.includes(n), `seed ${story.options.seed}: ${entity.id} in chapter ${n}`);
        }
      }
    }
  });

  it('keeps planted items dormant between plant and payoff', () => {
    for (const story of stories) {
      for (const plant of story.bible.plants) {
        const item = story.bible.entities[plant.item];
        assert.ok(plant.payoffIn - plant.plantedIn >= story.options.plantGap);
        assert.deepEqual(item.chapters, [plant.plantedIn, plant.payoffIn]);
        for (let n = plant.plantedIn + 1; n < plant.payoffIn; n += 1) {
          assert.ok(!chapterText(story, n).toLowerCase().includes(item.name), `seed ${story.options.seed}: ${item.name} mentioned while dormant (chapter ${n})`);
        }
        const setup = Object.values(story.bible.threads).find((t) => t.type === 'setup' && t.subjects.includes(item.id));
        assert.deepEqual(setup.beats, [{ chapter: plant.plantedIn, status: 'hinted' }, { chapter: plant.payoffIn, status: 'resolved' }]);
      }
    }
  });

  it('uses an alias until the reveal, and the name from then on', () => {
    for (const story of stories) {
      for (const reveal of story.bible.reveals) {
        const { name } = story.bible.entities[reveal.character];
        for (let n = 1; n < reveal.revealedIn; n += 1) assert.ok(!named(name, chapterText(story, n)), `${name} named before the reveal`);
        assert.ok(named(name, chapterText(story, reveal.revealedIn)));
        assert.ok(chapterText(story, reveal.introducedIn).toLowerCase().includes(reveal.alias.toLowerCase()));
        const identity = Object.values(story.bible.threads).find((t) => t.type === 'identity' && t.subjects.includes(reveal.character));
        assert.equal(identity.resolvedIn, reveal.revealedIn);
      }
    }
  });

  it('never mentions the dead again, except in injected continuity errors', () => {
    for (const story of stories) {
      for (const death of story.bible.deaths) {
        const later = story.bible.entities[death.character].chapters.filter((n) => n > death.chapter);
        const injected = story.bible.errors.filter((e) => e.entity === death.character).map((e) => e.chapter);
        assert.deepEqual(later, injected, `seed ${story.options.seed}: ${death.character}`);
      }
    }
  });

  it('names a character after a common word that also appears in lower case', () => {
    for (const story of stories) {
      for (const collision of story.bible.collisions) {
        const character = story.bible.entities[collision.character];
        assert.equal(character.name.toLowerCase(), collision.word);
        assert.ok(story.text.includes(` ${collision.word}`), `"${collision.word}" never appears as a plain word`);
        for (const n of character.chapters) assert.ok(named(character.name, chapterText(story, n)));
      }
    }
  });

  it('orders thread beats and records final status', () => {
    for (const story of stories) {
      for (const thread of Object.values(story.bible.threads)) {
        const chapters = thread.beats.map((b) => b.chapter);
        assert.deepEqual(chapters, [...chapters].sort((a, b) => a - b), thread.id);
        assert.equal(thread.status, thread.beats.at(-1).status);
        assert.equal(thread.resolvedIn, thread.status === 'resolved' ? chapters.at(-1) : null);
      }
    }
  });

  it('records the injected continuity errors it wrote', () => {
    const story = stories.find((s) => s.bible.errors.length);
    const changed = story.bible.errors.find((e) => e.type === 'changed-detail');
    const payoff = chapterText(story, changed.chapter);
    assert.ok(payoff.includes(changed.actual) && !payoff.includes(changed.expected));
    const returns = story.bible.errors.find((e) => e.type === 'dead-character-returns');
    assert.ok(returns.chapter > returns.diedIn);
    assert.ok(named(story.bible.entities[returns.entity].name, chapterText(story, returns.chapter)));
  });
});

describe('story generator: with the services', () => {
  it('is read and split into the generated chapters in every upload format', () => {
    for (const name of KITS) {
      const story = generateStory({ seed: 3, kit: name, chapters: 6 });
      for (const format of Object.keys(STORY_FORMATS)) {
        const { app } = createTestApp();
        const { fileName, content } = renderStory(story, format);
        const { chapters } = app.manuscripts.ingest({ fileName, content });
        assert.deepEqual(chapters.map((c) => c.title), story.chapters.map((c) => c.heading), `${name}/${format}`);
      }
    }
  });

  it('detects chapters for every numbering style, with or without a table of contents', () => {
    for (const numbering of ['digits', 'words', 'roman']) {
      for (const tableOfContents of [false, true]) {
        const story = generateStory({ seed: 8, chapters: 10, numbering, tableOfContents });
        const { app } = createTestApp();
        const { chapters } = app.manuscripts.ingest({ fileName: 'book.txt', content: story.text });
        assert.equal(chapters.length, story.chapters.length, `${numbering}, toc ${tableOfContents}`);
      }
    }
  });

  it('detects a long book whose chapter numbers are spelled out (Chapter Sixty-Five)', () => {
    const story = generateStory({ seed: 8, chapters: 65, wordsPerChapter: [100, 150], numbering: 'words' });
    const { app } = createTestApp();
    const { manuscript, chapters } = app.manuscripts.ingest({ fileName: 'book.txt', content: story.text });
    assert.equal(manuscript.detectedBy, 'numbered-headings');
    assert.deepEqual(chapters.map((c) => c.title), story.chapters.map((c) => c.heading));
    assert.match(chapters.at(-1).title, /^Chapter Sixty-Five\b/);
  });

  it('ingests a long book with a contents page as exactly its chapters (no "Front Matter" chapter)', () => {
    const story = generateStory({ seed: 8, chapters: 65, wordsPerChapter: [100, 150], tableOfContents: true });
    assert.ok(story.bible.frontMatter.words >= 150, 'the contents list alone is long');
    const { app } = createTestApp();
    const { chapters } = app.manuscripts.ingest({ fileName: 'book.txt', content: story.text });
    assert.deepEqual(chapters.map((c) => c.title), story.chapters.map((c) => c.heading));
  });

  it('splits an oversized chapter into several parts', () => {
    const story = generateStory({ seed: 4, chapters: 5, wordsPerChapter: [300, 400], oversizedChapters: 1, oversizeFactor: 6 });
    const { app } = createTestApp();
    const { manuscript } = app.manuscripts.ingest({ fileName: 'book.txt', content: story.text });
    app.runs.estimate({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    const splits = app.store.find('splits', { manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    const oversized = story.bible.chapters.find((c) => c.oversized).number;
    const parts = splits.filter((s) => s.chapterIndex === oversized - 1).length;
    assert.ok(parts > 1, `chapter ${oversized} should be split, got ${parts} part(s)`);
  });

  it('runs a full review and reports every generated chapter', async () => {
    const story = generateStory({ seed: 9, chapters: 5, wordsPerChapter: [250, 350] });
    const { app } = createTestApp();
    const { manuscript } = app.manuscripts.ingest({ fileName: 'book.md', content: renderStory(story, 'md').content });
    const run = await app.runs.process({ manuscriptId: manuscript.id, modelKey: 'mock-lite' });
    assert.equal(run.status, 'completed');
    const report = app.runs.getReport(run.id);
    assert.equal(report.title, story.title);
    assert.deepEqual(report.chapters.map((c) => c.title), story.chapters.map((c) => c.heading));
  });
});

describe('story generator: defaults', () => {
  it('documents every option with a default', () => {
    const story = generateStory();
    assert.deepEqual(Object.keys(story.options).sort(), Object.keys(DEFAULT_OPTIONS).sort());
  });
});
