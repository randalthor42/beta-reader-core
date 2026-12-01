/**
 * Scores a simulation: API behaviour, the run, the reports and, for
 * strategies that keep a story map, the map against the story's ground truth.
 *
 * A check is { area, label, status: 'pass'|'fail'|'info', detail }. Map
 * accuracy must be exact with the oracle extractor (it writes the ideal
 * deltas); with other extractors it is reported as info.
 */

const SECTION = { character: 'cast', place: 'places', item: 'items', group: 'groups', lore: 'lore', motif: 'motifs' };

/**
 * @param {object} input everything the simulation collected
 * @returns {{checks: object[], metrics: object, passed: boolean}}
 */
export function evaluate(input) {
  const { story, upload, strategies, models, estimate, run, budgetBefore, budgets, reports, memory, options, timings, instrumentation } = input;
  const checks = [];
  const check = (area, label, ok, detail = '', strict = true) => checks.push({ area, label, status: strict ? (ok ? 'pass' : 'fail') : 'info', detail });

  // API and flow.
  check('api', `strategy ${options.strategy} is listed`, strategies.some((s) => s.name === options.strategy));
  const offset = Math.max(0, upload.chapters.findIndex((c) => c.title === story.chapters[0].heading));
  const expectedChapters = story.chapters.length + offset;
  check('api', 'upload detects every chapter', upload.chapters.length === expectedChapters,
    `${upload.chapters.length} detected, ${story.chapters.length} written${offset ? ` + ${offset} front matter` : ''}`);
  const model = models.find((m) => m.modelKey === options.modelKey);
  check('api', `model ${options.modelKey} is supported and affordable`, Boolean(model?.supported && model.affordable), model?.reason ?? '');
  check('api', 'estimate is affordable', estimate.affordable, `${usd(estimate.totalMicros)} of ${usd(estimate.availableMicros)} available`);

  // The run.
  const expected = options.expect;
  check('run', `run ${expected}`, run.status === expected, run.error ? `${run.error.code}: ${run.error.message}` : `status ${run.status}`);
  const passes = Object.keys(run.jobsByPass ?? {});
  if (run.status === 'completed') {
    const unfinished = passes.filter((p) => Object.keys(run.jobsByPass[p]).some((s) => s !== 'succeeded'));
    check('run', 'every job of every pass succeeded', unfinished.length === 0, passes.map((p) => `${p} ${JSON.stringify(run.jobsByPass[p])}`).join(', '));
    check('run', 'one call per passage per pass was estimated', estimate.calls === estimate.splits * passes.length, `${estimate.calls} calls for ${estimate.splits} passages × ${passes.length} pass(es)`);
  }
  check('run', 'actual cost is within the estimate', run.actualMicros <= run.estimatedMicros, `${usd(run.actualMicros)} of ${usd(run.estimatedMicros)}`);
  const budgetAfter = budgets.find((b) => b.providerKey === run.providerKey);
  check('run', 'the reservation was released', budgetAfter?.heldReservations === 0, `${budgetAfter?.heldReservations} held`);
  if (budgetBefore && budgetAfter) {
    const fell = budgetBefore.remaining - budgetAfter.remaining;
    const logged = run.usage?.costMicros;
    check('run', 'the budget fell by exactly the logged cost', fell === logged && logged === run.actualMicros,
      `${usd(budgetBefore.remaining)} − ${usd(logged ?? 0)} logged = ${usd(budgetAfter.remaining)}`);
  }
  if (instrumentation && passes.length > 1 && run.status === 'completed') {
    check('run', 'reviews ran while extraction continued', instrumentation.overlap, `up to ${instrumentation.maxReviewsInFlight} review${instrumentation.maxReviewsInFlight === 1 ? '' : 's'} at once`);
    check('run', 'calls stayed within the concurrency limit', instrumentation.maxCallsInFlight <= (run.options?.concurrency ?? Infinity), `up to ${instrumentation.maxCallsInFlight} calls at once, limit ${run.options?.concurrency}`);
  }

  // Reports.
  if (run.status === 'completed') {
    const json = reports.json;
    check('report', 'JSON report covers every chapter', json?.chapters?.length === upload.chapters.length, `${json?.chapters?.length} chapters`);
    for (const [format, content] of Object.entries(reports).filter(([f]) => f !== 'json')) {
      check('report', `${format} report renders`, typeof content === 'string' && content.length > 100, `${content?.length ?? 0} characters`);
    }
    if (memory) {
      check('report', 'report has a "Story memory" section', Boolean(json?.sections?.some((s) => s.id === 'story-memory')));
    }
  }

  // The story map.
  const metrics = {
    mode: options.mode,
    words: story.chapters.reduce((sum, c) => sum + c.words, 0),
    chapters: upload.chapters.length,
    passages: estimate.splits,
    calls: run.usage?.calls ?? 0,
    failedCalls: run.usage?.failedCalls ?? 0,
    inputTokens: run.usage?.inputTokens ?? 0,
    outputTokens: run.usage?.outputTokens ?? 0,
    estimatedUsd: run.estimatedMicros / 1e6,
    actualUsd: run.actualMicros / 1e6,
    runMs: timings.runMs,
    totalMs: timings.totalMs,
    ...(instrumentation && { maxCallsInFlight: instrumentation.maxCallsInFlight, maxReviewsInFlight: instrumentation.maxReviewsInFlight }),
  };
  if (memory && run.status === 'completed') Object.assign(metrics, scoreMemory({ story, memory, offset, options, check }));

  return { checks, metrics, passed: checks.every((c) => c.status !== 'fail') };
}

