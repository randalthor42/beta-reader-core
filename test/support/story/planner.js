/**
 * Plans a story before any prose is written: who exists, who is alive when,
 * which threads are hinted, opened, developed and resolved in which chapter,
 * which items are planted and paid off, who is revealed or dies, and what
 * happens in each chapter. Every word comes from the kit; this file only
 * decides structure, and every tuning value (chances, book fractions,
 * importance levels, event order) comes from the configuration.
 *
 * The plan guarantees the invariants the ground truth promises:
 * - a planted item is mentioned only in its plant and payoff chapters;
 * - a character is never mentioned before its first chapter or after its death
 *   (except in deliberately injected continuity errors);
 * - a revealed character is named only from its reveal chapter on;
 * - every thread event happens while the characters it names are alive.
 */

import { portion } from './config.js';

/**
 * @param {object} options resolved generator options (see generator.js)
 * @param {object} kit validated kit
 * @param {import('./random.js').Random} random
 * @param {object} config loaded story generator configuration (config.js)
 * @returns {object} story plan
 */
export function planStory(options, kit, random, config) {
  const n = options.chapters;
  const plan = {
    entities: new Map(),
    threads: [],
    plants: [],
    reveals: [],
    deaths: [],
    collisions: [],
    sharedNames: [],
    relationships: [],
    arcs: {},
    errors: [],
    chapters: Array.from({ length: n }, (_, i) => ({ number: i + 1, events: [], scenes: [], words: 0 })),
  };
  const ids = new IdFactory(kit, config.ids.maxSlugLength);
  const ctx = { plan, options, kit, ids, config };

  planWords(ctx, random.fork('words'));
  const motifs = planMotifs(ctx, random.fork('motifs'));
  const places = planPlaces(ctx, random.fork('places'));
  const cast = planCast(ctx, motifs, random.fork('cast'));
  planPov(ctx, cast, random.fork('pov'));
  planGroups(ctx, cast, places, random.fork('groups'));
  planLore(ctx, places, random.fork('lore'));
  planPlants(ctx, cast, places, random.fork('plants'));
  planThreads(ctx, cast, places, random.fork('threads'));
  planRelationships(ctx, cast, random.fork('relationships'));
  if (options.arcs) planArcs(ctx, cast, random.fork('arcs'));
  planIntroductions(plan, cast, places);
  planMotifEchoes(ctx, motifs, random.fork('motif-echoes'));
  planRecalls(ctx, random.fork('recalls'));
  planDialogue(ctx, cast, random.fork('dialogue'));
  planErrors(ctx, random.fork('errors'));
  planScenes(ctx, places, random.fork('scenes'));
  planTitles(ctx, random.fork('titles'));
  return plan;
}

// ---------------------------------------------------------------- entities

class IdFactory {
  constructor(kit, maxSlugLength) {
    this.articles = new Set(kit.headings.articles.map((a) => a.toLowerCase()));
    this.maxSlugLength = maxSlugLength;
    this.used = new Set();
  }

  /** Memory-map style ID: kind prefix + slug of the name, unique. */
  make(prefix, name) {
    const words = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
    while (words.length > 1 && this.articles.has(words[0])) words.shift();
    const base = `${prefix}:${words.join('-').slice(0, this.maxSlugLength).replace(/-+$/, '') || 'x'}`;
    let id = base;
    for (let i = 2; this.used.has(id); i += 1) id = `${base}-${i}`;
    this.used.add(id);
    return id;
  }
}

function planWords({ plan, options: { wordsPerChapter: [min, max], oversizedChapters, oversizeFactor } }, random) {
  plan.chapters.forEach((chapter) => { chapter.words = random.int(min, max); });
  const candidates = plan.chapters.slice(1);
  for (const chapter of random.sample(candidates, Math.min(oversizedChapters, candidates.length))) {
    chapter.words = Math.round(chapter.words * oversizeFactor);
    chapter.oversized = true;
  }
}

