import { idWords } from './schema.js';
import { firstClause, textKey } from './text.js';
import { estimateTokens } from './tokens.js';

/**
 * Builds the view of a map that goes into a prompt, within a token budget
 * (memory-map.md §6). The result never exceeds `budgetTokens` as counted by
 * estimateTokens(), which over-counts, so real prompts stay under budget too.
 *
 * 1. Always: v, span, scoreKeys, core, voice, scoreAvg, dormant.
 * 2. Timeline: the most recent chapters in full, plus the most important older
 *    ones as {sum, phase}, within `timelineShare` of the budget (on small
 *    budgets recent chapters shrink to summaries, and the oldest of them go).
 * 3. Entities, best rank first: full until `tiers.full`, then stubs until
 *    `tiers.stub`, then one-line index entries until `tiers.index`; leftover
 *    budget upgrades entries back to full.
 * 4. A top-up measures the real view and adds dropped entities as index lines
 *    while they fit (per-entry costs over-count).
 * 5. Relationships whose two ends are both shown, newest first.
 * 6. If the fixed parts alone are too big, they are shed in a fixed order.
 *
 * @param {object} schema compiled schema
 * @param {object} settings config.view
 * @param {object} map
 * @param {{budgetTokens: number}} options
 * @returns {{view: object, tokens: number, tiers: {full: number, stub: number, index: number, dropped: number}}}
 */
export function buildView(schema, settings, map, { budgetTokens }) {
  const now = map.span?.[1] ?? 0;
  const chapters = Object.entries(map.chs ?? {}).map(([n, record]) => [Number(n), publicRecord(record)]);
  const v = { v: map.v, span: map.span, scoreKeys: map.scoreKeys };
  if (Object.keys(map.core ?? {}).length) v.core = map.core;
  if (Object.keys(map.voice ?? {}).length) v.voice = map.voice;
  v.scoreAvg = scoreAverages(schema, chapters);
  v.dormant = dormant(schema, settings, map, now);

  // Timeline.
  const recent = chapters.filter(([n]) => now - n < settings.recentChapters);
  const older = chapters.filter(([n]) => now - n >= settings.recentChapters).sort((a, b) => (b[1].imp ?? 0) - (a[1].imp ?? 0) || b[0] - a[0]);
  const timeline = (count) => Object.fromEntries([
    ...older.slice(0, count).sort((a, b) => a[0] - b[0]).map(([n, r]) => [n, pick(r, ['sum', 'phase'])]),
    ...recent.map(([n, r]) => [n, r]),
  ]);
  let olderCount = settings.olderChapters;
  v.chs = timeline(olderCount);
  const timelineLimit = budgetTokens * settings.timelineShare;
  while (olderCount > 0 && estimateTokens(v) > timelineLimit) v.chs = timeline(--olderCount);
  // Still too long: recent chapters other than the last keep only their summary,
  // then the oldest of them go, so entities keep room even on small budgets.
  if (estimateTokens(v) > timelineLimit) {
    for (const [n] of recent.slice(0, -1)) v.chs[n] = pick(v.chs[n], ['sum', 'phase']);
    for (const [n] of recent.slice(0, -1)) {
      if (estimateTokens(v) <= timelineLimit) break;
      delete v.chs[n];
    }
  }

  // Entities.
  const recentRefs = new Set(recent.flatMap(([, r]) => [r.pov, ...(r.at ?? [])]).filter(Boolean));
  const ranked = schema.kinds
    .flatMap((kind) => Object.entries(map[kind.name] ?? {}).map(([id, entity]) => ({ kind, id, entity, rank: rank(schema, settings, kind, id, entity, now, recentRefs) })))
    .sort((a, b) => b.rank - a.rank || a.id.localeCompare(b.id));
  for (const kind of schema.kinds) v[kind.name] = {};
  let used = estimateTokens(v);
  const cost = (id, form) => estimateTokens({ [id]: form }) + 1;
  const placed = new Map();
  for (const entry of ranked) {
    const forms = { full: fullForm(entry), stub: stubForm(schema, settings, entry), index: indexForm(settings, entry) };
    const tier = ['full', 'stub', 'index'].find((t) => used + cost(entry.id, forms[t]) <= budgetTokens * settings.tiers[t]);
    if (!tier) continue;
    v[entry.kind.name][entry.id] = forms[tier];
    used += cost(entry.id, forms[tier]);
    placed.set(entry.id, { entry, tier, forms });
  }
  for (const { entry, tier, forms } of placed.values()) {
    if (tier === 'full') continue;
    const extra = cost(entry.id, forms.full) - cost(entry.id, forms[tier]);
    if (used + extra > budgetTokens * settings.tiers.index) continue;
    v[entry.kind.name][entry.id] = forms.full;
    used += extra;
  }

  // Per-entry costs over-count (braces, and the larger of two counts taken per
  // entry), so measure the real view and add dropped entries as index lines
  // while they fit, best rank first.
  used = estimateTokens(v);
  let misses = 0;
  for (const entry of ranked) {
    if (placed.has(entry.id) || misses >= 5) continue;
    const form = indexForm(settings, entry);
    v[entry.kind.name][entry.id] = form;
    const next = estimateTokens(v);
    if (next <= budgetTokens * settings.tiers.index) {
      used = next;
      placed.set(entry.id, { entry, tier: 'index', forms: { full: fullForm(entry), stub: stubForm(schema, settings, entry), index: form } });
      misses = 0;
    } else {
      delete v[entry.kind.name][entry.id];
      misses += 1;
    }
  }

  // Relationships between shown entities, newest first.
  v.rels = {};
  const rels = Object.entries(map.rels ?? {}).filter(([key]) => key.split('|').every((id) => placed.has(id))).sort((a, b) => b[1][0] - a[1][0]);
  for (const [key, note] of rels) {
    const extra = estimateTokens({ [key]: note }) + 1;
    if (used + extra > budgetTokens) break;
    v.rels[key] = note;
    used += extra;
  }
  for (const key of [...schema.kinds.map((k) => k.name), 'rels']) if (!Object.keys(v[key]).length) delete v[key];

  // Hard limit: shed fixed parts, then the lowest-ranked entries, until it fits.
  const shed = [
    () => { v.chs = Object.fromEntries(recent.map(([n, r]) => [n, r])); },
    () => { delete v.rels; },
    () => { v.chs = Object.fromEntries(recent.map(([n, r]) => [n, pick(r, ['sum'])])); },
    () => { delete v.voice; },
    () => { delete v.chs; },
    () => { delete v.dormant; },
    () => { delete v.core; },
    () => { delete v.scoreAvg; },
  ];
  const lowestFirst = [...placed.values()].reverse();
  while (estimateTokens(v) > budgetTokens) {
    const { entry } = lowestFirst.shift() ?? {};
    if (entry && v[entry.kind.name]?.[entry.id]) {
      delete v[entry.kind.name][entry.id];
      if (!Object.keys(v[entry.kind.name]).length) delete v[entry.kind.name];
      continue;
    }
    const step = shed.shift();
    if (!step) break;
    step();
  }
  return { view: v, tokens: estimateTokens(v), tiers: countTiers(v, placed, ranked.length) };
}