function scoreMemory({ story, memory, offset, options, check }) {
  const { map } = memory.map;
  const strict = options.extractor === 'oracle';
  const { bible } = story;
  const chapters = story.chapters.length;
  check('memory', 'map covers every chapter', map.span?.[0] <= 1 + offset && map.span?.[1] === chapters + offset, `span ${JSON.stringify(map.span)}`);

  const entities = Object.values(bible.entities).filter((e) => e.chapters.length);
  const found = new Map();
  for (const entity of entities) {
    const match = findEntity(map, entity);
    if (match) found.set(entity.id, match);
  }
  const recallBy = {};
  for (const entity of entities) {
    const kind = SECTION[entity.kind];
    recallBy[kind] ??= { found: 0, total: 0 };
    recallBy[kind].total += 1;
    if (found.has(entity.id)) recallBy[kind].found += 1;
  }
  const recall = found.size / entities.length;
  check('memory', 'every entity of the story is in the map', recall === 1,
    `${found.size}/${entities.length} (${Object.entries(recallBy).map(([k, v]) => `${k} ${v.found}/${v.total}`).join(', ')})`, strict);

  const matchedIds = new Set([...found.values()].map((m) => `${m.kind}:${m.id}`));
  const mapEntities = Object.values(SECTION).flatMap((kind) => Object.keys(map[kind] ?? {}).map((id) => `${kind}:${id}`));
  const precision = mapEntities.length ? mapEntities.filter((k) => matchedIds.has(k)).length / mapEntities.length : 1;
  check('memory', 'every entity in the map is in the story', precision === 1, `${Math.round(precision * 100)}% of ${mapEntities.length}`, strict);

  const exact = entities.filter((e) => {
    const ch = found.get(e.id)?.entity.ch;
    return ch && ch[0] === e.firstChapter + offset && ch[1] === e.lastChapter + offset && ch[2] === e.chapters.length;
  }).length;
  check('memory', 'first chapter, last chapter and presence are exact', exact === entities.length, `${exact}/${entities.length}`, strict);

  const reveals = bible.reveals.filter((r) => {
    const hit = found.get(r.character);
    return hit && [...(hit.entity.aka ?? []), ...Object.entries(map.moved ?? {}).filter(([, to]) => to === hit.id).map(([from]) => from)].length > 0;
  }).length;
  if (bible.reveals.length) check('memory', 'strangers are unified with their revealed identity', reveals === bible.reveals.length, `${reveals}/${bible.reveals.length}`, strict);

  const threads = Object.values(bible.threads);
  const statuses = threads.filter((t) => (map.threads?.[t.id] ?? Object.values(map.threads ?? {}).find((x) => x.name === t.question))?.status === t.status).length;
  check('memory', 'threads end with their true status', statuses === threads.length, `${statuses}/${threads.length}`, strict);

  const plants = bible.plants.filter((p) => {
    const ch = found.get(p.item)?.entity.ch;
    return ch && ch[0] === p.plantedIn + offset && ch[1] === p.payoffIn + offset && ch[2] === 2;
  }).length;
  if (bible.plants.length) check('memory', 'planted items appear at plant and payoff only', plants === bible.plants.length, `${plants}/${bible.plants.length}`, strict);

  const dormant = memory.dormant ?? [];
  const flagged = dormant.filter((d) => d.flagged).length;
  if (dormant.length) check('memory', 'planted items are flagged dormant before their payoff', flagged === dormant.length, `${flagged}/${dormant.length}`, strict);

  const warnings = memory.deltas.deltas.reduce((sum, d) => sum + d.warnings.length, 0);
  check('memory', 'extraction output needed no repairs', warnings === 0, `${warnings} parse warning(s) in ${memory.deltas.deltas.length} deltas`, strict);
  check('memory', 'the prompt view stays within its budget', memory.view.tokens <= memory.view.budgetTokens,
    `${memory.view.tokens}/${memory.view.budgetTokens} tokens (${memory.view.tiers.full} full, ${memory.view.tiers.stub} stub, ${memory.view.tiers.index} index, ${memory.view.tiers.dropped} left out)`);

  return { entityRecall: round(recall), entityPrecision: round(precision), presenceExact: round(exact / entities.length), deltaWarnings: warnings };
}

/** The map entry for a story entity: by ID, or by name or alias. */
function findEntity(map, entity) {
  const kind = SECTION[entity.kind];
  const section = map[kind] ?? {};
  if (section[entity.id]) return { kind, id: entity.id, entity: section[entity.id] };
  const names = new Set([entity.name, entity.alias].filter(Boolean).map(key));
  const hit = Object.entries(section).find(([, e]) => [e.name, ...(e.aka ?? [])].some((n) => n && names.has(key(n))));
  return hit ? { kind, id: hit[0], entity: hit[1] } : null;
}

function key(text) {
  return String(text).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function usd(micros) {
  return `$${(micros / 1e6).toFixed(4)}`;
}

function round(x) {
  return Math.round(x * 1000) / 1000;
}