function planMotifs({ plan, options, kit, ids, config }, random) {
  const { leading, leadingImportance, otherImportance } = config.motifs;
  if (options.nameCollisions > kit.motifs.nameable.length) throw new Error(`Kit "${kit.name}" has ${kit.motifs.nameable.length} nameable motifs; asked for ${options.nameCollisions} nameCollisions`);
  if (options.motifs > kit.motifs.words.length) throw new Error(`Kit "${kit.name}" has ${kit.motifs.words.length} motifs; asked for ${options.motifs}`);
  const nameable = random.sample(kit.motifs.nameable, options.nameCollisions);
  const others = random.sample(kit.motifs.words.filter((w) => !nameable.includes(w)), Math.max(0, options.motifs - nameable.length));
  return [...nameable, ...others].map((word, i) => addEntity(plan, {
    id: ids.make('m', word), kind: 'motif', name: word, importance: i < leading ? leadingImportance : otherImportance, nameable: nameable.includes(word), firstChapter: 1,
  }));
}

function planPlaces({ plan, options, kit, ids, config }, random) {
  const { homeImportance, topImportance, introducedBy } = config.places;
  const names = random.shuffle(kit.places.prefixes.flatMap((p) => kit.places.suffixes.map((s) => `${p}${s}`)));
  const types = random.shuffle(kit.places.types);
  if (options.places > names.length) throw new Error(`Kit "${kit.name}" can name at most ${names.length} places`);
  const n = plan.chapters.length;
  return Array.from({ length: options.places }, (_, i) => {
    const type = types[i % types.length];
    return addEntity(plan, {
      id: ids.make('p', names[i]), kind: 'place', name: names[i], type: type.type, features: type.features,
      importance: i === 0 ? homeImportance : Math.max(1, topImportance - Math.floor(((topImportance - 1) * i) / options.places)),
      firstChapter: i === 0 ? 1 : Math.min(n, 1 + Math.floor((i * Math.max(1, Math.floor(portion(n, introducedBy)))) / options.places)),
    });
  });
}

