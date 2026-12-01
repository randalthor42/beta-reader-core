# Story Memory Map: design

Status: **implemented** in the memory map module ([src/memoryMap/README.md](../src/memoryMap/README.md)) and used by
the `two-pass-memory` strategy. Decisions are in [§10](#10-decisions); how the module was planned and built is in
[memory-map-module.md](memory-map-module.md).

Every map, delta, view, size and legend in this document is **output of the built module** (`src/memoryMap/core`),
regenerated after the build:

- the *Lantern Keeper* example (§7) folds hand-written deltas for `samples/the-lantern-keeper.txt`, written the
  way an extractor answers the extraction prompt;
- the 30- and 64-chapter measurements (§6) come from generated books (the story generator in
  `test/support/story`) run through the real two-pass pipeline, with the BibleOracle writing the deltas.

## TL;DR

- **One JSON shape for everything.** What the AI extracts from one passage (a *delta*) and the merged memory of
  chapters 1 to 64 are the same format. Merging is done by **code, never by the AI**. It is deterministic and
  associative, and it refuses to merge the same passage twice.
- **Every entity has a typed ID**: `c:` character, `p:` place, `o:` item, `g:` group, `w:` world rule, `m:` motif,
  `t:` plot thread. `c:light` (a person named Light) and `m:light` (the motif) can never be confused, and the plain
  word "light" is not an entity at all.
- **Everything carries chapter numbers.** Facts, states, arc beats and thread beats are `[chapter, note]` pairs, and
  every entity has `ch: [first, last, chaptersPresent]`. That is what lets a chapter-65 reviewer say "this pays
  off the item planted in chapter 4".
- **The prompt never gets the whole map.** The stored map grows with the book (about 13k tokens for a generated
  64-chapter epic with 111 entities). Each prompt gets a **budgeted view**: ranked entities in full, stub or
  one-line form, plus a `dormant` list of planted items and threads that have not appeared for a while. At a 4k
  budget, the view for chapter 65 of that epic keeps every unresolved entity of importance 4-5 and every planted
  item. The default budget while the per-manuscript budget is pending (decision 2) is 2,000 tokens.
- **Lightweight by construction.** A 10k-token chapter reviewed with a 4k view is a prompt of about 10k chapter +
  0.4k instructions and legend + 4k map (an extraction call: 0.9k instructions), whether it is chapter 5 or
  chapter 65.

## 1. Why the one-pass memory cannot do this

Today `src/ai/memory.js` keeps `{characters: {name: count}, places: {name: count}, recentEvents: [8 strings]}`.
Running `the-lantern-keeper.txt` through `one-pass-memory` during the review produced:

```json
{"places": {"Harrow":1, "Mira":2, "Saltmere":3, "Oswin":1, "Read By":1, "Isolde":1}}
```

- **No identity.** Names are bare strings, so characters show up as places, and "Read By" (from the chapter title
  "Light Enough to Read By") becomes a location. Nothing separates Light-the-person from light-the-word.
- **No plot, arcs or world.** Only mention counts and the last 8 event sentences are kept. A plant from chapter 2
  falls out of the event window within a few chapters.
- **Trimming removes the wrong things.** `trimMemory` drops the *least mentioned* names first, and a Chekhov's
  gun is usually mentioned once.
- **It is a rolling value, not a mergeable record.** Chapter N needs chapter N-1's result, so calls must run one
  after another.

## 2. Where the map sits in a two-pass run

```text
pass 1 (extract)   SEQUENTIAL   passage n + view(map before n) ──AI──▶ delta(n)       a few hundred tokens of JSON
merge (code)                    map(…n) = merge(map(…n-1), delta(n))                 pure function, no AI
pass 2 (review)    CONCURRENT   passage n + view(map before n) ──AI──▶ review(n)      starts once map(…n-1) exists
```

A passage is a chapter, or a part of a chapter too long for the model's context (decision 4). The map exists in
three forms, all with the same schema:

| Form | Produced by | Contains | Goes into a prompt? |
|---|---|---|---|
| **delta** | AI, pass 1 | only what *this* passage introduces or changes, and its chapter record under `"chapter"`. No `ch` tuples or chapter stamps: code adds them | no, it is AI output |
| **stored map** | code (`merge`) | everything, with size caps per field, plus the `moved` ID table and `splits` bookkeeping | never whole |
| **view** | code (`view`) | a ranked projection that fits a token budget, plus derived `scoreAvg` and `dormant` | yes |

Review *n* only needs the map of the passages before *n*, which exists as soon as pass 1 has folded passage *n-1*.
So reviews run while extraction continues. At most `concurrency` calls are in flight at once, extraction included,
and the next extraction takes the first free slot ahead of queued reviews. A run takes about *passages ×
extraction latency*, against *passages × review latency* for `one-pass-memory` (see the README, "Is two-pass
faster?").

## 3. Schema

The schema is data: the `schema` section of `config/memory-map.config.json` (decision 3, §10.1). The tables below
describe the bundled one.

### 3.1 Top level

| Key | Type | Meaning |
|---|---|---|
| `v` | int | schema version (`1`) |
| `span` | `[first, last]` | chapters the map covers |
| `splits` | `[first, last]` | stored only: the passages folded in (0-based). A passage already inside is refused |
| `scoreKeys` | string[] | order of the numbers in every `scores` array |
| `core` | object | `genre` (≤8 words), `premise` (≤30), `stakes` (≤24), `question` (thread ID of the central dramatic question), `themes` (≤4 motif IDs) |
| `voice` | object | `pov`, `tone` (≤8 words each), `tense` (≤4), `notes` (≤4 of ≤12 words): the baseline for catching voice, POV or tense drift |
| `cast` `places` `items` `groups` `lore` `motifs` | `{id: Entity}` | keyed by ID, so merging is a keyed union |
| `threads` | `{id: Thread}` | plot threads, mysteries, promises and setups |
| `rels` | `{"idA\|idB": [ch, text]}` | relationship *now* (≤16 words); the key is the sorted ID pair |
| `chs` | `{"n": Chapter}` | one record per chapter |
| `moved` | `{oldId: newId}` | stored only: IDs folded into another entity |
| `scoreAvg`, `dormant` | view only | derived by code when building the prompt view |

### 3.2 Entity (cast, places, items, groups, lore, motifs)

Text is cut to its word cap when a delta is parsed.

| Key | Type | Rule for the extractor | Example |
|---|---|---|---|
| `name` | string ≤14 words | the canonical name. Stored as written; the view leaves it out when the ID already spells it (`c:mira` means Mira) | `"Oswin's ledger"` |
| `aka` | string[] ≤4, ≤6 words each | other *unique* names. Never bare roles like "the keeper" | `["Woman in the skiff"]` |
| `desc` | string ≤14 words | stable identity: who or what it is | `"Saltmere harbourmaster; careful, literal; trusts only his ledger"` |
| `imp` | 1-5 | importance to the story: 5 core, 4 major, 3 supporting or planted, 2 minor recurring, 1 background. At most 5 entities per delta may be rated 5; missing means 2 | `4` |
| `ch` | `[first, last, seen]` | **added by code**: first and last chapter, number of chapters present | `[2,5,2]` |
| `now` | text → `[ch, text]` | latest state: alive or dead, location, condition, possession (≤14 words) | `[4,"on the sea-stair for 40 years, nearly at the top"]` |
| `goal` | text → `[ch, text]` | cast only: current motivation | `[4,"free her father from the stair"]` |
| `facts` | text[] → `[[ch, text]]` | durable continuity facts: age, scars, rules, who holds the key | `[[2,"holds the only key to his office"]]` |
| `arc` | text[] → `[[ch, text]]` | cast only: character development beats | `[[3,"confides in a stranger against instinct"]]` |
| `same` | ID[] | delta only: "this entity is the same as these IDs" (a reveal) | `["c:isolde-father"]` |

The extractor writes notes as plain text; code stamps each with the passage's chapter, whatever the model wrote.
`lore` and `motifs` have no `aka`, and only `cast` has `goal` and `arc`.

### 3.3 Thread

Same `imp`, `ch` and `same` as an entity, plus:

| Key | Type | Meaning |
|---|---|---|
| `name` | string ≤14 words | the open question or promise, phrased as the reader holds it |
| `type` | enum | `main` `sub` `mystery` `romance` `conflict` `setup` |
| `status` | enum | `hinted` → `open` → `developing` → `resolved` |
| `who` | ID[] ≤6 | entities involved |
| `beats` | text[] → `[[ch, text]]` | how it moved; the setup (first beat) is always kept |

### 3.4 Chapter record (`chs`)

The extractor writes it as `"chapter": {…}`; code files it under `chs["n"]`.

| Key | Meaning |
|---|---|
| `sum` | ≤30-word summary of what happened |
| `pov`, `at` | POV character ID; up to 4 place IDs |
| `when` | in-story time marker, ≤8 words (`"pre-dawn, lowest tide, day 3"`), for catching timeline errors |
| `phase` | `setup` `inciting` `rising` `midpoint` `crisis` `climax` `falling` `resolution` |
| `imp` | 1-5, how much the chapter matters to the whole |
| `scores` | 1-10 each, in `scoreKeys` order |
| `parts` | only present when the chapter was split into more than one passage (decision 4) |

When a chapter has several parts, their records merge: summaries are joined, places united, `imp` is the highest
and scores are averaged.

### 3.5 Scores

`scoreKeys = ["pacing","tension","prose","dialogue","character","worldbuilding","clarity","hook"]`

The first four are the scores the report already uses, so reports stay compatible. In the map, scores act as
**calibration anchors and trends**: a late reviewer sees the book's averages and the last three chapters' scores,
so it scores consistently and can flag things like "tension has dropped for three chapters". `character` means
depth and consistency with the recorded arc. `worldbuilding` means setting clarity and rule consistency. `hook`
means pull at the chapter's end.

## 4. IDs

- Format: `<kind>:<slug>`, where kind is one of `c p o g w m t`. The slug is lowercase ASCII words joined by
  hyphens, taken from the canonical name, at most 24 characters (`Isolde's father` becomes `c:isolde-father`). An
  ID with the wrong prefix for its section, or the wrong shape, is dropped with a warning.
- **The kind is part of the ID.** This is what separates names from words:

  ```json
  {"cast":   {"c:light": {"desc":"apprentice lamplighter, 14; the narrator's sister","imp":5,"ch":[1,12,9]}},
   "motifs": {"m:light": {"desc":"lamps as promises kept; darkness as abandonment","imp":4,"ch":[1,12,7]}}}
  ```

  The lowercase word "light" is never an entity unless it is tracked as a motif. In free text the extractor
  writes names normally. It writes the **ID** only when a name is ambiguous, for example `"c:light refuses to
  light the lamp"`.
- **Unnamed entities get a specific slug, never a bare role.** `c:woman-in-grey-skiff` is fine; `c:keeper` is not,
  because the sample uses "keeper" for both Edda and Mira.
- **Same name, different people** get a distinguishing word (`c:john-smith`, `c:john-miller`).
- **IDs are permanent.** A reveal ("the woman in the skiff *is* Edda") is written as `same`. The merge folds the old
  entity in, records `moved`, and rewrites every reference (`who`, `pov`, `at`, `rels` keys, `core`). Because
  slugs are readable, a reference to an entity the view left out is still meaningful to the AI.

## 5. Merge rules (code)

Each field names one merge rule in the schema:

| Field | Rule |
|---|---|
| `splits`, `span` | `splits` must come after the map's: **a passage already folded in is refused**. `span` is the union |
| identity, explicit | IDs listed in `same` (and links already in `moved`) are folded into the delta's ID (that ID survives). Explicit links always win |
| identity, implicit | a new ID whose name or `aka` exactly matches **one** existing, unlinked entity of its kind is folded into it (the existing ID survives); a match never creates a cycle |
| absorbed entity | its name becomes an `aka`; its `desc` is kept as a dated fact |
| `name`, `desc`, `type`, `status` | `latest`: the newer non-empty value wins; an old `name` moves to `aka` (kinds with names) |
| `aka`, `who` | `union`, capped at 4 and 6 |
| `imp` | `max`. An item from chapter 4 that matters in chapter 65 is never demoted by a chapter where it was barely mentioned |
| `ch` | `span`: `[min first, max last, chapters present]`; parts of one chapter count once |
| `now`, `goal`, `rels` | `stamped`: the higher chapter stamp wins |
| `facts`, `arc`, `beats` | `notes`: joined, de-duplicated, sorted by chapter, keeping the **first 1 and the last 3**, so setup and recent history are always there |
| `chs` | union by chapter number; parts of one chapter merge as in §3.4 |
| `core`, `voice` | per field, newer wins |

Checked with the built module on the sample book (and by `test/memoryMapCore.test.js` on generated ones):

- `merge(merge(1,2), merge(3,4))` equals `merge(merge(merge(1,2),3),4)`: associative.
- Re-merging chapter 3 into `map(1..5)` throws `Split 2 is already in the map (it covers splits 0-4)`.
- `c:skiff-woman` was folded into `c:edda` in chapter 4, and `c:isolde-father` into `c:aurel` in chapter 5, both
  declared by `same`, with all references rewritten.

Deltas are the source of truth, and merging is cheap and deterministic. **Editing one chapter only means
re-extracting that chapter and re-folding.** No other AI calls are needed.

## 6. Keeping it light: the prompt view

The stored map is bounded *per entity* (word caps, note caps) but grows with the cast. The view is built under a
token budget:

1. **Always included:** `v`, `span`, `scoreKeys`, `core`, `voice`, `scoreAvg`, `dormant`.
2. **Timeline:** the last 3 chapters in full, plus up to 8 older chapters (highest `imp` first) as `{sum, phase}`,
   within 35% of the budget. On small budgets the recent chapters other than the last shrink to their summary,
   then the oldest of them go.
3. **Entities are ranked** by `imp×10` + 10 if *planted* (an unresolved thread, or an item or world rule with
   imp ≥3) + recency (0-10) + presence (0-5) + 5 if in a recent chapter. A resolved thread loses 20.
4. **Three tiers of detail,** filled in rank order:
   - **full** (everything), up to 45% of the budget;
   - **stub** (`name desc type status imp ch now` and the last beat), up to 85%;
   - **index** (first clause of `desc` and `ch`, or a thread's question, status and `ch`), up to 97%;
   - below that, dropped.

   Leftover budget is then spent upgrading entries back to full, best rank first, and a last pass measures the real
   view and adds dropped entities as index lines while they fit.
5. `rels` whose two ends are both shown fill what remains, newest first.
6. **`dormant`**: planted items and unresolved threads with imp ≥3 that have not appeared for at least max(2, 10%
   of the chapters so far) chapters, up to 10. This is the "watch for callbacks" list.

**Token unit.** Budgets are enforced with the larger of two counts: one token per word, number or punctuation
mark, and one token per 4 characters (the app's prompt estimator). On JSON the first is about 1.6 times the second,
and real tokenizers fall in between, so a view never exceeds its budget in a real prompt. Sizes below are in this
unit, with `chars/4` in brackets.

| Map | Entities | Stored | View @1.5k | View @2k (default) | View @4k | View @6k |
|---|---|---|---|---|---|---|
| *Lantern Keeper*, map(1..4) | 31 | 3.8k (2.3k) | 3 full, 7 stub, 6 index, 15 dropped; ledger plant kept | 4 full, 9 stub, 8 index, 10 dropped; every unresolved imp≥4 entity kept | **whole map** (3.7k) | whole map |
| Novel, 30 ch, map(1..15) | 41 | 3.7k (2.1k) | 18/18 imp≥4, 4/4 planted, 3/6 open threads | 18/18, 4/4, 4/6 | **whole map** (3.0k) | whole map |
| Novel, 30 ch, map(1..30) | 58 | 6.6k (3.9k) | 20/20 imp≥4, 5/5 planted | 20/20, 5/5 | 41 full, 7 stub, 10 index, **0 dropped** | whole map (4.8k) |
| Epic, 64 ch, map(1..32) | 75 | 7.3k (4.2k) | 20/29 imp≥4, 4/5 planted, 3/8 open threads | 26/29, 5/5, 3/8 | **29/29, 5/5, 8/8**; 8 minor dropped | whole map (5.3k) |
| Epic, 64 ch, map(1..64): the chapter-65 view | 111 | 13.0k (7.7k) | 20/33 imp≥4, 7/10 planted | 26/33, 9/10 | **33/33, 10/10**; 42 minor dropped | 33/33, 10/10; 9 dropped |

"imp≥4" counts entities of importance 4-5 that are not resolved threads; "open threads" counts unresolved threads
of importance 3 or more. The generated books have 20 and 40 characters, 5 and 10 planted items, 2 and 4 identity
reveals.

Delta sizes:

- The *Lantern Keeper* deltas are 650-1,300 tokens (440-860 by `chars/4`): rich chapters, written with the full
  map in view.
- The oracle's deltas for the generated books average about 370 tokens by `chars/4`, with a 1,500-token cap on
  extraction output.
- The oracle records no `core`, `voice`, scores or `when`. Maps from a real model will therefore be richer than the
  generated ones, and a given budget will keep less of them in full. The view still never exceeds its budget.
- The legend (§9) costs 220 tokens per call.

For a 10k-token chapter, the chapter-65 review call is about 10k of chapter, 0.4k of instructions and legend (0.9k
for an extraction call, which also carries the delta guide), and the map's budget (2k by default, 4-6k recommended
for long books). The map's share is capped by its budget and does not grow
with the book. Choosing it per manuscript is decision 2.

## 7. Worked example: *The Lantern Keeper*

The deltas for chapters 1-5 were written the way an extractor answers the extraction prompt, with the map so far
in view. The built module parsed and folded them. The blocks below are its output, laid out one entry per line.
Each block is valid JSON and is sent minified.

Parsing cut text to its word caps. Some of the hand-written notes were longer, so a few now end mid-sentence
(Edda's `desc`, chapter 1's `sum`). A real extractor is told the caps in its prompt.

### 7.1 Stored map after chapters 1-4 (3.8k tokens; 2.3k by `chars/4`)

Things to look for:

- `c:edda` absorbed `c:skiff-woman` (see `moved`), kept the chapter-1 sighting as a fact, and has `ch` `[1,4,3]`.
- `o:ledger` and `t:ledger-names` were last seen in chapter 2.
- Parsing lowered three threads from importance 5 to 4: at most five entities per delta may be rated 5.
- `imp` and `status` drive what survives in the view.

```json
{
 "v": 1,
 "span": [1,4],
 "splits": [0,3],
 "scoreKeys": ["pacing","tension","prose","dialogue","character","worldbuilding","clarity","hook"],
 "core": {"genre":"gothic coastal fantasy, quiet horror","premise":"A lighthouse keeper hears the harbour's death-bell ring out of season and sees a woman in a ghostly skiff.","stakes":"While the count is wrong the sea-stair stays open; whoever goes down never returns.","question":"t:isolde-descent","themes":["m:light","m:counting"]},
 "voice": {"pov":"close third, Mira","tense":"past","tone":"eerie, restrained, understated dread","notes":["short one-line paragraphs land each turn","patterns of three"]},
 "cast": {
   "c:mira": {"name":"Mira","desc":"Saltmere lighthouse keeper; dutiful, rational, guarded","imp":5,"ch":[1,4,4],"now":[4,"in the boat; sees Isolde's betrayal too late"],"goal":[1,"keep the lamp lit for the Harrow boats"],"facts":[[1,"heard the bell once as a child; told herself it was the tide"],[1,"climbs the tower with an oil can in each hand"]],"arc":[[1,"rationalises the bell; refuses to look down"],[2,"stops believing in the ordinary world"],[3,"confides in a stranger against instinct"],[4,"understands the stair; suspects Isolde too late"]]},
   "c:tobin": {"name":"Tobin","desc":"Mira's brother; their father's shoulders; counts under his breath","imp":4,"ch":[1,4,2],"now":[4,"revealed their father's secret; stopped counting"],"facts":[[4,"father told him the secret the night before he died"]],"arc":[[1,"anxious, slower than he used to be"],[4,"steady; speaks in their father's voice"]]},
   "c:edda": {"name":"Edda","aka":["Woman in the skiff"],"desc":"keeper before Mira's father; rowed into the harbour with an unlit lantern 40 years","imp":5,"ch":[1,4,3],"now":[4,"stands on step 112 of the sea-stair with an unlit lantern, waiting"],"facts":[[1,"woman standing in a grey skiff with no sail or oars, holding an unlit"],[2,"missing 40 years, never declared dead"],[4,"keeper for 30 years before she vanished"]]},
   "c:mira-father": {"name":"Mira's father","desc":"late lighthouse keeper; father of Mira and Tobin","imp":3,"ch":[1,4,3],"facts":[[2,"succeeded Edda as keeper"],[4,"told Tobin the beam is meant for Edda, not ships"]]},
   "c:oswin": {"name":"Oswin","desc":"Saltmere harbourmaster; careful, literal; trusts only his ledger","imp":3,"ch":[2,2,1],"now":[2,"will send for Mira if anything else appears"],"facts":[[2,"holds the only key to his office"],[2,"the ledger never says dead without a body"]]},
   "c:isolde": {"name":"Isolde","desc":"cartographer's daughter from the capital; precise, dry, a patient listener","imp":5,"ch":[3,4,2],"now":[4,"unhooded her lantern and stepped into the light to go down"],"goal":[4,"free her father from the stair"],"facts":[[3,"arrived on the noon coach with a trunk of maps, one day after the"],[3,"letter of introduction from a university nobody knows"],[4,"admits she opened the stair on purpose"]],"arc":[[3,"polite outsider who wins Mira's confidence"],[4,"betrays Mira for her father; sorry, and means it"]]},
   "c:isolde-father": {"name":"Isolde's father","desc":"cartographer of the old survey; 'never wrong about depth'","imp":4,"ch":[3,4,2],"now":[4,"on the sea-stair for 40 years, nearly at the top"],"facts":[[3,"measured the inner harbour at 12 fathoms"],[4,"went down during the old survey"]]}
 },
 "places": {
   "p:saltmere": {"name":"Saltmere","desc":"harbour town; reef beyond the harbour","imp":4,"ch":[1,1,1]},
   "p:lighthouse": {"name":"The lighthouse","desc":"Saltmere tower: spiral stair, lamp room, great lens","imp":5,"ch":[1,1,1],"facts":[[1,"the stair has always had 111 steps"]]},
   "p:harbour": {"name":"Saltmere harbour","desc":"still inner harbour; the drowned bell lies beneath","imp":5,"ch":[1,4,2],"facts":[[4,"true depth 12 fathoms at lowest tide"]]},
   "p:harrow": {"name":"Harrow","desc":"fishing village whose boats work past the reef","imp":1,"ch":[1,1,1]},
   "p:capital": {"name":"The capital","desc":"where Isolde and the coach come from","imp":1,"ch":[3,3,1]},
   "p:anchor-and-rope": {"name":"Anchor and Rope","desc":"inn where the coach stops","imp":1,"ch":[3,3,1]},
   "p:sea-stair": {"name":"The sea-stair","desc":"white-stone spiral stair under the harbour, a mirror of the tower stair","imp":5,"ch":[4,4,1],"facts":[[4,"descends past 12 fathoms, past any line's reach"]]}
 },
 "items": {
   "o:drowned-bell": {"name":"The drowned bell","desc":"bell under Saltmere harbour; rings twice a year and each time someone dies","imp":5,"ch":[1,4,3],"now":[4,"rang quick and bright, close below the boat"],"facts":[[1,"heard through stone and bone, not air"],[2,"Oswin heard it too and logged it"],[4,"a request, not a warning"]]},
   "o:ledger": {"name":"Oswin's ledger","desc":"huge green-leather harbour ledger recording every boat","imp":4,"ch":[2,2,1],"facts":[[2,"entry: 'Bell, third ringing, no season'"],[2,"'Edda' added overnight in a different ink"]]},
   "o:chart": {"name":"Isolde's chart","desc":"chart of Saltmere inner harbour","imp":3,"ch":[3,4,2],"facts":[[3,"centre reads 11 in fresh ink over a scraped-away 12"],[4,"Mira ties the altered figure to Isolde"]]},
   "o:edda-portrait": {"name":"Edda's portrait","desc":"painting beside the logbook in the lamp room","imp":2,"ch":[4,4,1],"facts":[[4,"same face as the woman on the stair"]]}
 },
 "groups": {
   "g:university": {"name":"The university","desc":"unheard-of university that vouched for Isolde","imp":2,"ch":[3,3,1]}
 },
 "lore": {
   "w:the-count": {"name":"The count","desc":"111 tower steps, one per year since the harbour was built; right count closes","imp":5,"ch":[4,4,1]},
   "w:bell-request": {"name":"The bell's request","desc":"the bell asks for a light; someone goes down with a lantern that dies","imp":5,"ch":[4,4,1]},
   "w:tower-light": {"name":"The tower's purpose","desc":"the beam is for Edda to climb by, not for ships; it must never","imp":5,"ch":[4,4,1]}
 },
 "motifs": {
   "m:light": {"name":"light","desc":"the beam finding things; lanterns that are unlit","imp":4,"ch":[1,1,1]},
   "m:counting": {"name":"counting","desc":"counting steps under the breath","imp":3,"ch":[1,1,1]},
   "m:one-more": {"name":"one unit deeper","desc":"the extra one: 112 steps, 12 fathoms, a third ringing","imp":4,"ch":[3,3,1]}
 },
 "threads": {
   "t:bell-third-ringing": {"name":"Why did the bell ring out of season, and who will die?","type":"mystery","status":"developing","imp":5,"ch":[1,4,3],"who":["o:drowned-bell"],"beats":[[1,"third ringing, no season"],[2,"Oswin logged it; 'Edda' written beneath"],[4,"the bell is a request for a light"]]},
   "t:extra-step": {"name":"Who is adding 'one more': a step, a fathom, a ringing?","type":"mystery","status":"resolved","imp":4,"ch":[1,4,3],"who":["p:lighthouse","c:tobin","o:chart","c:isolde"],"beats":[[1,"Tobin counts 112"],[3,"charts altered 12 to 11; Isolde: 'one unit deeper than it should be'"],[4,"Isolde added the step to open the stair"]]},
   "t:skiff-woman": {"name":"Who is the woman in the skiff?","type":"mystery","status":"resolved","imp":4,"ch":[1,4,3],"who":["c:edda"],"beats":[[1,"seen in the beam looking up at Mira; gone on the next sweep"],[2,"Edda also rowed out with an unlit lantern: likely the same woman"],[4,"she is Edda, on step 112"]]},
   "t:ledger-names": {"name":"Who is writing names into Oswin's locked ledger?","type":"mystery","status":"open","imp":4,"ch":[2,2,1],"who":["o:ledger","c:oswin"],"beats":[[2,"'Edda' in a different ink; office locked; one key"]]},
   "t:isolde-descent": {"name":"Isolde goes down to free her father: can the stair be closed again?","type":"main","status":"open","imp":4,"ch":[4,4,1],"who":["c:isolde","c:isolde-father","p:sea-stair"],"beats":[[4,"Isolde unhoods her lantern and steps into the light"]]},
   "t:edda-climb": {"name":"Edda climbs toward the light: what happens if she reaches the top?","type":"main","status":"open","imp":4,"ch":[4,4,1],"who":["c:edda","w:tower-light"],"beats":[[4,"Tobin: one day she would reach the top"]]}
 },
 "rels": {
   "c:mira|c:tobin": [4,"equals now; he carried their father's secret"],
   "c:mira|c:oswin": [2,"uneasy allies; he trusts the ledger, she trusts her eyes"],
   "c:isolde|c:mira": [4,"betrayal: Isolde used Mira to open the stair; sorry, and means it"],
   "c:isolde|c:isolde-father": [4,"she opened the stair to bring him home"]
 },
 "chs": {
   "1": {"sum":"The bell rings out of season; Tobin counts 112 steps on a 111-step stair; from the lamp room Mira sees a woman with an unlit lantern in a skiff, then","pov":"c:mira","at":["p:lighthouse"],"when":"night, day 1","phase":"inciting","imp":5,"scores":[8,8,8,7,7,8,9,9]},
   "2": {"sum":"Oswin's ledger denies the skiff but records the third ringing; below it 'Edda', a keeper missing 40 years, appears in another ink inside a locked office.","pov":"c:mira","at":["p:saltmere"],"when":"morning, day 2","phase":"rising","imp":4,"scores":[6,6,8,9,8,7,9,7]},
   "3": {"sum":"Isolde arrives to survey the bay: charts say 11 fathoms, her father measured 12, and the chart's 11 is fresh ink over a scraped 12. Mira confides everything.","pov":"c:mira","at":["p:saltmere","p:lighthouse"],"when":"noon to evening, day 2","phase":"rising","imp":4,"scores":[5,6,7,8,8,8,7,8]},
   "4": {"sum":"At low tide Isolde sounds 12 fathoms; the bell rings; the harbour floor is a spiral stair with Edda on step 112. Tobin reveals their father's secret. Isolde admits she","pov":"c:mira","at":["p:harbour","p:sea-stair"],"when":"pre-dawn, lowest tide, day 3","phase":"climax","imp":5,"scores":[8,9,8,8,9,9,8,9]}
 },
 "moved": {
   "c:skiff-woman": "c:edda"
 }
}
```

### 7.2 What the extractor returns for chapter 5 (the delta, 735 tokens; 475 by `chars/4`)

Only what changed. Notes are plain text, there are no `ch` tuples, and `name` appears only for new entities.
`c:aurel` declares `same: ["c:isolde-father"]` because chapter 5 is where the cartographer is finally named.

```json
{
 "cast": {
   "c:aurel": {"name":"Aurel","same":["c:isolde-father"],"now":"name written in the ledger; one of three lights climbing"},
   "c:isolde": {"now":"gone below; her name is in the ledger"},
   "c:edda": {"now":"one of three lights climbing"},
   "c:mira": {"now":"restored the count; keeps the light; watches the water, not the reef","arc":["accepts the light is for the climbers"]},
   "c:tobin": {"now":"pulled Mira back and rowed them to the jetty"},
   "c:oswin": {"now":"met them at the jetty holding the ledger like a shield"}
 },
 "items": {
   "o:ledger": {"now":"records the stair closed","facts":["Aurel and Isolde added in the same unknown ink","closing line in Mira's own hand: 'Stair closed. Count restored. Light enough to read by.'"]}
 },
 "places": {
   "p:lighthouse": {"facts":["111 steps again"]}
 },
 "lore": {
   "w:the-count": {"now":"restored to 111; stair closed"}
 },
 "motifs": {
   "m:light": {"facts":["'light enough to read by' closes the ledger and the book"]}
 },
 "threads": {
   "t:isolde-descent": {"status":"resolved","beats":["Isolde's lantern blazes; she is gone; the stair closes"]},
   "t:bell-third-ringing": {"status":"resolved","beats":["the bell stops"]},
   "t:ledger-names": {"beats":["Aurel and Isolde added in the same ink"]},
   "t:edda-climb": {"beats":["three small lights climbing far below"]},
   "t:mira-handwriting": {"name":"Why is the ledger's closing line in Mira's own handwriting?","type":"mystery","status":"hinted","imp":3,"who":["c:mira","o:ledger"],"beats":["Mira recognises her own hand"]}
 },
 "rels": {
   "c:mira|c:tobin": "he pulled her back from the water; partners in the keeping"
 },
 "chapter": {"sum":"Mira nearly follows Isolde; Tobin saves her. Oswin's ledger now lists Aurel and Isolde, and in Mira's own hand: stair closed, count restored. She relights the tower; three lights climb below.","pov":"c:mira","at":["p:harbour","p:lighthouse"],"when":"dawn to night, day 3","phase":"resolution","imp":5,"scores":[7,7,9,6,8,8,8,9]}
}
```

Code then stamps every note `[5, …]`, adds `ch: [5,5,1]` to each entity, files `"chapter"` under `chs["5"]`, and
records `span: [5,5]` and `splits: [4,4]`.

### 7.3 What the merge did (excerpt of map(1..5))

```json
{
 "span": [1,5],
 "cast": {
   "c:edda": {"name":"Edda","aka":["Woman in the skiff"],"desc":"keeper before Mira's father; rowed into the harbour with an unlit lantern 40 years","imp":5,"ch":[1,5,4],"now":[5,"one of three lights climbing"],"facts":[[1,"woman standing in a grey skiff with no sail or oars, holding an unlit"],[2,"missing 40 years, never declared dead"],[4,"keeper for 30 years before she vanished"]]},
   "c:aurel": {"name":"Aurel","aka":["Isolde's father"],"desc":"cartographer of the old survey; 'never wrong about depth'","imp":4,"ch":[3,5,3],"now":[5,"name written in the ledger; one of three lights climbing"],"facts":[[3,"measured the inner harbour at 12 fathoms"],[4,"went down during the old survey"]]}
 },
 "items": {
   "o:ledger": {"name":"Oswin's ledger","desc":"huge green-leather harbour ledger recording every boat","imp":4,"ch":[2,5,2],"now":[5,"records the stair closed"],"facts":[[2,"entry: 'Bell, third ringing, no season'"],[2,"'Edda' added overnight in a different ink"],[5,"Aurel and Isolde added in the same unknown ink"],[5,"closing line in Mira's own hand: 'Stair closed. Count restored. Light enough to read"]]}
 },
 "threads": {
   "t:ledger-names": {"name":"Who is writing names into Oswin's locked ledger?","type":"mystery","status":"open","imp":4,"ch":[2,5,2],"who":["o:ledger","c:oswin"],"beats":[[2,"'Edda' in a different ink; office locked; one key"],[5,"Aurel and Isolde added in the same ink"]]},
   "t:isolde-descent": {"name":"Isolde goes down to free her father: can the stair be closed again?","type":"main","status":"resolved","imp":4,"ch":[4,5,2],"who":["c:isolde","c:aurel","p:sea-stair"],"beats":[[4,"Isolde unhoods her lantern and steps into the light"],[5,"Isolde's lantern blazes; she is gone; the stair closes"]]},
   "t:mira-handwriting": {"name":"Why is the ledger's closing line in Mira's own handwriting?","type":"mystery","status":"hinted","imp":3,"ch":[5,5,1],"who":["c:mira","o:ledger"],"beats":[[5,"Mira recognises her own hand"]]}
 },
 "rels": {
   "c:aurel|c:isolde": [4,"she opened the stair to bring him home"]
 },
 "moved": {
   "c:skiff-woman": "c:edda",
   "c:isolde-father": "c:aurel"
 }
}
```

### 7.4 What the chapter-5 reviewer receives: view of map(1..4) at the default 2k budget

1,976 tokens (1,178 by `chars/4`): 4 entities in full, 9 stubs, 8 index lines, 10 dropped. Everything of
importance 4-5 that is still unresolved is there. The planted `o:ledger` and `t:ledger-names` are index lines, and
both are listed in `dormant`. Dropped: Mira's father, Oswin, three minor places, the portrait, the university, one
motif and the two resolved threads. Chapter 1 left the timeline. From 3k nothing is dropped, and from 3.8k the
whole map fits in full.

```json
{
 "v": 1,
 "span": [1,4],
 "scoreKeys": ["pacing","tension","prose","dialogue","character","worldbuilding","clarity","hook"],
 "core": {"genre":"gothic coastal fantasy, quiet horror","premise":"A lighthouse keeper hears the harbour's death-bell ring out of season and sees a woman in a ghostly skiff.","stakes":"While the count is wrong the sea-stair stays open; whoever goes down never returns.","question":"t:isolde-descent","themes":["m:light","m:counting"]},
 "voice": {"pov":"close third, Mira","tense":"past","tone":"eerie, restrained, understated dread","notes":["short one-line paragraphs land each turn","patterns of three"]},
 "scoreAvg": [6.8,7.3,7.8,8,8,8,8.3,8.3],
 "dormant": ["o:ledger","t:ledger-names"],
 "chs": {
   "2": {"sum":"Oswin's ledger denies the skiff but records the third ringing; below it 'Edda', a keeper missing 40 years, appears in another ink inside a locked office.","pov":"c:mira","at":["p:saltmere"],"when":"morning, day 2","phase":"rising","imp":4,"scores":[6,6,8,9,8,7,9,7]},
   "3": {"sum":"Isolde arrives to survey the bay: charts say 11 fathoms, her father measured 12, and the chart's 11 is fresh ink over a scraped 12. Mira confides everything.","pov":"c:mira","at":["p:saltmere","p:lighthouse"],"when":"noon to evening, day 2","phase":"rising","imp":4,"scores":[5,6,7,8,8,8,7,8]},
   "4": {"sum":"At low tide Isolde sounds 12 fathoms; the bell rings; the harbour floor is a spiral stair with Edda on step 112. Tobin reveals their father's secret. Isolde admits she","pov":"c:mira","at":["p:harbour","p:sea-stair"],"when":"pre-dawn, lowest tide, day 3","phase":"climax","imp":5,"scores":[8,9,8,8,9,9,8,9]}
 },
 "cast": {
   "c:mira": {"desc":"Saltmere lighthouse keeper; dutiful, rational, guarded","imp":5,"ch":[1,4,4],"now":[4,"in the boat; sees Isolde's betrayal too late"]},
   "c:edda": {"desc":"keeper before Mira's father; rowed into the harbour with an unlit lantern 40 years","imp":5,"ch":[1,4,3],"now":[4,"stands on step 112 of the sea-stair with an unlit lantern, waiting"]},
   "c:isolde": {"desc":"cartographer's daughter from the capital; precise, dry, a patient listener","imp":5,"ch":[3,4,2],"now":[4,"unhooded her lantern and stepped into the light to go down"]},
   "c:isolde-father": {"desc":"cartographer of the old survey","ch":[3,4,2]},
   "c:tobin": {"desc":"Mira's brother","ch":[1,4,2]}
 },
 "places": {
   "p:harbour": {"name":"Saltmere harbour","desc":"still inner harbour; the drowned bell lies beneath","imp":5,"ch":[1,4,2]},
   "p:sea-stair": {"name":"The sea-stair","desc":"white-stone spiral stair under the harbour, a mirror of the tower stair","imp":5,"ch":[4,4,1]},
   "p:lighthouse": {"name":"The lighthouse","desc":"Saltmere tower: spiral stair, lamp room, great lens","imp":5,"ch":[1,1,1]},
   "p:saltmere": {"desc":"harbour town","ch":[1,1,1]}
 },
 "items": {
   "o:drowned-bell": {"name":"The drowned bell","desc":"bell under Saltmere harbour; rings twice a year and each time someone dies","imp":5,"ch":[1,4,3],"now":[4,"rang quick and bright, close below the boat"],"facts":[[1,"heard through stone and bone, not air"],[2,"Oswin heard it too and logged it"],[4,"a request, not a warning"]]},
   "o:ledger": {"desc":"huge green-leather harbour ledger recording every boat","ch":[2,2,1]},
   "o:chart": {"desc":"chart of Saltmere inner harbour","ch":[3,4,2]}
 },
 "lore": {
   "w:bell-request": {"name":"The bell's request","desc":"the bell asks for a light; someone goes down with a lantern that dies","imp":5,"ch":[4,4,1]},
   "w:the-count": {"desc":"111 tower steps, one per year since the harbour was built; right count closes","imp":5,"ch":[4,4,1]},
   "w:tower-light": {"name":"The tower's purpose","desc":"the beam is for Edda to climb by, not for ships; it must never","imp":5,"ch":[4,4,1]}
 },
 "motifs": {
   "m:one-more": {"desc":"the extra one: 112 steps, 12 fathoms, a third ringing","ch":[3,3,1]},
   "m:light": {"desc":"the beam finding things","ch":[1,1,1]}
 },
 "threads": {
   "t:bell-third-ringing": {"name":"Why did the bell ring out of season, and who will die?","type":"mystery","status":"developing","imp":5,"ch":[1,4,3],"beats":[[4,"the bell is a request for a light"]]},
   "t:edda-climb": {"name":"Edda climbs toward the light: what happens if she reaches the top?","type":"main","status":"open","imp":4,"ch":[4,4,1],"beats":[[4,"Tobin: one day she would reach the top"]]},
   "t:isolde-descent": {"name":"Isolde goes down to free her father: can the stair be closed again?","type":"main","status":"open","imp":4,"ch":[4,4,1],"beats":[[4,"Isolde unhoods her lantern and steps into the light"]]},
   "t:ledger-names": {"name":"Who is writing names into Oswin's locked ledger?","status":"open","ch":[2,2,1]}
 },
 "rels": {
   "c:mira|c:tobin": [4,"equals now; he carried their father's secret"],
   "c:isolde|c:mira": [4,"betrayal: Isolde used Mira to open the stair; sorry, and means it"]
 }
}
```

With this view and no other context, the chapter-5 reviewer can:

- recognise the ledger's new names as the **payoff of a chapter-2 plant** that `dormant` flagged;
- check that "three small lights" (Edda, Isolde, and her still-unnamed father, `c:isolde-father`) fits
  `t:edda-climb` and `t:isolde-descent`;
- see that Mira's relighting of the tower honours `w:tower-light` and `w:the-count`;
- compare chapter 5's pacing and tension with `scoreAvg` and with chapter 4's climax scores.

## 8. What this gives a chapter-65 reviewer

| Situation in chapter 65 | What in the map makes it reviewable |
|---|---|
| A dagger from chapter 4 reappears | `o:dagger` with `ch:[4,4,1]`, a `facts` entry `[4,"…"]`, listed in `dormant` → the reviewer can praise the callback, or flag it if `now` says it was destroyed in chapter 30 |
| A thread only hinted at becomes central | `status:"hinted"` with its first beat kept → the reviewer checks that the build-up was earned |
| A minor character returns after 40 chapters | stub or index entry with `desc` and `ch` → recognised rather than treated as new |
| A dead character speaks | `now:[52,"killed by c:oren"]` → continuity error |
| Someone acts against their development | `arc` (first + last 3 beats) and `goal` → "out of character?" |
| A magic or world rule is broken | `lore` entry with `desc` and `facts` |
| POV, tense or tone drifts | `voice` baseline and each chapter's `pov` |
| Timeline contradiction | `when` on recent chapters, `facts` with chapter stamps |
| Pacing sags | `scoreAvg` and the last 3 chapters' `scores` and `phase` |
| Relationship beats | `rels` `[ch, "state now"]` |

## 9. Legend for the prompts (220 tokens, sent with every call)

Generated from the schema (`legend` strings of the fields, kinds and sections), so a new field or kind documents
itself to the AI. The extraction prompt carries it too, because the extractor reads the same view.

```text
STORY MAP: JSON memory of every earlier chapter. Chapter numbers are reading order.
IDs: c=character p=place o=item g=group w=world rule m=motif t=plot thread. An ID always means that entity, never the plain word.
aka = other names
imp 1-5 = importance to the story (5 = core)
ch = [first chapter, last chapter, chapters present]
now/goal = [chapter, latest state]
facts/arc/beats = [[chapter, note]], earliest first, middle may be trimmed
threads: status hinted|open|developing|resolved
who = IDs involved
rels "idA|idB" = [chapter, relationship now]. chs = per chapter: sum, pov, at, when, phase, imp, scores (1-10, order in scoreKeys); parts = passages when a chapter was split.
scoreAvg = book average so far. dormant = planted items/threads unseen for a while: watch for callbacks and payoffs.
Entries may be abridged: missing detail means unknown, not absent from the book.
```

Key names are plain English words (`desc`, `facts`, `status`). In real tokenizers they cost about the same as
one-letter keys, and they make the map largely self-explanatory to the AI.

## 10. Decisions

| # | Topic | Decision |
|---|---|---|
| 1 | Pass-1 mode | **Sequential extraction** builds the map: each extractor sees the view of the map so far, so it reuses IDs, advances existing threads and writes `same` links. **The review pass (pass 2) runs concurrently.** |
| 2 | Memory budget | The map's share of each prompt will be a **configurable percentage, set per manuscript at upload** (e.g. chapter 70%, prompt 10%, memory map 20%). Chapters are then split against the selected model's context using those shares. **This is a separate task.** Until then the strategy uses a test budget: 2,000 tokens, at most 40% of what the model can take in (`budget` in the config; `createMemoryMapModule({ budgetPolicy })` is where the task plugs in). |
| 3 | Score keys and extensibility | The 8 score keys are accepted. Adding score keys, legend lines, fields or whole entity kinds must be **a data change, not a code change** (§10.1). Pass 1 writes map scores; pass 2's review scores remain the report's numbers. |
| 4 | Granularity | References use **chapter numbers**. A chapter that is too large for the context is split into parts. Part deltas merge under the same chapter, and the map notes the split **only when it happens** (`chs["7"].parts = 3`; absent means one part). |
| 5 | Storage | Each passage's **delta is the source of truth**; prefix maps are folded on demand and cached. An edited chapter is re-extracted and re-folded. |

### 10.1 Extensibility: the map schema as data

Merge, view, the legend, the extraction guide and validation are all driven by the `schema` section of
`config/memory-map.config.json`, not by hard-coded field names. An excerpt:

```json
{
  "scoreKeys": ["pacing", "tension", "prose", "dialogue", "character", "worldbuilding", "clarity", "hook"],
  "kinds": {
    "cast":    { "prefix": "c", "label": "character",   "named": true,  "fields": ["name", "aka", "desc", "imp", "ch", "now", "goal", "facts", "arc"] },
    "threads": { "prefix": "t", "label": "plot thread", "named": false, "fields": ["name", "type", "status", "imp", "ch", "who", "beats"] }
  },
  "fields": {
    "imp":   { "type": "int",   "merge": "max",     "range": [1, 5], "legend": "imp 1-5 = importance to the story (5 = core)" },
    "now":   { "type": "note",  "merge": "stamped", "words": 14, "legend": "now/goal = [chapter, latest state]" },
    "facts": { "type": "notes", "merge": "notes",   "keep": [1, 3], "words": 14, "legend": "facts/arc/beats = [[chapter, note]], earliest first, middle may be trimmed" }
  }
}
```

- Each field names one of a small, fixed set of **merge rules**: `latest`, `max`, `union`, `stamped`, `notes`, `span`.
  Adding a field means adding one entry that picks a rule, and listing it in the kinds that have it.
- Adding a kind means adding one entry to `kinds`: its prefix, label and fields.
- Adding a score key means appending to `scoreKeys`. Older maps whose arrays are shorter read the missing scores
  as "not scored".
- The legend and the extraction guide are **generated from the schema**, so a new key or kind documents itself to
  the AI.
- The config is validated when it loads, with every problem listed. `version` increases when a change is not
  backwards compatible; stored deltas are then re-folded under the new schema.

## 11. Limits and caveats

- **It is memory, not the manuscript.** Exact wording echoes survive only if the extractor recorded them *and*
  the budget lets them through. "Climbs the tower with an oil can in each hand" is a chapter-1 fact on `c:mira`. It
  reaches the chapter-5 reviewer, who can then spot the bookend, from a 3k budget for this book, but not in the 2k
  view above, where Mira is a stub. The extraction prompt asks for recurring concrete images.
- **Word caps cut, they do not summarise.** Text longer than its cap is cut at the cap (§7). The extraction prompt
  states the caps; a model that ignores them loses the ends of its notes.
- **The map is only as good as the extractor's discipline:** ID rules, word caps, honest `imp`. If the AI rates
  everything 5, ranking stops working. The prompt gives calibration guidance, and code caps a delta at five
  entities rated 5.
- **`imp` never goes down.** Staleness is handled by recency in the ranking, not by demotion.
- **Token counts are estimates.** The view's unit (§6) over-counts JSON on purpose, so views stay within budget;
  it also means a view uses less of a real prompt than its budget suggests.
- **Cost: two passes make reviews faster, not cheaper.** Each passage is read twice (extract and review), each call
  carries the map, and each extraction writes a delta. In the simulations two-pass costs about three times as much
  as `one-pass-memory`. The strategy's `plan()` prices both passes, so estimates never under-reserve (in the tests and
  simulations the actual cost has stayed within the estimate).
- **The generated books under-state real maps** (§6): the oracle writes lean deltas with no `core`, `voice`,
  scores or time markers. Expect a real model's stored map to be larger. The budget, not the map, decides the
  prompt's size.
- **Budgets in §6 are illustrative.** Per-manuscript memory percentages are a separate task (decision 2).
