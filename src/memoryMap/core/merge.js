import { ConflictError, ValidationError } from '../../shared/errors.js';
import { emptyMap } from './map.js';
import { textKey } from './text.js';

/**
 * Merges maps. `incoming` must cover later splits than `base` (folding is
 * linear, in split order); merging a split twice throws. Pure: inputs are
 * never changed.
 *
 * Field rules come from the schema (memory-map.md §5):
 *   latest  newer non-empty value wins; for named kinds an old name becomes an alias
 *   union   lists joined, de-duplicated, capped at `max`
 *   max     highest value wins (importance never drops)
 *   span    ch = [first, last, chapters present]; parts of one chapter count once
 *   stamped [chapter, text] with the higher chapter wins
 *   notes   [[chapter, text]] joined, de-duplicated, sorted, keeping the first and last few
 *
 * Identity:
 *   explicit  `same: [ids]` on an incoming entity folds those IDs into it (its ID survives)
 *   implicit  a new ID whose name or alias matches exactly one existing entity of its
 *             kind is folded into that entity (the existing ID survives)
 *   Folded IDs are recorded in `moved` and every reference is rewritten.
 *
 * @param {object} schema compiled schema
 * @param {object} base
 * @param {object} incoming
 * @returns {object} a new map
 * @throws {ConflictError} when incoming does not come after base
 */
export function merge(schema, base, incoming) {
  if (base.v !== incoming.v) throw new ValidationError(`Cannot merge map version ${incoming.v} into version ${base.v}`);
  if (!incoming.splits) return structuredClone(base);
  if (base.splits && incoming.splits[0] <= base.splits[1]) {
    throw new ConflictError(`Split ${incoming.splits[0]} is already in the map (it covers splits ${base.splits[0]}-${base.splits[1]})`);
  }
  const a = structuredClone(base);
  const b = structuredClone(incoming);
  const out = { ...emptyMap(schema), ...a };
  out.span = a.span ? [Math.min(a.span[0], b.span[0]), Math.max(a.span[1], b.span[1])] : b.span;
  out.splits = a.splits ? [a.splits[0], b.splits[1]] : b.splits;
  out.moved = { ...a.moved, ...b.moved };

  // 1. Identity.
  const remap = {};
  const resolve = (id) => {
    let current = id;
    const seen = new Set();
    while ((remap[current] ?? out.moved[current]) && !seen.has(current)) {
      seen.add(current);
      current = remap[current] ?? out.moved[current];
    }
    return current;
  };
  // Explicit links (`same`, and `moved` from either side) come first and always win.
  const link = (from, to) => { if (from !== to && resolve(to) !== from) remap[from] = to; };
  for (const kind of schema.kinds) {
    for (const [id, entity] of Object.entries(b[kind.name] ?? {})) for (const old of entity.same ?? []) link(old, id);
  }
  // Implicit: a new entity whose name or alias matches exactly one existing,
  // unlinked entity of its kind is the same entity (the existing ID survives).
  for (const kind of schema.kinds) {
    const existing = Object.entries(out[kind.name] ?? {});
    for (const [id, entity] of Object.entries(b[kind.name] ?? {})) {
      if (entity.same?.length || existing.some(([other]) => other === resolve(id) || resolve(other) === id)) continue;
      const names = new Set([entity.name, ...(entity.aka ?? [])].filter(Boolean).map(textKey));
      if (!names.size) continue;
      const hits = existing.filter(([other, candidate]) => resolve(other) === other && [candidate.name, ...(candidate.aka ?? [])].some((n) => n && names.has(textKey(n))));
      if (hits.length === 1) link(id, hits[0][0]);
    }
  }
  for (const [from, to] of Object.entries(remap)) if (from !== to) out.moved[from] = to;
  for (const from of Object.keys(out.moved)) out.moved[from] = resolve(out.moved[from]);
  for (const [from, to] of Object.entries(out.moved)) if (from === to) delete out.moved[from];

  // 2. Rewrite references and fold absorbed entities, in both maps.
  const fix = (id) => (typeof id === 'string' ? resolve(id) : id);
  for (const map of [out, b]) {
    for (const kind of schema.kinds) {
      // Group each surviving ID with the entities folded into it; the survivor
      // merges last, so its own values win over those of absorbed entities.
      const groups = new Map();
      for (const [id, entity] of Object.entries(map[kind.name] ?? {})) {
        for (const field of kind.fields) if (schema.fields[field].type === 'refs' && entity[field]) entity[field] = [...new Set(entity[field].map(fix))];
        const key = fix(id);
        if (!groups.has(key)) groups.set(key, { absorbed: [], survivor: null });
        if (key !== id) {
          absorb(schema, kind, id, entity);
          groups.get(key).absorbed.push(entity);
        } else {
          groups.get(key).survivor = entity;
        }
      }
      const rekeyed = {};
      for (const [key, { absorbed, survivor }] of groups) {
        const parts = survivor ? [...absorbed, survivor] : absorbed;
        rekeyed[key] = parts.slice(1).reduce((acc, entity) => mergeEntity(schema, kind, acc, entity), parts[0]);
      }
      map[kind.name] = rekeyed;
    }
    rewriteSection(schema.core, map.core, fix);
    for (const record of Object.values(map.chs ?? {})) rewriteSection(schema.chapter, record, fix);
    const rels = {};
    for (const [key, note] of Object.entries(map.rels ?? {})) {
      const ids = key.split('|').map(fix);
      if (ids[0] === ids[1]) continue;
      const relKey = ids.sort().join('|');
      rels[relKey] = later(rels[relKey], note);
    }
    map.rels = rels;
  }

  // 3. Field-level merge; b is always the newer side.
  for (const kind of schema.kinds) {
    for (const [id, entity] of Object.entries(b[kind.name] ?? {})) {
      out[kind.name][id] = out[kind.name][id] ? mergeEntity(schema, kind, out[kind.name][id], entity) : order(kind, entity);
    }
    for (const [id, entity] of Object.entries(out[kind.name])) out[kind.name][id] = tidy(kind, entity);
  }
  for (const [key, note] of Object.entries(b.rels)) out.rels[key] = later(out.rels[key], note);
  for (const [number, record] of Object.entries(b.chs)) out.chs[number] = out.chs[number] ? mergeChapter(schema, out.chs[number], record) : record;
  out.core = { ...out.core, ...b.core };
  out.voice = { ...out.voice, ...b.voice };
  return out;
}