function planCast({ plan, options, kit, ids, config }, motifs, random) {
  const { importanceTiers: tiers, introducedBy } = config.cast;
  const n = plan.chapters.length;
  const count = options.cast;
  const pronounSets = Object.keys(kit.pronouns);
  const pools = Object.fromEntries(pronounSets.map((p) => [p, random.shuffle(kit.names.given[p])]));
  const families = random.shuffle(kit.names.family);
  const roles = random.shuffle(kit.roles);
  const available = Object.values(pools).reduce((sum, pool) => sum + pool.length, 0);
  if (count > available) throw new Error(`Kit "${kit.name}" has only ${available} given names; asked for a cast of ${count}`);

  const tier = (i) => (i === 0 ? 5 : i <= Math.ceil(portion(count, tiers.major)) ? 4 : i < portion(count, tiers.supporting) ? 3 : i < portion(count, tiers.minor) ? 2 : 1);
  const cast = [];
  for (let i = 0; i < count; i += 1) {
    const pronoun = random.weighted(pronounSets.filter((p) => pools[p].length), (p) => pools[p].length);
    const given = pools[pronoun].shift();
    const importance = tier(i);
    const firstChapter = i === 0 ? 1
      : importance === 4 ? random.int(1, Math.max(1, Math.ceil(portion(n, introducedBy.major))))
        : importance === 3 ? random.int(1, Math.max(1, Math.ceil(portion(n, introducedBy.supporting))))
          : random.int(1, Math.max(1, Math.ceil(portion(n, introducedBy.other))));
    cast.push({
      kind: 'character', given, family: families[i % families.length], name: given, pronoun, pronouns: kit.pronouns[pronoun],
      role: roles[i % roles.length], trait: random.pick(kit.traits), importance, firstChapter,
      lastAlive: n, aliasText: null, revealChapter: null, deathChapter: null,
    });
  }

  // Characters named after a motif word ("Light" beside "the light").
  const collisionMotifs = motifs.filter((m) => m.nameable);
  const supporting = (c) => c.importance >= config.nameCollisions.minImportance && c !== cast[0];
  const collisionCast = random.sample(cast.filter(supporting), Math.min(collisionMotifs.length, cast.filter(supporting).length));
  if (collisionCast.length < options.nameCollisions) throw new Error('Not enough supporting characters for nameCollisions; raise cast');
  collisionCast.forEach((character, i) => {
    character.name = capitalise(collisionMotifs[i].name);
    character.given = character.name;
    character.collision = collisionMotifs[i];
  });

  // Two characters sharing a given name: both go by their full name.
  const free = () => cast.filter((c) => c !== cast[0] && !c.collision && !c.shared);
  for (let i = 0; i < options.sharedNames; i += 1) {
    if (free().length < 2) throw new Error('Not enough characters for sharedNames; raise cast');
    const [first, second] = random.sample(free(), 2);
    if (second.family === first.family) second.family = families.find((f) => f !== first.family) ?? second.family;
    if (second.family === first.family) throw new Error(`Kit "${kit.name}" needs at least two family names for sharedNames`);
    second.given = first.given;
    second.pronoun = first.pronoun;
    second.pronouns = first.pronouns;
    for (const c of [first, second]) {
      c.name = `${c.given} ${c.family}`;
      c.shared = true;
    }
  }

  // Ids are made once names are final.
  for (const character of cast) {
    character.id = ids.make('c', character.name);
    addEntity(plan, character);
    if (character.collision) plan.collisions.push({ character: character.id, motif: character.collision.id, word: character.collision.name });
    delete character.collision;
  }
  const shared = cast.filter((c) => c.shared);
  for (let i = 0; i < shared.length; i += 2) plan.sharedNames.push({ given: shared[i].given, characters: [shared[i].id, shared[i + 1].id] });

  // Strangers: known only by an alias until their reveal chapter.
  const [revealMin, revealMax] = config.reveals.importance;
  const revealable = cast.filter((c) => c.importance >= revealMin && c.importance <= revealMax && c !== cast[0] && !c.shared && !plan.collisions.some((x) => x.character === c.id));
  if (options.reveals > revealable.length) throw new Error('Not enough supporting characters for reveals; raise cast');
  if (options.reveals && n < 3) throw new Error('reveals need at least 3 chapters');
  const aliases = random.shuffle(kit.aliases);
  random.sample(revealable, options.reveals).forEach((character, i) => {
    character.firstChapter = random.int(1, Math.max(1, n - 2));
    character.revealChapter = random.int(character.firstChapter + 2, Math.min(n, character.firstChapter + Math.max(2, Math.ceil(portion(n, config.reveals.window)))));
    character.aliasText = fillStatic(aliases[i % aliases.length], { colour: random.pick(kit.colours), trait: character.trait });
    plan.reveals.push({ character: character.id, alias: character.aliasText, introducedIn: character.firstChapter, revealedIn: character.revealChapter });
  });

  // Deaths happen in the second half, to characters who are not central to the plot machinery.
  const mortal = cast.filter((c) => c !== cast[0] && !c.revealChapter && !plan.collisions.some((x) => x.character === c.id) && c.importance <= config.deaths.maxImportance);
  if (options.deaths > mortal.length) throw new Error('Not enough characters for deaths; raise cast');
  // An injected "dead character returns" error needs one death before the last chapter.
  const needsEarlyDeath = options.continuityErrors > 0;
  if (needsEarlyDeath && options.deaths && n < 3) throw new Error('continuityErrors with deaths need at least 3 chapters');
  random.sample(mortal, options.deaths).forEach((character, i) => {
    const latest = needsEarlyDeath && i === 0 ? n - 1 : n;
    if (character.firstChapter >= latest) character.firstChapter = Math.max(1, latest - 1);
    character.deathChapter = random.int(Math.min(latest, Math.max(character.firstChapter + 1, Math.ceil(portion(n, config.deaths.earliest)))), latest);
    character.lastAlive = character.deathChapter;
    plan.deaths.push({ character: character.id, chapter: character.deathChapter });
  });
  return cast;
}

function planPov({ plan, options, config }, cast, random) {
  const candidates = cast.filter((c) => c.importance >= config.cast.povMinImportance && !c.deathChapter && !c.revealChapter && c.firstChapter === 1);
  const povs = [cast[0], ...random.sample(candidates.filter((c) => c !== cast[0]), Math.min(options.povCharacters - 1, candidates.length - 1))];
  for (const chapter of plan.chapters) {
    chapter.pov = chapter.number === 1 ? cast[0].id : random.pick(povs).id;
  }
  plan.povCharacters = povs.map((c) => c.id);
}

