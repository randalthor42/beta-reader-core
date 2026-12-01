/**
 * Turns a story plan into prose using only the kit's templates, and records
 * every entity mention while filling placeholders. The mention counts are
 * the ground truth: they are collected as the text is written, not guessed
 * from it afterwards.
 */

const PLACEHOLDER = /\{(\w+)(?:\.(\w+))?\}/g;
const VOCABULARY_SLOTS = ['time', 'weather', 'sound', 'smell', 'sight'];

/**
 * @param {{kit: object, plan: object, random: import('./random.js').Random, config: object}} deps
 *   `config` is the loaded story generator configuration; its `prose` section sets the rhythm
 */
export function createWriter({ kit, plan, random, config }) {
  const rhythm = config.prose;
  const entities = plan.entities;
  const threads = new Map(plan.threads.map((t) => [t.id, t]));

  /** Name the reader sees for an entity in a given chapter. */
  function surface(entity, chapter) {
    if (entity.kind === 'character' && entity.revealChapter && chapter <= entity.revealChapter) return entity.aliasText;
    return entity.name;
  }

  /**
   * Fills one template. Entity slots record a mention; fields such as
   * `{a.role}` or `{item.detail}` describe without naming, so they do not.
   */
  function fill(template, bindings, ctx) {
    const text = template.replace(PLACEHOLDER, (_, slot, field) => {
      const binding = bindings[slot] ?? (VOCABULARY_SLOTS.includes(slot) ? { text: ctx.random.pick(kit.vocabulary[slot]) } : undefined);
      if (!binding) throw new Error(`No value for {${slot}} in "${template}"`);
      if (binding.text !== undefined) return binding.text;
      if (binding.phrase) return fill(binding.phrase.template, binding.phrase.bindings, ctx);
      const entity = entities.get(binding.ref);
      if (!entity) throw new Error(`Unknown entity ${binding.ref} for {${slot}}`);
      if (field) return describe(entity, field, ctx);
      return name(entity, slot, ctx);
    });
    return text;
  }

  function name(entity, slot, ctx) {
    mention(ctx, entity.id);
    if (slot === 'alias') return entity.aliasText;
    if (slot === 'name') return entity.name;
    if (entity.kind === 'group') return fill(entity.phrase.template, entity.phrase.bindings, ctx);
    return surface(entity, ctx.chapter);
  }

  function describe(entity, field, ctx) {
    if (entity.kind === 'character') return entity.pronouns[field] ?? entity[field];
    if (field === 'feature') return ctx.random.pick(entity.features);
    if (field === 'detail') return ctx.payoff && entity.payoffDetail ? entity.payoffDetail : entity.detail;
    return entity[field];
  }

  function mention(ctx, id) {
    ctx.mentions.set(id, (ctx.mentions.get(id) ?? 0) + 1);
  }

  /** Picks a template, avoiding "Mira and Mira" when two slots hold the same character. */
  function pick(templates, bindings, ctx) {
    const same = (x, y) => bindings[x]?.ref && bindings[x]?.ref === bindings[y]?.ref;
    const uses = (t, slot) => t.includes(`{${slot}}`) || t.includes(`{${slot}.`);
    const usable = templates.filter((t) => !(same('a', 'pov') && uses(t, 'a') && uses(t, 'pov')) && !(same('a', 'b') && uses(t, 'a') && uses(t, 'b')));
    if (!usable.length) throw new Error(`Every template needs two different characters, got one: ${templates[0]}`);
    return ctx.random.pick(usable);
  }

  function sentence(templates, bindings, ctx) {
    return capitalise(fill(pick(templates, bindings, ctx), bindings, ctx));
  }

  /** Filler is drawn from a shuffled deck, so no sentence repeats until the whole pool has been used. */
  function fillerParagraph(scene, ctx) {
    const count = ctx.random.int(...rhythm.fillerSentencesPerParagraph);
    const sentences = [];
    for (let i = 0; i < count; i += 1) {
      if (!ctx.deck.length) {
        ctx.deck = ctx.random.shuffle(kit.templates.filler);
        if (ctx.deck.length > 1 && ctx.deck.at(-1) === ctx.lastFiller) ctx.deck.unshift(ctx.deck.pop());
      }
      ctx.lastFiller = ctx.deck.pop();
      sentences.push(capitalise(fill(ctx.lastFiller, sceneBindings(scene, ctx), ctx)));
    }
    return sentences.join(' ');
  }

  function sceneBindings(scene, ctx) {
    return { pov: { ref: ctx.pov }, place: { ref: scene.place } };
  }

  function renderEvent(event, scene, ctx) {
    const base = sceneBindings(scene, ctx);
    const t = kit.templates;
    switch (event.type) {
      case 'introduceCharacter': {
        const character = entities.get(event.character);
        const stranger = character.revealChapter && ctx.chapter <= character.revealChapter;
        return [sentence(stranger ? t.introduceStranger : t.introduceCharacter, { ...base, a: { ref: character.id } }, ctx)];
      }
      case 'plant':
      case 'payoff':
        return [sentence(t[event.type], { ...base, a: { ref: event.by }, item: { ref: event.item } }, { ...ctx, payoff: event.type === 'payoff' })];
      case 'thread': {
        const thread = threads.get(event.thread);
        return [sentence(kit.threads.beats[event.status], { ...base, a: { ref: event.by }, question: { phrase: thread.question } }, ctx)];
      }
      case 'recall':
        return [sentence(kit.threads.recall, { ...base, question: { phrase: threads.get(event.thread).question } }, ctx)];
      case 'reveal':
        return [sentence(t.reveal, { ...base, alias: { ref: event.character }, name: { ref: event.character } }, ctx)];
      case 'death':
        return [sentence(t.death, { ...base, a: { ref: event.character } }, ctx)];
      case 'loreStated': {
        const lore = entities.get(event.lore);
        return [sentence(t.loreStated, { ...base, lore: { ref: lore.id }, rule: { phrase: lore.rule } }, ctx)];
      }
      case 'loreRecalled':
        return [sentence(t.loreRecalled, { ...base, lore: { ref: event.lore } }, ctx)];
      case 'group':
        return [sentence(t.group, { ...base, a: { ref: event.member }, group: { ref: event.group } }, ctx)];
      case 'relationship':
        return [sentence(kit.relationships[event.state], { a: { ref: event.a }, b: { ref: event.b } }, ctx)];
      case 'arc':
        return [sentence(kit.arcs, { a: { ref: event.character } }, ctx)];
      case 'motif':
        return [sentence(t.motif, { ...base, motif: { ref: event.motif } }, ctx)];
      case 'dialogue':
        return dialogue(event, scene, ctx);
      default:
        throw new Error(`Unknown event type ${event.type}`);
    }
  }

  function dialogue(event, scene, ctx) {
    const [open, close] = kit.quotes;
    const shape = kit.dialogue.exchanges[event.shape % kit.dialogue.exchanges.length];
    const paragraphs = [];
    shape.forEach((intent, i) => {
      const [speaker, listener] = i % 2 === 0 ? [event.speaker, event.listener] : [event.listener, event.speaker];
      const bindings = { a: { ref: speaker }, b: { ref: listener }, place: { ref: scene.place } };
      const line = fill(ctx.random.pick(kit.dialogue.lines[intent]), bindings, ctx);
      const end = line.slice(-1);
      const kind = end === '?' ? 'question' : end === '!' ? 'exclamation' : 'statement';
      const tag = fill(ctx.random.pick(kit.dialogue.tags[kind]), bindings, ctx);
      const who = fill('{a}', bindings, ctx);
      let text = ctx.random.chance(rhythm.quoteFirstChance)
        ? `${open}${kind === 'statement' ? line.replace(/[.]$/, ',') : line}${close} ${who} ${tag}.`
        : `${capitalise(who)} ${tag}, ${open}${line}${close}`;
      if (ctx.random.chance(rhythm.dialogueBeatChance)) text += ` ${sentence(kit.dialogue.beats, bindings, ctx)}`;
      paragraphs.push(text);
    });
    return paragraphs;
  }

  return {
    /**
     * @param {object} chapter planned chapter
     * @returns {{title: string, scenes: string[][], mentions: Map<string, number>, eventTexts: Map<object, string>}}
     */
    writeChapter(chapter) {
      const ctx = { chapter: chapter.number, pov: chapter.pov, mentions: new Map(), random: random.fork(`chapter-${chapter.number}`), deck: [] };
      const title = titleCase(fill(chapter.title.template, chapter.title.bindings, ctx), kit.headings.lowercaseInTitles);
      const eventTexts = new Map();
      const scenes = chapter.scenes.map((scene, index) => {
        const base = sceneBindings(scene, ctx);
        const opening = [sentence(kit.templates.opening, base, ctx)];
        if (scene.isNew) opening.push(sentence(kit.templates.introducePlace, base, ctx));
        else if (index > 0 || ctx.random.chance(rhythm.revisitPlaceChance)) opening.push(sentence(kit.templates.revisitPlace, base, ctx));
        const blocks = [[opening.join(' ')]];
        for (const event of scene.events) {
          const rendered = renderEvent(event, scene, ctx);
          eventTexts.set(event, rendered.join('\n\n'));
          if (event.type === 'dialogue') blocks.push(rendered);
          else blocks.push([ctx.random.chance(rhythm.fillerAfterEventChance) ? `${rendered.join(' ')} ${fillerParagraph(scene, ctx)}` : rendered.join(' ')]);
        }
        return blocks;
      });

      // Pad with filler until the chapter reaches its planned length, spreading
      // it evenly over the gaps after each paragraph (never before an opening).
      // Dialogue exchanges are single blocks, so filler never splits a conversation.
      const gaps = scenes.flatMap((blocks, s) => blocks.map((_, b) => ({ s, b, filler: [] })));
      let words = scenes.flat(2).reduce((sum, p) => sum + countWords(p), 0);
      for (let i = ctx.random.int(0, gaps.length - 1); words < chapter.words; i += 1) {
        const gap = gaps[i % gaps.length];
        const paragraph = fillerParagraph(chapter.scenes[gap.s], ctx);
        gap.filler.push(paragraph);
        words += countWords(paragraph);
      }
      for (const gap of [...gaps].reverse()) if (gap.filler.length) scenes[gap.s].splice(gap.b + 1, 0, gap.filler);
      const paragraphsByScene = scenes.map((blocks) => blocks.flat());
      return { title, scenes: paragraphsByScene, mentions: ctx.mentions, eventTexts };
    },

    /** Renders a phrase outside any chapter (book title, thread questions for the bible). */
    renderPhrase(phrase, { chapter = Infinity, titled = false } = {}) {
      const ctx = { chapter, pov: null, mentions: new Map(), random: random.fork(`phrase-${phrase.template}`) };
      const text = fill(phrase.template, phrase.bindings, ctx);
      return { text: titled ? titleCase(text, kit.headings.lowercaseInTitles) : text, mentions: ctx.mentions };
    },
  };
}

/**
 * Whitespace word count, the same rule the manuscript service uses.
 *
 * @param {string} text
 * @returns {number}
 */
export function countWords(text) {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

/**
 * @param {string} text
 * @returns {string} text with its first letter upper-cased
 */
export function capitalise(text) {
  const i = text.search(/\p{L}/u);
  return i === -1 ? text : text.slice(0, i) + text[i].toUpperCase() + text.slice(i + 1);
}

/**
 * Title-cases every word except the kit's small words (never the first).
 *
 * @param {string} text
 * @param {string[]} small
 * @returns {string}
 */
export function titleCase(text, small) {
  const lower = new Set(small.map((w) => w.toLowerCase()));
  return text.split(' ').map((word, i) => (i > 0 && lower.has(word.toLowerCase()) ? word.toLowerCase() : capitalise(word))).join(' ');
}