function countTiers(v, placed, total) {
  const tiers = { full: 0, stub: 0, index: 0, dropped: 0 };
  for (const { entry, forms } of placed.values()) {
    const shown = v[entry.kind.name]?.[entry.id];
    if (!shown) continue;
    tiers[shown === forms.full ? 'full' : shown === forms.stub ? 'stub' : 'index'] += 1;
  }
  tiers.dropped = total - tiers.full - tiers.stub - tiers.index;
  return tiers;
}

function rank(schema, settings, kind, id, entity, now, recentRefs) {
  const r = settings.rank;
  const imp = entity.imp ?? 1;
  const [, last = 0, seen = 1] = entity.ch ?? [];
  const resolved = kind.resolvable && entity.status === schema.resolvedStatus;
  return imp * r.importance
    + (planted(schema, settings, kind, entity) ? r.planted : 0)
    + (resolved ? r.resolved : 0)
    + Math.max(0, r.recency - (now - last))
    + Math.min(r.presence, seen)
    + (recentRefs.has(id) ? r.recent : 0);
}

function planted(schema, settings, kind, entity) {
  if (kind.resolvable) return entity.status !== schema.resolvedStatus;
  return settings.planted.kinds.includes(kind.name) && (entity.imp ?? 1) >= settings.planted.minImportance;
}

function dormant(schema, settings, map, now) {
  const rule = settings.dormant;
  const gap = Math.max(rule.minGap, Math.round(now * rule.gap));
  return schema.kinds
    .filter((kind) => rule.kinds.includes(kind.name))
    .flatMap((kind) => Object.entries(map[kind.name] ?? {}).map(([id, entity]) => ({ kind, id, entity })))
    .filter(({ kind, entity }) => (entity.imp ?? 1) >= rule.minImportance && now - (entity.ch?.[1] ?? now) >= gap && !(kind.resolvable && entity.status === schema.resolvedStatus))
    .sort((a, b) => (b.entity.imp ?? 1) - (a.entity.imp ?? 1) || a.entity.ch[1] - b.entity.ch[1] || a.id.localeCompare(b.id))
    .slice(0, rule.max)
    .map(({ id }) => id);
}

function scoreAverages(schema, chapters) {
  return schema.scoreKeys.map((_, i) => {
    const values = chapters.map(([, r]) => r.scores?.[i]).filter((x) => typeof x === 'number');
    return values.length ? Math.round((values.reduce((sum, x) => sum + x, 0) / values.length) * 10) / 10 : null;
  });
}

function fullForm({ id, entity }) {
  return withoutDerivableName(id, entity);
}

function stubForm(schema, settings, { kind, id, entity }) {
  const stub = pick(entity, settings.stubFields);
  for (const field of settings.stubLastNote) if (kind.fields.includes(field) && entity[field]?.length) stub[field] = entity[field].slice(-1);
  return withoutDerivableName(id, stub);
}

function indexForm(settings, { kind, entity }) {
  if (kind.resolvable) return pick(entity, ['name', 'status', 'ch']);
  return { desc: firstClause(entity.desc ?? entity.name ?? '', settings.indexWords), ch: entity.ch };
}

/** The ID already spells a name like "Mira" (c:mira): no need to repeat it. */
function withoutDerivableName(id, entity) {
  if (!entity.name || textKey(entity.name) !== textKey(idWords(id))) return entity;
  const { name, ...rest } = entity;
  return rest;
}

function publicRecord(record) {
  const { merged, ...rest } = record;
  return rest;
}

function pick(object, keys) {
  return Object.fromEntries(keys.filter((k) => object[k] !== undefined).map((k) => [k, object[k]]));
}