function planGroups({ plan, options, kit, ids, config }, cast, places, random) {
  const n = plan.chapters.length;
  const patterns = random.shuffle(kit.groups);
  for (let i = 0; i < options.groups; i += 1) {
    const pattern = patterns[i % patterns.length];
    const bindings = {};
    if (pattern.includes('{family}')) bindings.family = { text: random.pick(kit.names.family) };
    if (pattern.includes('{place}')) bindings.place = { ref: places[0].id };
    const name = fillStatic(pattern, { family: bindings.family?.text, place: places[0].name });
    const firstChapter = random.int(1, Math.max(1, Math.ceil(portion(n, config.groups.introducedBy))));
    const group = addEntity(plan, { id: ids.make('g', name), kind: 'group', name, phrase: { template: pattern, bindings }, importance: config.groups.importance, firstChapter });
    const mentions = [firstChapter, ...random.sample(range(firstChapter + 1, n), Math.min(config.groups.extraMentions, n - firstChapter))];
    for (const chapter of mentions) {
      const member = aliveAt(cast, chapter).filter((c) => c.firstChapter <= chapter && !c.revealChapter);
      if (!member.length) continue;
      addEvent(plan, chapter, { type: 'group', group: group.id, member: random.pick(member).id });
    }
  }
}

function planLore({ plan, options, kit, ids, config }, places, random) {
  const n = plan.chapters.length;
  if (options.lore > kit.lore.length) throw new Error(`Kit "${kit.name}" has only ${kit.lore.length} lore entries`);
  random.sample(kit.lore, options.lore).forEach((entry, i) => {
    const firstChapter = Math.min(n, 1 + Math.floor((i * n) / Math.max(1, options.lore + 1)) + random.int(0, 1));
    const bindings = entry.rule.includes('{place}') ? { place: { ref: places[0].id } } : {};
    const lore = addEntity(plan, {
      id: ids.make('w', entry.name), kind: 'lore', name: entry.name, rule: { template: entry.rule, bindings }, importance: config.lore.importance, firstChapter,
    });
    addEvent(plan, firstChapter, { type: 'loreStated', lore: lore.id });
    for (const chapter of random.sample(range(firstChapter + 1, n), Math.min(config.lore.recalls, n - firstChapter))) addEvent(plan, chapter, { type: 'loreRecalled', lore: lore.id });
  });
}

function planPlants({ plan, options, kit, ids, config }, cast, places, random) {
  const n = plan.chapters.length;
  if (!options.plants) return;
  const gap = options.plantGap;
  if (gap + 1 > n) throw new Error(`plantGap ${gap} does not fit in ${n} chapters`);
  // Distinct nouns first ("brass key", "glass locket"); similar names only once the nouns run out.
  const nouns = random.shuffle(kit.items.nouns);
  const names = [];
  for (let round = 0; names.length < options.plants; round += 1) {
    if (round >= kit.items.materials.length) throw new Error(`Kit "${kit.name}" cannot name ${options.plants} distinct items`);
    for (const noun of nouns) if (names.length < options.plants) names.push(`${kit.items.materials[(round + names.length) % kit.items.materials.length]} ${noun}`);
  }
  const unique = [...new Set(names)];
  if (unique.length < options.plants) throw new Error(`Kit "${kit.name}" cannot name ${options.plants} distinct items`);
  for (let i = 0; i < options.plants; i += 1) {
    const plantedIn = random.int(1, n - gap);
    const payoffIn = random.int(plantedIn + gap, n);
    const detail = random.pick(kit.items.details);
    const item = addEntity(plan, {
      id: ids.make('o', names[i]), kind: 'item', name: names[i], detail, firstChapter: plantedIn,
      importance: payoffIn - plantedIn >= portion(n, config.plants.majorGap) ? config.plants.majorImportance : config.plants.minorImportance,
    });
    const planter = chooseActor(plan, config, cast, plantedIn, random);
    const finder = aliveAt(cast, payoffIn).some((c) => c.id === planter.id) ? planter : chooseActor(plan, config, cast, payoffIn, random);
    addEvent(plan, plantedIn, { type: 'plant', item: item.id, by: planter.id });
    addEvent(plan, payoffIn, { type: 'payoff', item: item.id, by: finder.id });
    plan.plants.push({ item: item.id, plantedIn, payoffIn });

    const thread = addThread(plan, ids, kit, random, 'setup', config.threads.setup.importance, { item: { ref: item.id }, place: { ref: places[0].id } }, [item.id]);
    addBeat(plan, thread, plantedIn, 'hinted', planter.id);
    addBeat(plan, thread, payoffIn, 'resolved', finder.id);
  }
}

