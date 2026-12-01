# Synthetic story generator

Generates deterministic, readable manuscripts of any size, together with a **ground-truth bible**: every entity, the
chapters it appears in, plot threads and their beats, planted items and payoffs, reveals, deaths, relationships and
arcs. It exists to test the two-pass memory strategy (see `docs/memory-map.md`): the memory a model extracts can be
compared with what the story actually contains. It also makes realistic input for any service or endpoint test.

The generator contains **no story text and no tuning values**:

- **Words** come from a **kit** in `kits/*.json`: names, places, sentences, dialogue, titles, even the "Chapter"
  label and the language tag. A new genre or language is a new kit, not a code change.
- **Defaults and tuning** come from **`config/story-generator.config.json`**: option defaults, probabilities,
  fractions of the book, importance levels, event order, prose rhythm and CLI defaults.

```js
import { generateStory } from './support/story/generator.js';
import { renderStory, uploadBody } from './support/story/formats.js';

const story = generateStory({ seed: 7, chapters: 30, wordsPerChapter: [2000, 3000], kit: 'orbital-station' });
story.text;                        // the manuscript as plain text (what a .txt upload contains)
story.chapters[4].heading;         // "Chapter 5: Marisol"
story.bible.plants[0];             // { item: 'o:titanium-logbook', plantedIn: 2, payoffIn: 26 }
renderStory(story, 'docx');        // { fileName, content: Buffer, binary: true }
uploadBody(story, 'epub');         // { fileName, contentBase64 } for POST /manuscripts
```

From the command line (writes the manuscript, its bible and an upload body to `data/stories/`, which is git-ignored):

```bash
npm run story -- --seed 7 --chapters 30 --wordsPerChapter 2000-3000 --tableOfContents --format docx
curl -X POST localhost:3000/manuscripts -H 'content-type: application/json' -d @data/stories/<name>.upload.json

npm run story -- --chapters 5 --http                        # also uploads it (to cli.apiUrl, default http://localhost:3000)
npm run story -- --chapters 5 --http http://127.0.0.1:4000  # to another server
npm run story:http -- --chapters 5                          # shortcut for --http
```

`--http` (or `-http`) sends the same request as the printed curl line, then prints the new manuscript id and the
`POST /runs` call to start a review. An unreachable server or an API error is reported in one line, with exit code 1.
npm needs the `--` separator: without it npm keeps the flags for itself, and even reads `--http=…` as its own
`https-proxy` setting.

## Files

