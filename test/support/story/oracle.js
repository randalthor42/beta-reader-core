/**
 * BibleOracle: the memory-map delta a perfect extractor would write for a
 * chapter (or one passage of it) of a generated story, taken from the story's
 * ground truth. Used to test the memory map core and the two-pass strategy
 * exactly, with no model in the loop (memory-map-module.md, decision D15).
 *
 * Like a good model, it does not know a stranger's name before the reveal:
 * it files them under an alias-based ID, and links that ID to the real one
 * with `same` in the reveal chapter.
 */

const KIND_TO_SECTION = { character: 'cast', place: 'places', item: 'items', group: 'groups', lore: 'lore', motif: 'motifs' };
const THREAD_TYPES = { main: 'main', sub: 'sub', romance: 'romance', conflict: 'conflict', identity: 'mystery', setup: 'setup' };

/**
 * @param {import('./generator.js').Story} story
 * @param {number} chapter 1-based story chapter
 * @param {{passage?: string}} [options] only what this passage of the chapter shows
 * @returns {object} delta in the extraction format (sections keyed by kind, `chapter`, `rels`)
 */
export function oracleDelta(story, chapter, { passage } = {}) {
  const { bible } = story;
  const record = bible.chapters[chapter - 1];
  if (!record) throw new Error(`Story has no chapter ${chapter}`);
  const inPassage = (text) => passage === undefined || (text && passage.includes(text));
  const mentioned = Object.keys(record.mentions).filter((id) => bible.entities[id] && (passage === undefined || appearsIn(bible.entities[id], chapter, passage)));
  const delta = {};

  for (const id of mentioned) {
    const entity = bible.entities[id];
    const section = KIND_TO_SECTION[entity.kind];
    const key = oracleId(entity, chapter);
    const out = { name: surface(entity, chapter), desc: description(entity, chapter), imp: entity.importance };
    if (entity.kind === 'character') {
      if (entity.revealedIn === chapter) out.same = [aliasId(entity)];
      if (entity.diedIn === chapter) out.now = 'dead';
      const arc = bible.arcs[id]?.find((beat) => beat.chapter === chapter && inPassage(beat.text));
      if (arc) out.arc = [arc.text];
    }
    if (entity.kind === 'item') {
      const plant = bible.plants.find((p) => p.item === id);
      if (plant?.plantedIn === chapter) out.facts = [entity.detail];
      if (plant?.payoffIn === chapter) out.now = 'paid off';
    }
    (delta[section] ??= {})[key] = out;
  }

  for (const thread of Object.values(bible.threads)) {
    const events = record.events.filter((e) => e.type === 'thread' && e.thread === thread.id && inPassage(e.text));
    if (!events.length) continue;
    (delta.threads ??= {})[thread.id] = {
      name: thread.question,
      type: THREAD_TYPES[thread.type],
      status: events.at(-1).status,
      imp: thread.importance,
      who: thread.subjects.map((subject) => oracleId(bible.entities[subject], chapter)),
      beats: events.map((e) => e.text),
    };
  }

  for (const event of record.events.filter((e) => e.type === 'relationship' && inPassage(e.text))) {
    const key = [oracleId(bible.entities[event.a], chapter), oracleId(bible.entities[event.b], chapter)].sort().join('|');
    (delta.rels ??= {})[key] = event.state;
  }

  const firstEvent = record.events.find((e) => e.text && inPassage(e.text));
  delta.chapter = {
    sum: firstEvent ? firstEvent.text : record.title,
    pov: oracleId(bible.entities[record.pov], chapter),
    at: record.places,
    imp: 3,
  };
  return delta;
}

/**
 * A mock-provider task handler that answers extraction prompts with oracle
 * deltas. The chapter is found by locating the passage in the story; given
 * several stories (one app reviewing several manuscripts), in whichever
 * story holds it.
 *
 * @param {import('./generator.js').Story|import('./generator.js').Story[]} stories
 * @param {(user: string) => string} extractPassage pulls the passage out of a prompt (extractContent)
 * @returns {(prompt: {user: string}) => string}
 */
export function oracleExtractor(stories, extractPassage) {
  const flat = (text) => text.replace(/\s+/g, ' ').trim();
  const books = (Array.isArray(stories) ? stories : [stories]).map((story) => ({
    story,
    bodies: story.chapters.map((c) => ({ number: c.number, text: flat(c.paragraphs.join(' ')) })),
    // Title and contents list before the first chapter (a "Front Matter" chapter when long enough).
    frontMatter: flat(story.text.split('\n\n\n')[0]),
  }));
  return (prompt) => {
    const passage = extractPassage(prompt.user);
    // Readers render headings differently ("# Chapter 1: …" from DOCX or EPUB), so probe with body text only.
    const lines = passage.trim().split('\n');
    const body = /^(#+\s|chapter\b)/i.test(lines[0]?.trim() ?? '') ? lines.slice(1).join(' ') : passage;
    const probe = flat(body).slice(0, 200);
    for (const { story, bodies } of books) {
      const chapter = probe && bodies.find((c) => c.text.includes(probe));
      if (chapter) return JSON.stringify(oracleDelta(story, chapter.number, { passage }));
    }
    if (books.some((book) => book.frontMatter.includes(flat(passage).slice(0, 200)))) return JSON.stringify({});
    throw new Error(`BibleOracle: passage not found in the story: "${probe.slice(0, 60)}…"`);
  };
}

/**
 * The ID the oracle uses for an entity in a chapter: an alias-based ID for a
 * stranger before the reveal chapter, the bible ID otherwise.
 *
 * @param {object} entity bible entity
 * @param {number} chapter
 * @returns {string}
 */
export function oracleId(entity, chapter) {
  return entity.alias && chapter < entity.revealedIn ? aliasId(entity) : entity.id;
}

/**
 * @param {object} entity bible character with an alias
 * @returns {string} e.g. "c:stranger-in-the-grey-coa" (24 characters at most after the prefix)
 */
export function aliasId(entity) {
  const words = entity.alias.toLowerCase().replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
  if (words[0] === 'the' && words.length > 1) words.shift();
  return `c:${words.join('-').slice(0, 24).replace(/-+$/, '')}`;
}

function surface(entity, chapter) {
  return entity.alias && chapter < entity.revealedIn ? entity.alias : entity.name;
}

function description(entity, chapter) {
  switch (entity.kind) {
    case 'character': return entity.alias && chapter < entity.revealedIn ? `${entity.trait} stranger` : `${entity.role}; ${entity.trait}`;
    case 'place': return entity.type;
    case 'item': return `${entity.name} ${entity.detail}`;
    case 'lore': return entity.rule;
    case 'group': return 'a group in the story';
    default: return 'a recurring motif';
  }
}

function appearsIn(entity, chapter, passage) {
  const names = [surface(entity, chapter)];
  if (entity.alias && chapter === entity.revealedIn) names.push(entity.alias, entity.name);
  return names.some((name) => (entity.kind === 'character'
    ? new RegExp(`(?<![\\p{L}])${escape(name)}(?![\\p{L}])`, 'iu').test(passage)
    : passage.toLowerCase().includes(name.toLowerCase())));
}

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