function planThreads({ plan, options, kit, ids, config }, cast, places, random) {
  const n = plan.chapters.length;
  const hero = cast[0];
  const { main: mainConfig, identity: identityConfig, subplots: subplotConfig } = config.threads;

  // Main thread: runs the whole book.
  const partner = cast.find((c) => c !== hero && c.importance >= mainConfig.partnerMinImportance && !c.deathChapter && !c.revealChapter) ?? cast.find((c) => c !== hero && !c.deathChapter && !c.revealChapter);
  const main = addThread(plan, ids, kit, random, 'main', mainConfig.importance, { a: { ref: hero.id }, b: partner ? { ref: partner.id } : { ref: hero.id }, place: { ref: places[0].id } }, [hero.id, partner?.id].filter(Boolean));
  if (n >= 3) addBeat(plan, main, 1, 'hinted', hero.id);
  addBeat(plan, main, Math.min(2, n), 'open', hero.id);
  for (let chapter = 3; chapter < n; chapter += 1) {
    if (random.chance(mainConfig.developingChance) || chapter % mainConfig.developingEvery === 0) addBeat(plan, main, chapter, 'developing', hero.id);
  }
  if (n >= 2) addBeat(plan, main, n, options.openEnding ? 'developing' : 'resolved', hero.id);

  // Identity mysteries, one per stranger: open at the first sighting, resolved by the reveal.
  for (const reveal of plan.reveals) {
    const stranger = plan.entities.get(reveal.character);
    const thread = addThread(plan, ids, kit, random, 'identity', identityConfig.importance, { alias: { ref: stranger.id }, place: { ref: places[0].id } }, [stranger.id]);
    addBeat(plan, thread, reveal.introducedIn, 'open', plan.chapters[reveal.introducedIn - 1].pov);
    for (let chapter = reveal.introducedIn + 1; chapter < reveal.revealedIn; chapter += 1) {
      if (random.chance(identityConfig.developingChance)) addBeat(plan, thread, chapter, 'developing', plan.chapters[chapter - 1].pov);
    }
    addBeat(plan, thread, reveal.revealedIn, 'resolved', plan.chapters[reveal.revealedIn - 1].pov);
    addEvent(plan, reveal.revealedIn, { type: 'reveal', character: stranger.id });
  }

  // Subplots between two living characters over a window of chapters.
  const types = subplotConfig.types;
  for (let i = 0; i < options.subplots; i += 1) {
    const unresolved = i >= options.subplots - options.unresolvedSubplots;
    // Pick a pair first, then a window inside the span where both are introduced and alive.
    const eligible = random.shuffle(cast.filter((c) => !c.revealChapter && c.importance >= subplotConfig.minImportance));
    let chosen = null;
    for (let x = 0; x < eligible.length && !chosen; x += 1) {
      for (let y = x + 1; y < eligible.length && !chosen; y += 1) {
        const from = Math.max(eligible[x].firstChapter, eligible[y].firstChapter);
        const to = Math.min(eligible[x].lastAlive, eligible[y].lastAlive, n);
        if (to - from >= 2 && (!unresolved || to === n)) chosen = { a: eligible[x], b: eligible[y], from, to };
      }
    }
    if (!chosen) throw new Error('Not enough characters alive together for subplots; raise cast or chapters');
    const { a, b, from, to } = chosen;
    const start = random.int(from, to - 2);
    const end = unresolved ? n : random.int(start + 2, Math.min(to, start + Math.max(2, Math.ceil(portion(n, subplotConfig.maxLength)))));
    const thread = addThread(plan, ids, kit, random, types[i % types.length], random.pick(subplotConfig.importanceChoices),
      { a: { ref: a.id }, b: { ref: b.id }, place: { ref: places[0].id }, group: firstOfKind(plan, 'group') }, [a.id, b.id]);
    addBeat(plan, thread, start, 'hinted', a.id);
    addBeat(plan, thread, start + 1, 'open', a.id);
    for (let chapter = start + 2; chapter < end; chapter += 1) if (random.chance(subplotConfig.developingChance)) addBeat(plan, thread, chapter, 'developing', a.id);
    if (!unresolved) addBeat(plan, thread, end, 'resolved', a.id);
  }
}