| File | Role |
|---|---|
| `config/story-generator.config.json` (project root) | defaults and every tuning value (see [Configuration](#configuration)) |
| `config.js` | `loadStoryConfig`, `validateStoryConfig`: the config's shape, and what the code implements |
| `generator.js` | `generateStory(options, { config })`, headings, the bible |
| `planner.js` | decides structure: cast, places, threads, plants, reveals, deaths, who is in which chapter |
| `prose.js` | fills kit templates and records every entity mention as it writes |
| `kit.js` | `loadKit`, `listKits`, `validateKit`: the kit contract |
| `random.js` | seeded random streams; each part of the plan uses its own fork |
| `formats.js` | `renderStory` (txt, md, html, rtf, docx, odt, epub) and `uploadBody` |
| `kits/*.json` | `coastal-gothic` (fishing town, lighthouse) and `orbital-station` (mining station) |

## Options

Defaults below are the values in `config/story-generator.config.json` (`defaults`).

| Option | Default | Meaning |
|---|---|---|
| `seed` | `1` | same seed + options = same book, byte for byte |
| `kit` | `'coastal-gothic'` | kit name (from `kits.directory`), path to a kit JSON file, or a kit object |
| `chapters` | `12` | number of chapters |
| `wordsPerChapter` | `[700, 1100]` | body length range per chapter (a number means exactly that) |
| `oversizedChapters`, `oversizeFactor` | `0`, `3` | chapters made `factor` times longer, to force splitting into parts |
| `cast` | `8` | characters, ranked by importance (1 protagonist at 5, then 4, 3, 2, 1) |
| `places`, `groups`, `lore`, `motifs` | `5`, `1`, `2`, `3` | other entities |
| `subplots`, `unresolvedSubplots` | `2`, `1` | extra threads (sub, romance, conflict); the last N never resolve |
| `plants`, `plantGap` | `2`, `max(2, chapters/3)` | items planted and paid off at least `plantGap` chapters later, never mentioned in between |
| `reveals` | `1` | characters known by an alias ("the stranger in the grey coat") until a reveal chapter |
| `deaths` | `1` | characters who die in the second half and are never mentioned again |
| `nameCollisions` | `1` | characters named after a motif word ("Hope" beside "hope") |
| `sharedNames` | `0` | pairs sharing a given name; both are always written with their full name |
| `relationships` | `2` | pairs whose relationship changes state 2-3 times |
| `arcs` | `true` | development beats for importance ≥4 characters |
| `continuityErrors` | `0` | deliberate mistakes, alternating `dead-character-returns` and `changed-detail`, recorded in `bible.errors` |
| `povCharacters` | `1` | how many characters share the point of view |
| `scenesPerChapter` | `[1, 2]` | scenes per chapter, separated by the kit's scene break |
| `numbering` | `'digits'` | `digits` (Chapter 3), `words` (Chapter Three, up to the kit's number words), `roman` (Chapter III), `none` |
| `chapterTitles` | `true` | "Chapter 3: The Brass Key" instead of "Chapter 3" |
| `tableOfContents` | `false` | a contents block after the title |
| `openEnding` | `false` | the main thread is left developing instead of resolved |

Impossible combinations fail with a message naming the limit: unknown options, a kit with too few names, a
`plantGap` longer than the book, and so on.

## Configuration

`config/story-generator.config.json` holds every default and tuning value. `loadStoryConfig` validates it and
reports every problem with its path: unknown keys, wrong types, out-of-range values, inconsistent tiers and so on.
An override can be given in two ways, and is deep-merged over the bundled file (objects merge, arrays and values
replace):

- **In code:** `generateStory(options, { config })`, where `config` is a path to a JSON file or an object.
- **From the CLI:** `--config FILE`.

```js
generateStory({ seed: 3 }, { config: { threads: { recallChance: 0 }, prose: { dialogueBeatChance: 1 } } });
```

| Section | What it controls |
|---|---|
| `kits.directory` | where kits are looked up (relative paths resolve against the project root) |
| `defaults` | a value for every generator option |
| `cli` | `outputDirectory`, `format` and `apiUrl` (the `--http` default) for `npm run story` |
| `ids` | `maxSlugLength` of generated IDs |
| `cast` | `importanceTiers` (cast fractions at importance 4 / 3 / 2), `introducedBy` (book fraction by which each tier first appears), `presenceChance` per importance, `povMinImportance`, `actorMinImportance`, `actorChance` (a non-POV character plants or finds an item) |
| `places` | `homeImportance`, `topImportance` (other places count down from it), `introducedBy` |
| `motifs` | `leading` motifs at `leadingImportance`, the rest at `otherImportance`, `echoesPerChapter` |
| `groups`, `lore` | importance, when introduced, how often mentioned or recalled again |
| `plants` | `defaultGap` and `minimumGap` (the default `plantGap`), `majorGap` (items paid off this far apart get `majorImportance`), `minorImportance` |
| `reveals` | `importance` range of characters who can be strangers, `window` (how far after the first sighting the reveal can come) |
| `deaths` | `maxImportance` of who can die, `earliest` book fraction for a death |
| `nameCollisions` | `minImportance` of characters named after a motif word |
| `threads` | per type: `importance`, `developingChance`; `main.developingEvery` (a developing beat at least every N chapters), `main.partnerMinImportance`; `subplots.types` (kits must provide questions for each), `importanceChoices`, `minImportance`, `maxLength`; `recallChance` |
| `relationships`, `arcs` | `minImportance` and how many changes or beats |
| `dialogue` | `maxExchangesPerChapter` |
| `continuityErrors` | `kinds` to inject, in rotation (from the kinds the code implements) |
| `chapters` | `eventOrder`: the order events appear in within a chapter |
| `prose` | `fillerSentencesPerParagraph`, `fillerAfterEventChance`, `revisitPlaceChance`, `quoteFirstChance`, `dialogueBeatChance` |

Fractions are portions of the chapter count (rounded to 6 decimals before `floor`/`ceil`, so float noise cannot
change a result); chances are probabilities from 0 to 1.

Not configurable, on purpose:

- **What the code implements.** This covers option names, numbering styles, event types, continuity-error kinds,
  upload formats and the kit contract (template slots, thread statuses, dialogue intents), all declared in
  `config.js` and `kit.js`. The config can choose among them but cannot add to them.
- **The structural minimums** that make the ground-truth guarantees possible. For example, a reveal needs three
  chapters (sighting, a gap, the reveal), and a subplot needs at least three chapters to be hinted, opened and
  resolved.

## The bible

```text
bible.entities[id]   id, kind (character|place|item|group|lore|motif), name, importance 1-5,
                     firstChapter, lastChapter, chapters[] (where the text mentions it),
                     characters: pronoun, role, trait, family, alias + revealedIn, diedIn
bible.threads[id]    type (main|sub|romance|conflict|identity|setup), importance, question,
                     subjects[], beats[{chapter, status: hinted|open|developing|resolved}], status, resolvedIn
bible.chapters[]     number, title, heading, pov, places[], words, oversized, present[],
                     mentions{id: count}, events[{type, ...ids, text}]
bible.plants / reveals / deaths / collisions / sharedNames / relationships / arcs / errors
bible.frontMatter    words and mentions before the first chapter heading
```

IDs follow the memory-map convention (`c:`, `p:`, `o:`, `g:`, `w:`, `m:`, `t:` plus a slug of the name).

What the tests in `test/storyGenerator.test.js` guarantee:

- **Mentions are exact.** They are recorded while templates are filled. An entity's `chapters` are exactly the
  chapters whose text names it, by name or, before its reveal, by alias.
- **Plants stay dormant.** An item appears in its plant chapter and its payoff chapter and nowhere in between. Its
  `setup` thread has exactly two beats: `hinted`, then `resolved`.
- **Reveals hold.** A stranger is only ever called by their alias before the reveal chapter, and by name from it on.
  Their `identity` thread resolves in that chapter.
- **The dead stay dead.** After their death chapter a character is never mentioned, except in recorded
  `dead-character-returns` errors.
- **Collisions are real.** A character named after a motif word shares the book with that word in lower case.

## Writing a kit

Copy `kits/coastal-gothic.json` and change the words. `validateKit` (run by `loadKit`) reports every problem at once.
The main rules:

- **Slots depend on the section.** Templates use `{slot}` or `{slot.field}`, and each section allows only certain
  slots (`SLOTS` in `kit.js`). For example, `templates.plant` may use `{a}`, `{item}` and `{place}`.
  - Character slots (`a`, `b`, `pov`) offer `subject object possessive reflexive role trait`.
  - `place` offers `type feature`, and `item` offers `detail`.
- **Templates must not start with `{motif}`.** A capitalised motif word at the start of a sentence reads as a name.
- **No name may double as an ordinary word** anywhere else in the kit. The only exceptions are `motifs.nameable`,
  which exist precisely to create that ambiguity on purpose.
- **Sections where the acting character may be the point of view** need at least one template that does not use
  both `{a}` and `{pov}`. Otherwise you get "Mira and Mira".
- **Provide questions for every thread type.** `threads.questions` needs `main`, `identity`, `setup` and each
  type listed in the config's `threads.subplots.types`.
- **Avoid grammar that depends on the filled value**, such as "a {place.type}" (a/an) or "{a.subject} was"
  (they was). Use "the" and past-tense verbs instead.

## Known limits

- Prose is template-based: readable, but repetitive at length, and fine for pipelines rather than craft review.
- `numbering: 'words'` is limited by the kit's `numberWords` (both bundled kits go to One Hundred). The service's
  numbered-heading detector reads English number words up to 999.
