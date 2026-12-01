/**
 * Offline extraction for the mock provider (decision D15): a deterministic
 * heuristic, so any manuscript can run the two-pass strategy with no model.
 * It finds recurring capitalised names (characters), names after place
 * prepositions (places) and the passage's first sentence (summary). Like a
 * real model it reads the story map in the prompt, so a name keeps the kind
 * and ID it already has. It does not find threads, arcs or world rules; exact
 * extraction in tests comes from the BibleOracle (test/support/story/oracle.js).
 */

const STOPWORDS = new Set(('a an and are as at be been but by for from had has have he her his i in into is it its me my not of on or our she so ' +
  'than that the their them then there they this to up was we were what when which who will with would you your about after again before ' +
  'could every just like only over said some still through under where while yes no chapter part').split(' '));
const PLACE_CUE = /\b(?:in|at|to|from|toward|towards|into|near|across)\s+(?:the\s+)?([A-Z][\p{L}'’-]+(?:\s+[A-Z][\p{L}'’-]+)?)/gu;
const HEADING = /^(?:#+\s+.*|chapter\b.*)$/i;
const MAP_LINE = /^Story map so far \(JSON\):\n(.*)$/m;

/**
 * @param {(user: string) => string} extractPassage pulls the passage out of a prompt
 * @returns {(prompt: {user: string}) => string} delta JSON
 */
export function createMockExtractor(extractPassage) {
  return (prompt) => JSON.stringify(extractDelta(extractPassage(prompt.user), knownNames(prompt.user)));
}

/**
 * @param {string} passage
 * @param {{cast: Map<string, string>, places: Map<string, string>}} [known] names already in the map → their IDs
 * @returns {object} delta in the extraction format
 */
export function extractDelta(passage, known = { cast: new Map(), places: new Map() }) {
  const lines = passage.trim().split('\n');
  const body = HEADING.test(lines[0]?.trim() ?? '') ? lines.slice(1).join('\n') : passage;
  const sentences = body.split(/(?<=[.!?]["'”’)]?)\s+/).map((s) => s.trim()).filter(Boolean);

  const places = new Map();
  for (const match of body.matchAll(PLACE_CUE)) {
    const name = match[1].replace(/['’]s$/, '');
    if (!STOPWORDS.has(name.toLowerCase())) places.set(name, (places.get(name) ?? 0) + 1);
  }

  const inner = new Map();
  for (const sentence of sentences) {
    const tokens = sentence.match(/\p{L}[\p{L}'’-]*/gu) ?? [];
    tokens.slice(1).forEach((token) => {
      const name = token.replace(/['’]s$/, '');
      if (!/^\p{Lu}\p{Ll}{2,}$/u.test(name) || STOPWORDS.has(name.toLowerCase())) return;
      inner.set(name, (inner.get(name) ?? 0) + 1);
    });
  }
  // A name keeps the kind the map gives it; otherwise, one used more often
  // without a place preposition than with one is a character ("to Mira").
  for (const [name, count] of places) {
    const character = known.cast.has(name) || (!known.places.has(name) && (inner.get(name) ?? 0) > count);
    if (character) places.delete(name);
    else inner.delete(name);
  }
  for (const name of known.cast.keys()) if (inner.has(name)) inner.set(name, Math.max(2, inner.get(name)));
  const cast = [...inner.entries()].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  const delta = { cast: {}, places: {} };
  cast.slice(0, 12).forEach(([name, count], i) => {
    const id = known.cast.get(name) ?? toId('c', name);
    if (id) delta.cast[id] = { name, imp: i === 0 ? 4 : count >= 4 ? 3 : 2 };
  });
  [...places.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6).forEach(([name, count]) => {
    const id = known.places.get(name) ?? toId('p', name);
    if (id && !delta.cast[toId('c', name)]) delta.places[id] = { name, imp: count >= 3 ? 3 : 2 };
  });
  const pov = Object.keys(delta.cast)[0];
  const at = Object.keys(delta.places).slice(0, 2);
  delta.chapter = {
    sum: (sentences[0] ?? '').split(/\s+/).slice(0, 30).join(' ') || 'A passage.',
    ...(pov && { pov }),
    ...(at.length && { at }),
    imp: 3,
  };
  return delta;
}

/** Names already in the story map of the prompt, by kind. */
function knownNames(user) {
  const known = { cast: new Map(), places: new Map() };
  try {
    const map = JSON.parse(user.match(MAP_LINE)?.[1] ?? '{}');
    for (const kind of ['cast', 'places']) {
      for (const [id, entity] of Object.entries(map[kind] ?? {})) {
        const name = entity.name ?? id.slice(2).split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
        known[kind].set(name, id);
      }
    }
  } catch {
    // No readable map: extract from the passage alone.
  }
  return known;
}

function toId(prefix, name) {
  const slug = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean).join('-').slice(0, 24).replace(/-+$/, '');
  return slug ? `${prefix}:${slug}` : null;
}