function planRelationships({ plan, options, kit, config }, cast, random) {
  const n = plan.chapters.length;
  const states = Object.keys(kit.relationships);
  const eligible = cast.filter((c) => c.importance >= config.relationships.minImportance && !c.revealChapter);
  for (let i = 0; i < options.relationships; i += 1) {
    if (eligible.length < 2) throw new Error('Not enough major characters for relationships; raise cast');
    const [a, b] = random.sample(eligible, 2);
    const from = Math.max(a.firstChapter, b.firstChapter);
    const to = Math.min(a.lastAlive, b.lastAlive, n);
    if (from > to) continue;
    const chapters = random.sample(range(from, to), Math.min(to - from + 1, random.int(...config.relationships.changes))).sort((x, y) => x - y);
    const changes = [];
    let previous = null;
    for (const chapter of chapters) {
      const state = random.pick(states.filter((s) => s !== previous));
      addEvent(plan, chapter, { type: 'relationship', a: a.id, b: b.id, state });
      changes.push({ chapter, state });
      previous = state;
    }
    plan.relationships.push({ a: a.id, b: b.id, changes });
  }
}

function planArcs({ plan, config }, cast, random) {
  for (const character of cast.filter((c) => c.importance >= config.arcs.minImportance)) {
    const from = character.revealChapter ?? character.firstChapter;
    const span = range(from, character.lastAlive);
    const beats = random.sample(span, Math.min(span.length, random.int(...config.arcs.beats))).sort((x, y) => x - y);
    plan.arcs[character.id] = beats;
    for (const chapter of beats) addEvent(plan, chapter, { type: 'arc', character: character.id });
  }
}

function planIntroductions(plan, cast, places) {
  for (const character of cast) addEvent(plan, character.firstChapter, { type: 'introduceCharacter', character: character.id });
  for (const character of cast.filter((c) => c.deathChapter)) addEvent(plan, character.deathChapter, { type: 'death', character: character.id });
  for (const place of places) plan.chapters[place.firstChapter - 1].newPlaces = [...(plan.chapters[place.firstChapter - 1].newPlaces ?? []), place.id];
}

function planMotifEchoes({ plan, config }, motifs, random) {
  const [min, max] = config.motifs.echoesPerChapter;
  for (const chapter of plan.chapters) {
    if (!motifs.length) break;
    const count = random.int(Math.min(min, motifs.length), Math.min(max, motifs.length));
    for (const motif of random.sample(motifs, count)) addEvent(plan, chapter.number, { type: 'motif', motif: motif.id });
  }
}

/** Between beats, the point-of-view character mulls over active threads. Setup threads stay silent: their items are dormant. */
function planRecalls({ plan, config }, random) {
  for (const thread of plan.threads.filter((t) => t.type !== 'setup')) {
    const beats = [...thread.beats].sort((a, b) => a.chapter - b.chapter);
    const opened = beats.find((b) => b.status !== 'hinted')?.chapter;
    const closed = beats.find((b) => b.status === 'resolved')?.chapter ?? plan.chapters.length + 1;
    if (!opened) continue;
    for (let chapter = opened + 1; chapter < closed; chapter += 1) {
      if (!beats.some((b) => b.chapter === chapter) && random.chance(config.threads.recallChance)) addEvent(plan, chapter, { type: 'recall', thread: thread.id });
    }
  }
}

