# Memory map module

The story memory map as an **app module**. It adds the `two-pass-memory` strategy:

- **Pass 1 (extract)** reads the passages in order and records what each establishes as a *delta*. Code folds the
  deltas into a *map* of the whole story so far: characters, places, items, groups, world rules, motifs, plot
  threads, relationships and a per-chapter timeline.
- **Pass 2 (review)** reviews the passages concurrently, each with a budgeted *view* of the map of everything before
  it.

Design: [docs/memory-map.md](../../docs/memory-map.md). Plan and decisions (all accepted):
[docs/memory-map-module.md](../../docs/memory-map-module.md).

## Plugging in and out

```js
// src/app.js
export function defaultModules() {
  return [createMemoryMapModule()];                 // remove this entry to switch the feature off
}

createApp({ modules: [] });                          // an app without it
createApp({ modules: [createMemoryMapModule({ config: { strategy: { concurrency: 8 } } })] });
```

- **Switched off:** `two-pass-memory` is not listed by `GET /strategies`, the memory routes answer 404, and
  everything else works unchanged.
- **Stored data survives:** the module's stored rows are kept while it is off.
- **Guard tests** (`test/memoryMapModule.test.js`): only `src/app.js` imports this folder, and this folder imports
  only generic parts of the app.

## Layout

| Path | Role |
|---|---|
| `index.js` | `createMemoryMapModule(options)`: the `AppModule`; re-exports the core API; `module.service` once the app is built |
| `service.js` | `MemoryMapService`: map, view and deltas of a run, in-process (the routes are thin adapters over it) |
| `config.js` | loads and validates `config/memory-map.config.json` (overrides are deep-merged) |
| `core/` | **pure** map logic: no I/O, no store, no providers, no clock |
| `core/schema.js` | compiles the schema descriptor: kinds, fields, merge rules, enums |
| `core/delta.js` | `parseDelta`: untrusted model output → clean delta + warnings |
| `core/merge.js` | `merge`, `fold`: field rules, identity (`same`, name matching), reference rewriting |
| `core/view.js` | `buildView`: ranked, tiered, budgeted projection for prompts; `dormant`; score averages |
| `core/legend.js`, `core/summary.js`, `core/validate.js`, `core/tokens.js`, `core/text.js`, `core/map.js` | legend from the schema, the small summary for reports, structural checks, token estimate, text helpers, map shape |
| `strategy/twoPassMemory.js` | the strategy: `plan`, `splitBudget`, `validateOptions`, `run` (extract chain + review pool) |
| `strategy/budget.js` | the test memory budget policy (replaceable) |
| `strategy/limiter.js` | concurrency pool; a task queued `first` takes the next free slot |
| `prompts/templates.js` | `memory-extract-v1` (task `extract`), `beta-reader-map-v1` (task `review`), generated schema guide |
| `storage/repository.js` | `memoryDeltas` (source of truth) and `memoryMaps` (final maps) |
| `http/routes.js` | `/runs/:id/memory`, `/memory/view`, `/memory/deltas` |
| `report/section.js` | the "Story memory" report section |
| `mock/extractor.js` | offline heuristic extractor taught to the mock provider |

## Core API

```js
import { createMemoryMap, loadMemoryMapConfig } from './memoryMap/index.js';
const mm = createMemoryMap(loadMemoryMapConfig());          // or loadMemoryMapConfig({ view: { recentChapters: 2 } })

const { delta, warnings } = mm.parseDelta(modelText, { chapter: 7, split: 12, part: 1, parts: 2 });
let map = mm.merge(mm.empty(), delta);                    // throws ConflictError if split 12 is already in the map
map = mm.fold(deltas);                                    // deltas folded in split order
const { view, tokens, tiers } = mm.view(map, { budgetTokens: 2000 });
mm.legend();                                              // text explaining the map to a model
mm.summarize(map);                                        // { characters: {name: chapters}, places: {...}, recentEvents: [...] }
mm.validate(map);                                         // structural problems, [] when well formed
mm.estimateTokens(view);                                  // the count budgets are enforced with
```

Guarantees (tested):

- **Merging is pure and linear.** It refuses a split twice or out of order, and grouping does not matter:
  `merge(fold(a), fold(b))` equals `fold(a + b)`.
- **Identity is consistent.** Explicit links (`same`, earlier `moved`) always win over name matching. Name matching
  only merges when exactly one entity matches.