/**
 * Folds deltas in split order.
 *
 * @param {object} schema
 * @param {object[]} deltas
 * @returns {object}
 */
export function fold(schema, deltas) {
  return [...deltas].sort((x, y) => x.splits[0] - y.splits[0]).reduce((map, delta) => merge(schema, map, delta), emptyMap(schema));
}

function mergeEntity(schema, kind, older, newer) {
  const out = { ...older };
  for (const name of kind.fields) {
    const field = schema.fields[name];
    const a = older[name];
    const b = newer[name];
    if (b === undefined) continue;
    if (a === undefined) { out[name] = b; continue; }
    switch (field.merge) {
      case 'latest':
        out[name] = b;
        if (name === 'name' && kind.named && kind.fields.includes('aka') && textKey(a) !== textKey(b)) out.aka = [...(out.aka ?? []), a];
        break;
      case 'union':
        out[name] = field.type === 'refs' ? [...new Set([...a, ...b])].slice(0, field.max) : uniqueText([...a, ...b]).slice(0, field.max);
        break;
      case 'max':
        out[name] = Math.max(a, b);
        break;
      case 'span': {
        const first = Math.min(a[0], b[0]);
        const last = Math.max(a[1], b[1]);
        out[name] = [first, last, Math.min(last - first + 1, a[2] + b[2] - (a[1] === b[0] ? 1 : 0))];
        break;
      }
      case 'stamped':
        out[name] = later(a, b);
        break;
      case 'notes':
        out[name] = keepNotes([...a, ...b], field.keep);
        break;
      default:
        throw new ValidationError(`Unknown merge rule ${field.merge}`);
    }
  }
  return order(kind, out);
}

/** An absorbed entity keeps its old identity as an alias and its description as a dated fact. */
function absorb(schema, kind, id, entity) {
  if (kind.named && kind.fields.includes('aka')) entity.aka = uniqueText([entity.name ?? id.slice(2).split('-').join(' '), ...(entity.aka ?? [])]);
  if (entity.desc && kind.fields.includes('facts')) entity.facts = keepNotes([[entity.ch?.[0] ?? 0, entity.desc], ...(entity.facts ?? [])], schema.fields.facts.keep);
  delete entity.name;
  delete entity.same;
}

function mergeChapter(schema, older, newer) {
  const out = { ...older };
  for (const [name, field] of Object.entries(schema.chapter)) {
    const a = older[name];
    const b = newer[name];
    if (b === undefined) continue;
    if (a === undefined) { out[name] = b; continue; }
    if (field.type === 'text' && name === 'sum') out[name] = `${a} ${b}`;
    else if (field.type === 'refs' || field.type === 'texts') out[name] = [...new Set([...a, ...b])].slice(0, field.max);
    else if (field.type === 'int') out[name] = Math.max(a, b);
    else if (field.type === 'scores') {
      const weight = (older.merged ?? 1);
      out[name] = a.map((x, i) => (x === null ? b[i] : b[i] === null ? x : Math.round(((x * weight + b[i]) / (weight + 1)) * 10) / 10));
    } else out[name] = b;
  }
  out.merged = (older.merged ?? 1) + 1;
  if (newer.parts) out.parts = newer.parts;
  return out;
}

function rewriteSection(spec, record, fix) {
  if (!record) return;
  for (const [name, field] of Object.entries(spec)) {
    if (record[name] === undefined) continue;
    if (field.type === 'ref') record[name] = fix(record[name]);
    if (field.type === 'refs') record[name] = [...new Set(record[name].map(fix))];
  }
}

/** Drops aliases equal to the name and facts equal to the description. */
function tidy(kind, entity) {
  const out = { ...entity };
  if (out.aka) {
    out.aka = uniqueText(out.aka).filter((alias) => textKey(alias) !== textKey(out.name ?? ''));
    if (!out.aka.length) delete out.aka;
  }
  if (out.facts && out.desc) {
    out.facts = out.facts.filter(([, text]) => textKey(text) !== textKey(out.desc));
    if (!out.facts.length) delete out.facts;
  }
  return order(kind, out);
}

function order(kind, entity) {
  return Object.fromEntries(kind.fields.filter((f) => entity[f] !== undefined).map((f) => [f, entity[f]]));
}

function later(a, b) {
  if (!a) return b;
  if (!b) return a;
  return b[0] >= a[0] ? b : a;
}

function keepNotes(notes, [head, tail]) {
  const seen = new Set();
  const unique = notes.filter(([, text]) => {
    const key = textKey(text);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((x, y) => x[0] - y[0]);
  return unique.length <= head + tail ? unique : [...unique.slice(0, head), ...unique.slice(-tail)];
}

function uniqueText(list) {
  const seen = new Set();
  return list.filter((item) => {
    const key = textKey(item);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