function planDialogue({ plan, config }, cast, random) {
  for (const chapter of plan.chapters) {
    const present = presentIn(plan, chapter.number);
    // Extras: living, introduced characters drop in by importance.
    for (const character of aliveAt(cast, chapter.number)) {
      if (character.firstChapter < chapter.number && !present.has(character.id) && random.chance(config.cast.presenceChance[character.importance])) present.add(character.id);
    }
    const speakers = [...present].filter((id) => id !== chapter.pov);
    const exchanges = Math.min(config.dialogue.maxExchangesPerChapter, Math.max(speakers.length, 1));
    for (let i = 0; i < exchanges; i += 1) {
      const other = speakers[i] ?? null;
      if (!other) break;
      addEvent(plan, chapter.number, { type: 'dialogue', speaker: other, listener: chapter.pov, shape: random.int(0, 1000) });
    }
  }
}

function planErrors({ plan, options, kit, config }, random) {
  const n = plan.chapters.length;
  const kinds = config.continuityErrors.kinds;
  for (let i = 0; i < options.continuityErrors; i += 1) {
    const kind = kinds[i % kinds.length];
    if (kind === 'dead-character-returns') {
      const death = plan.deaths.find((d) => d.chapter < n && !plan.errors.some((e) => e.entity === d.character));
      if (!death) throw new Error('continuityErrors: a dead-character error needs a death before the last chapter');
      const chapter = random.int(death.chapter + 1, n);
      addEvent(plan, chapter, { type: 'dialogue', speaker: death.character, listener: plan.chapters[chapter - 1].pov, shape: random.int(0, 1000), error: kind });
      plan.errors.push({ type: kind, chapter, entity: death.character, diedIn: death.chapter });
    } else {
      const plant = plan.plants.find((p) => !plan.errors.some((e) => e.entity === p.item));
      if (!plant) throw new Error('continuityErrors: a changed-detail error needs a plant');
      const item = plan.entities.get(plant.item);
      item.payoffDetail = random.pick(kit.items.details.filter((d) => d !== item.detail));
      plan.errors.push({ type: kind, chapter: plant.payoffIn, entity: item.id, expected: item.detail, actual: item.payoffDetail });
    }
  }
}

function planScenes({ plan, options, config }, places, random) {
  const order = config.chapters.eventOrder;
  const [minScenes, maxScenes] = options.scenesPerChapter;
  for (const chapter of plan.chapters) {
    const known = places.filter((p) => p.firstChapter <= chapter.number);
    const fresh = chapter.newPlaces ?? [];
    const count = Math.max(fresh.length, random.int(minScenes, maxScenes));
    const chosen = [...fresh];
    while (chosen.length < count) {
      const candidates = known.filter((p) => !chosen.includes(p.id));
      if (!candidates.length) break;
      chosen.push(random.weighted(candidates, (p) => p.importance).id);
    }
    chapter.scenes = chosen.map((place) => ({ place, isNew: fresh.includes(place), events: [] }));

    const events = [...chapter.events].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
    const perScene = Math.ceil(events.length / chapter.scenes.length) || 1;
    events.forEach((event, i) => {
      const scene = event.type === 'reveal' || event.type === 'death' ? chapter.scenes.length - 1 : Math.min(chapter.scenes.length - 1, Math.floor(i / perScene));
      chapter.scenes[scene].events.push(event);
    });
  }
}