- **Views stay in budget.** `view` never exceeds `budgetTokens` under `estimateTokens`, which is the larger of
  "one token per word and punctuation mark" and "characters / 4".
- **Ground truth matches.** With a perfect extractor (the BibleOracle) over a generated 65-chapter book, every
  entity's `[first, last, present]` matches the ground truth, every reveal is unified, and every thread ends with
  its true status.

## Configuration: `config/memory-map.config.json`

| Section | Controls |
|---|---|
| `schema` | version, `scoreKeys`, `scoreRange`, `resolvedStatus`, `kinds` (prefix, label, named, fields), `fields` (type, merge rule, word caps, limits, legend line), the `chapter`, `core` and `voice` sections, `rels` word cap, `maxIdLength`, legend text |
| `delta` | `defaultImportance`, `maxCoreEntities` (importance-5 entities per delta), `maxOutputTokens` (extraction output cap) |
| `summary` | which kinds are "characters" and "places" for reports, how many recent events |
| `view` | recent and older chapters, timeline share, tier shares, stub fields, ranking weights, what counts as planted, the dormant rule |
| `report` | `listSize` of the Story memory section |
| `budget` | the test memory budget: `memoryTokens`, `maxShareOfAvailable`, `minimumTokens` |
| `strategy` | default and maximum `concurrency` |

**Adding a field, a kind or a score key is a config edit.** Parsing, merging, views, the legend and the extraction
prompt's schema guide all follow the descriptor; a test adds a `vehicles` kind, an `owner` field and a `humour`
score through config alone.

Field types and merge rules:

| Type | Merge rule | Meaning |
|---|---|---|
| `text`, `enum` | `latest` | newer non-empty value wins; for named kinds an old `name` becomes an alias |
| `texts`, `refs` | `union` | joined, de-duplicated, capped at `max` |
| `int` | `max` (or `latest`) | highest value wins (importance never drops) |
| `span` | `span` | `ch = [first, last, chapters present]`; parts of one chapter count once |
| `note` | `stamped` | `[chapter, text]`, the higher chapter wins |
| `notes` | `notes` | `[[chapter, text]]`, de-duplicated, first `keep[0]` + last `keep[1]` kept |

## The strategy

| | |
|---|---|
| Name | `two-pass-memory` |
| Passes | `extract` (sequential), `review` (concurrent) |
| Options | `concurrency`: provider calls in flight at once, extraction included; 1 to `strategy.maxConcurrency`, default `strategy.concurrency` |
| Chapter numbers | position in the detected chapters (a "Front Matter" chapter counts), decision D7 |
| Split budget | room for the larger of the two prompts plus the memory budget, so it has its own split set |
| Memory budget | `min(budget.memoryTokens, maxShareOfAvailable × (context − output − prompt))`, at least `minimumTokens` |
| Estimate | per split: an extract call (output at `delta.maxOutputTokens`) + a review call (full output) |
| Failure | a permanent failure stops new work, lets running calls finish, fails the run |
| Result | final map stored; `run.finalMemory = summarize(map)` |

**Replacing the budget policy.** The per-manuscript percentage task replaces the budget policy:
`createMemoryMapModule({ budgetPolicy: (model, { overheadTokens }) => tokens })`.

## HTTP

| Method | Path | Returns |
|---|---|---|
| GET | `/runs/:id/memory` | `{ runId, status, through, deltas, span, map }`: the final map, the map so far while running, or `?through=<chapter>` for chapters 1..n |
| GET | `/runs/:id/memory/view` | `{ runId, through, budgetTokens, tokens, tiers, view }`: what a prompt would get (`?through=`, `?budget=`, default the run's memory budget) |
| GET | `/runs/:id/memory/deltas` | `{ runId, status, deltas: [{ splitId, globalIndex, chapter, part, parts, warnings, modelKey, promptVersion, delta }] }` |

`409` for runs of strategies without a map, `400` for bad `through` or `budget`, `404` for unknown runs, or for every
route when the module is switched off.

## Offline models

- **The mock provider** learns the `extract` task from this module: a heuristic that finds recurring capitalised
  names, names after place prepositions and the first sentence, and reuses kinds and IDs from the map in the
  prompt. It makes any manuscript runnable offline; it is not a quality reference.
- **The replay provider** answers `extract` prompts only from `extract:<hash>` recordings, and falls back to the mock
  otherwise.
- **For exact tests,** `test/support/story/oracle.js` (the BibleOracle) writes the deltas a perfect extractor would
  write for a generated story, including alias IDs before a reveal and `same` at the reveal.