function planTitles({ plan, kit }, random) {
  const used = new Set();
  const defaults = random.shuffle(kit.titles.chapter.default);
  for (const chapter of plan.chapters) {
    const events = chapter.events;
    const intro = events.find((e) => e.type === 'introduceCharacter' && !plan.entities.get(e.character).revealChapter);
    const item = events.find((e) => e.type === 'plant' || e.type === 'payoff');
    const options = [
      events.some((e) => e.type === 'reveal') && { kind: 'reveal', bindings: {} },
      events.some((e) => e.type === 'death') && { kind: 'death', bindings: {} },
      item && { kind: 'item', bindings: { item: { ref: item.item } } },
      intro && { kind: 'character', bindings: { a: { ref: intro.character } } },
      chapter.scenes.find((s) => s.isNew) && { kind: 'place', bindings: { place: { ref: chapter.scenes.find((s) => s.isNew).place } } },
    ].filter(Boolean);
    const pick = options.find((o) => kit.titles.chapter[o.kind].some((t) => !used.has(`${o.kind}:${t}:${JSON.stringify(o.bindings)}`)));
    if (pick) {
      const template = kit.titles.chapter[pick.kind].find((t) => !used.has(`${pick.kind}:${t}:${JSON.stringify(pick.bindings)}`));
      used.add(`${pick.kind}:${template}:${JSON.stringify(pick.bindings)}`);
      chapter.title = { template, bindings: pick.bindings };
    } else {
      chapter.title = { template: defaults[(chapter.number - 1) % defaults.length], bindings: {} };
    }
  }
  const motifs = [...plan.entities.values()].filter((e) => e.kind === 'motif');
  const titleMotif = motifs.find((m) => !m.nameable) ?? motifs[0];
  const bookTemplates = kit.titles.book.filter((t) => titleMotif || !t.includes('{motif}'));
  plan.bookTitle = {
    template: random.pick(bookTemplates.length ? bookTemplates : kit.titles.book),
    bindings: { ...(titleMotif && { motif: { ref: titleMotif.id } }), place: { ref: firstOfKind(plan, 'place').ref } },
  };
}

// ---------------------------------------------------------------- helpers

function addEntity(plan, entity) {
  plan.entities.set(entity.id, entity);
  return entity;
}

function addThread(plan, ids, kit, random, type, importance, bindings, subjects) {
  const fillable = kit.threads.questions[type].filter((t) => [...t.matchAll(/\{(\w+)/g)].every(([, slot]) => bindings[slot]));
  if (!fillable.length) throw new Error(`Kit "${kit.name}" has no ${type} thread question this story can fill (available: ${Object.keys(bindings).filter((k) => bindings[k]).join(', ')})`);
  const template = random.pick(fillable);
  const used = Object.fromEntries(Object.entries(bindings).filter(([slot, value]) => value && template.includes(`{${slot}`)));
  const thread = {
    id: ids.make('t', `${type}-${plan.threads.filter((t) => t.type === type).length + 1}`),
    type, importance, question: { template, bindings: used }, subjects, beats: [],
  };
  plan.threads.push(thread);
  return thread;
}

function addBeat(plan, thread, chapter, status, by) {
  thread.beats.push({ chapter, status });
  addEvent(plan, chapter, { type: 'thread', thread: thread.id, status, by });
}

function addEvent(plan, chapter, event) {
  plan.chapters[chapter - 1].events.push({ ...event, chapter });
}

function chooseActor(plan, config, cast, chapter, random) {
  const pov = plan.entities.get(plan.chapters[chapter - 1].pov);
  const others = aliveAt(cast, chapter).filter((c) => c.firstChapter <= chapter && !c.revealChapter && c.id !== pov.id && c.importance >= config.cast.actorMinImportance);
  return others.length && random.chance(config.cast.actorChance) ? random.pick(others) : pov;
}

function aliveAt(cast, chapter) {
  return cast.filter((c) => c.firstChapter <= chapter && c.lastAlive >= chapter && (!c.deathChapter || c.deathChapter > chapter));
}

function presentIn(plan, chapter) {
  const present = new Set([plan.chapters[chapter - 1].pov]);
  for (const event of plan.chapters[chapter - 1].events) {
    for (const key of ['character', 'by', 'member', 'a', 'b', 'speaker', 'listener']) {
      if (event[key] && plan.entities.get(event[key])?.kind === 'character') present.add(event[key]);
    }
  }
  return present;
}

function firstOfKind(plan, kind) {
  const entity = [...plan.entities.values()].find((e) => e.kind === kind);
  return entity ? { ref: entity.id } : undefined;
}

function range(from, to) {
  return from > to ? [] : Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

function capitalise(word) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** Fills plain-text slots at planning time (aliases, group names). */
function fillStatic(template, values) {
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    if (values[key] === undefined) throw new Error(`No value for {${key}} in "${template}"`);
    return values[key];
  });
}
