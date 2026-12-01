# Memory map module: implementation plan

Status: **implemented** (milestones M1-M4 in [§13](#13-work-plan)). All decisions in [§12](#12-decisions-to-take)
were accepted with their recommendations. What changed while building is listed in [§15](#15-as-built-changes-from-the-plan).
Module documentation: [src/memoryMap/README.md](../src/memoryMap/README.md). Next: `npm run simulate`
([§11](#11-what-this-prepares-for-npm-run-simulate)).

Builds on [memory-map.md](memory-map.md) (the data design and its agreed decisions) and [known-issues.md](known-issues.md).

## 1. Summary

- **What.** A self-contained **memory map module** that adds the `two-pass-memory` strategy:
  - pass 1 extracts a delta from each passage in sequence;
  - code folds the deltas into the map;
  - pass 2 reviews passages concurrently, each with a budgeted view of everything before it.
- **Modular.** Everything lives in `src/memoryMap/`: the pure map library, the strategy, its prompts, its storage,
  its HTTP routes, its report section and its offline extractor. The app sees one thing, `createMemoryMapModule()`,
  registered in one list in `src/app.js`. Removing it from that list removes the feature and nothing else changes.
  A test keeps it that way.
- **Outside the module:** a handful of **generic seams** the app needs anyway (§6). These are module registration,
  strategy-specific split budgets, a general provider-call helper, per-task output caps, strategy options and
  task-aware replay. They also fix [known issue 5](known-issues.md#5-splits-are-reused-for-a-model-whatever-budget-they-were-cut-for-fixed)
  and the two problems found while writing this plan.
- **Untouched:** `one-pass-memory` and today's reports behave exactly as now.

## 2. What is already decided

| Source | Decision |
|---|---|
| memory-map.md (TL;DR, §3-4) | One JSON shape for delta, stored map and view. Code merges, never the AI. Typed IDs. Everything carries chapter numbers. |
| memory-map.md §5-6 | Merge rules and the tiered, budgeted view, as prototyped. |
| Decision 1 | Pass 1 is **sequential** and sees the view of the map so far. Pass 2 is **concurrent**. |
| Decision 2 | The memory share per prompt becomes a per-manuscript percentage set at upload, in a **separate task**. Until then there is a test budget. |
| Decision 3 | 8 score keys. New score keys, legend lines, fields or kinds are **data changes** (schema descriptor). Pass 2 scores remain the report's scores. |
| Decision 4 | References use chapter numbers; `parts` is recorded only when a chapter is split. |
| Decision 5 | Deltas are the source of truth; prefix maps are cached. |

## 3. Architecture

### 3.1 Layers

```text
 HTTP routes ─┐            (module routes: /runs/:id/memory…)
 CLI ─────────┼─▶ RunService ──▶ StrategyRegistry ──▶ two-pass-memory strategy ──▶ memory map core (pure)
              │       │                                   │    │                      parseDelta · merge · view
              │       │                                   │    └─▶ repository ──▶ store (module collections)
              │       └─▶ JobRunner · UsageLedger · BudgetGuard (unchanged)
              └─▶ ProviderRegistry ◀── module teaches the mock provider the "extract" task
```

- **Core:** `src/memoryMap/core/` has no I/O, no store, no providers and no clock. Given the same inputs it returns
  the same outputs. It is the part other strategies could reuse later.
- **Glue:** the strategy, repository, routes, prompts and report section wire the core into the app's existing
  machinery. That machinery is jobs with retries and idempotency, the usage ledger and budget reservations.

### 3.2 The plug-in contract

A new, small extension point, following the architecture rule "one interface, one registry, one example":

```js
/**
 * @typedef {object} AppModule
 * @property {string} name
 * @property {Record<string, string>} [collections]   store collections it owns: name → id prefix
 * @property {Record<string, PromptTemplate>} [templates]
 * @property {(deps: object) => Strategy[]} [strategies]
 * @property {(app: object) => Route[]} [routes]
 * @property {(app: object) => void} [register]       anything else, e.g. teach the mock provider a task
 */

// src/app.js
export const DEFAULT_MODULES = () => [createMemoryMapModule()];
export function createApp(options = {}) {
  const modules = options.modules ?? DEFAULT_MODULES();
  // collections → templates → strategies → routes → register(), in that order
}
```

- **Plug out:** `createApp({ modules: [] })`, or delete the line from `DEFAULT_MODULES`.
  - `two-pass-memory` disappears from `GET /strategies`.
  - The memory routes answer 404.
  - Existing stored data is kept (§7).
- **Guard tests:**
  - **Boundary test.** Only `src/app.js` may import `src/memoryMap/`. The module may only import the generic
    parts of the app: `shared/`, errors, prompt builder types and cost helpers.
  - **Plug-out test.** The full test suite passes with `modules: []`, and an app without the module serves every
    existing endpoint unchanged.

### 3.3 Module layout

```text
src/memoryMap/
  index.js                 createMemoryMapModule(options) → AppModule; re-exports the core API
  core/
    config.js              load + validate config/memory-map.config.json (schema descriptor, caps, view, budget)
    schema.js              normalised descriptor: kinds, fields, merge rules, enums, score keys
    ids.js                 slug rules, kind prefixes, ID validation
    delta.js               parseDelta(): untrusted AI output → clean delta + warnings
    merge.js               merge(), fold(): the rules of memory-map.md §5, driven by the descriptor
    view.js                view(): tiered, budgeted projection (memory-map.md §6), dormant list, score averages
    legend.js              legend text, generated from the descriptor
    tokens.js              JSON-aware token estimate used to enforce view budgets
    summary.js             summarize(map): the legacy {characters, places, recentEvents} shape for reports
  strategy/twoPassMemory.js  plan() and run(): the extract chain + concurrent review pipeline
  prompts/templates.js     memory-extract-v1 (task "extract"), beta-reader-map-v1 (task "review")
  storage/repository.js    deltas and final maps in the module's collections
  http/routes.js           GET /runs/:id/memory, …/view, …/deltas
  report/section.js        "Story memory" section (decision D14)
  mock/extractor.js        offline heuristic extractor for the mock provider (decision D15)
config/memory-map.config.json
```

### 3.4 A two-pass run, step by step

```text
time ──────────────────────────────────────────────────────────────────▶
extract   [E1][E2][E3][E4][E5]              one at a time; En sees view(map before n)
review    [R1─────────]                     R1 needs no memory: starts at once
              [R2─────────]                 Rn starts as soon as E(n-1) is folded in
                  [R3─────────]             at most `concurrency` calls in flight, extraction included (D9)
                      [R4─────────]
                          [R5─────────]
```

1. `startRun` estimates both passes, reserves the money, and creates the run with one `extract` job and one
   `review` job per split.
2. `run()` walks the splits in order. For split *s* it takes the current map value (the map before *s*) and does
   two things:
   - queues the **review** of *s* with that map;
   - runs the **extract** of *s* with that map, waits for it, parses the delta and folds it in.
3. Jobs keep today's semantics: retries with backoff, billing through the ledger, and succeeded jobs skipped on
   re-execution.
4. When every review settles, the strategy:
   - saves the final map;
   - returns `{ memory: summarize(map) }` as `run.finalMemory`, the legacy shape the report and CLI already read.
5. **Failure (D8):** a permanent failure stops new work, lets in-flight reviews finish and be recorded, then fails
   the run. The reservation is released as today.

## 4. The core API

```js
import { createMemoryMap, loadMemoryMapConfig } from './memoryMap/index.js';

const mm = createMemoryMap(loadMemoryMapConfig());     // or an override object, merged over the file

mm.empty()                                             // → Map
mm.parseDelta(text, { chapter: 7, part: 2, parts: 3, split: 12 })
                                                       // → { delta, warnings[] }; throws MalformedDelta (retryable)
mm.merge(map, delta)                                   // → new Map; throws on a split already merged
mm.fold(deltas)                                        // → Map, linear in split order
mm.view(map, { budgetTokens: 1200, chapter: 8 })       // → { view, tokens, tiers: {full, stub, index, dropped} }
mm.legend()                                            // → string, from the descriptor
mm.summarize(map)                                      // → { characters: {name: chapters}, places: {…}, recentEvents: [] }
mm.estimateTokens(value)                               // → number (pessimistic, see D11)
mm.validate(map)                                       // → problems[]
```

Rules for the core:

- **All functions are pure.** Maps are never mutated.
- **The code knows merge rules, not fields.** `merge`, `view`, `parseDelta` and `legend` read the schema
  descriptor. Adding a score key, a field or an entity kind is a config edit. A test adds a kind and a field
  through config only and checks they are parsed, merged, viewed and explained in the legend.
- **`parseDelta` treats AI output as untrusted:**
  - tolerant JSON (code fences);
  - unknown kinds and fields dropped;
  - IDs validated against `^<prefix>:[a-z0-9-]+$` for their kind;
  - enums checked;
  - text cut to its word caps and lists to their caps;
  - every note stamped with the current chapter;
  - `ch` tuples ignored (code computes them);
  - at most N new importance-5 entities per delta (config), the rest clamped to 4.

  Everything dropped is listed in `warnings`, stored with the delta. Unusable output is a retryable
  `malformed_response`, billed like today.
- **Folding is per split, in split order (D6).**
  - The `span` is in chapters; internally the map also tracks covered split indices, and re-merging a covered
    split throws.
  - `seen` counts distinct chapters, so three parts of one chapter count once.
  - `chs[n].parts` appears only when `parts > 1`.

## 5. Configuration: `config/memory-map.config.json` (D5)

One file with one purpose per section, validated the same way as `config/story-generator.config.json` (every
problem at once, with its path):

```json
{
  "version": 1,
  "schema": {
    "scoreKeys": ["pacing","tension","prose","dialogue","character","worldbuilding","clarity","hook"],
    "kinds":  { "cast": {"prefix":"c","label":"character","named":true,"fields":["name","aka","desc","imp","ch","now","goal","facts","arc"]}, "…": {} },
    "fields": { "desc": {"merge":"latest","words":12}, "facts": {"merge":"notes","keep":[1,3],"words":12,"legend":"…"}, "…": {} },
    "enums":  { "status": ["hinted","open","developing","resolved"], "type": ["main","sub","mystery","romance","conflict","setup"], "phase": ["…"] }
  },
  "delta":    { "maxNewCoreEntities": 3, "maxOutputTokens": 1500 },
  "view":     { "recentChapters": 3, "olderChapters": 8, "timelineShare": 0.35, "tiers": {"full":0.45,"stub":0.85,"index":0.97}, "plantedBonus": 10, "dormantGap": 0.1 },
  "budget":   { "memoryTokens": 1200, "maxShareOfAvailable": 0.4 },
  "strategy": { "concurrency": 4, "maxConcurrency": 16 }
}
```

## 6. Changes outside the module (generic seams)

Each change is small, backwards compatible and covered by its own test. None mentions the memory map.

| File | Change | Why |
|---|---|---|
| `src/app.js` | `modules` option and `DEFAULT_MODULES`; apply each module's collections, templates, strategies, routes, `register()` | the plug-in contract (§3.2) |
| `src/storage/memoryStore.js` | `defineCollection(name, prefix)`; `importState` keeps collections it does not know | module-owned data; unplugging a module must not delete its rows from a JSON store (D2) |
| `src/manuscript/manuscriptService.js` | splits stored with `maxTokens` and reused only for the same `(manuscript, model, maxTokens)` | **known issue 5**: two strategies with different budgets must not share splits |
| `src/runs/runService.js` | strategy-provided split budget (`strategy.splitBudget(model, prompts)`, default = today's) | two-pass has two templates and its own memory budget |
| | `plan()` receives `prompts` to price each template's overhead | estimates must cover both passes |
| | `ctx.callProvider(job, attempt, prompt, { parse, maxOutputTokens })`; `callReview` becomes a wrapper | extraction responses are parsed differently |
| | `startRun({…, options})`, checked by `strategy.validateOptions`, stored on the run | per-run `concurrency` (D9) |
| | `getRun` adds `jobsByPass: {extract: {...}, review: {...}}` (existing `jobs` unchanged) | progress of each pass, for the API and simulate |
| | runs, reports and contexts use the run's split set (`run.splitTokens`) | follows from the split fix |
| | `availableModels` marks a model `supported: false` with a reason instead of throwing | **found while planning:** today one too-small model makes `GET /models?manuscriptId=` fail for every model |
| `src/ai/providers/providerRegistry.js` | `CompletionRequest.maxOutputTokens` (optional) | extraction calls are capped (D12), and the estimate uses the cap |
| `src/ai/providers/mockProvider.js` | `registerTask(task, handler)`; honours `maxOutputTokens` | the module teaches it `extract` (D15) |
| `src/ai/providers/replayProvider.js` | looks up recordings by `task` + passage hash; review recordings keep working | **found while planning:** today it answers an extraction prompt with a recorded review |
| `src/http/routes.js` | `POST /runs` passes `options`; module routes are appended | §8 |
| `src/cli.js` | `--strategy two-pass-memory` works with no change; `--concurrency` passes the option | convenience |

## 7. Storage

Two collections, owned and registered by the module (D2):

| Collection | Record | Notes |
|---|---|---|
| `memoryDeltas` (`mmd`) | `runId, splitId, globalIndex, chapter, part, parts, delta, warnings, modelKey, schemaVersion, promptVersion, contentHash, createdAt` | **source of truth.** The cache-key fields are recorded now so reuse across runs can come later (D4) |
| `memoryMaps` (`mmp`) | `runId, map, span, createdAt` | the final map, one per completed run |

- **Prefix maps are not stored (D3).** Folding 65 deltas takes milliseconds, so `GET …/memory?through=n` folds on
  demand, with a small in-memory cache.
- **Why not store them:** storing a snapshot per chapter would make the JSON file store rewrite megabytes on every
  write. It already rewrites the whole file each time.
- **`run.finalMemory` stays light.** It keeps today's small shape (built by `summarize`), so `GET /runs/:id`, the
  report and the CLI are unaffected. The full map is served by the memory routes.

## 8. HTTP API

| Method | Path | Change |
|---|---|---|
| GET | `/strategies` | lists `two-pass-memory` when the module is on (no code change) |
| GET | `/models?manuscriptId=&strategy=two-pass-memory` | per-model estimates for both passes; too-small models get `supported: false, reason` |
| POST | `/manuscripts/:id/estimate` | `{ modelKey, strategy: "two-pass-memory" }`; `calls` = 2 × splits, with `byPass` totals |
| POST | `/runs` | `{ manuscriptId, modelKey, strategy: "two-pass-memory", options: { concurrency: 6 } }`; bad options → 400 |
| GET | `/runs/:id` | adds `jobsByPass` |
| GET | `/runs/:id/memory` | **new.** The final map, or while running the map so far. `?through=<chapter>` gives the prefix map |
| GET | `/runs/:id/memory/view` | **new.** `?through=&budget=` gives the exact view a prompt would get, with its token count and tiers |
| GET | `/runs/:id/memory/deltas` | **new.** Each split's delta with its chapter, part and parse warnings |

Memory routes on a run of a strategy without a map return `409 CONFLICT` ("Run run_0003 uses one-pass-memory; it
has no memory map"). With the module off they do not exist (404).

Example: `GET /runs/run_0007/memory?through=4` while the run is still going:

```json
{ "runId": "run_0007", "status": "running", "through": 4, "span": [1, 4], "splits": 5,
  "map": { "v": 1, "span": [1, 4], "scoreKeys": ["…"], "cast": { "c:mira": { "desc": "…", "imp": 5, "ch": [1, 4, 4] } } } }
```

## 9. Prompts

- **`memory-extract-v1`** (task `extract`):
  - **Role.** A story archivist, not a reviewer. It outputs a **delta only**, as JSON.
  - **Rules** (prompt text and code agree): ID rules; reuse IDs from the map view; `same` for reveals; only what
    this passage introduces or changes; word caps; an importance scale with calibration guidance; record recurring
    concrete images (memory-map.md §11).
  - **The schema summary is generated from the descriptor**, so a new field reaches the prompt with no template
    change.
  - **Inputs:** manuscript title, chapter *n* of *N* with its title, part *k* of *K*, the map view, the passage.
- **`beta-reader-map-v1`** (task `review`): today's reviewer prompt plus:
  - the legend and the map view;
  - "Use the story map for continuity, callbacks and payoffs; flag contradictions."
  - The response is today's review JSON, with no `memory` part (D13).

## 10. Testing

| Layer | Tests |
|---|---|
| Core | `parseDelta` fuzzing (junk, wrong prefixes, huge strings, injected instructions, duplicate IDs); merge rules one by one; unification (`same` chains, name match, **ambiguous** name match does not merge); part folding and `seen`; view never exceeds its budget across generated maps; tiers and `dormant`; extensibility through config only |
| Ground truth | A test-only **BibleOracle** turns a generated story's bible into correct deltas, then folds them. The map must match the bible: every entity with the right first and last chapters, reveals unified, dormant plants listed at the right chapters, thread statuses. Runs at 65 chapters. |
| Strategy | With the mock provider and generated stories: job counts per pass; **ordering** (review *n* never starts before extract *n-1* is folded); the **concurrency limit** (latency-injected mock); retries; permanent extract and review failures (D8); budget invariants (spend ≤ reservation, nothing left held) |
| API | every route in §8 (including live prefix maps during a run), 400 and 409 cases, an upload through `npm run story -- --http` |
| Modularity | the boundary test and the plug-out test (§3.2); a JSON store written with the module on, then loaded with it off and back on, keeps the memory rows |
| Regression | one-pass reports for the samples and generated stories, fingerprinted before and after the seams (as done for the story config) |

## 11. What this prepares for `npm run simulate`

`npm run simulate -- --strategy two-pass-memory --model mock-pro --seed 7 --chapters 20` will, at endpoint level:

1. generate a story;
2. upload it;
3. `POST /runs`, then poll `jobsByPass`;
4. fetch the report, `/runs/:id/memory` and `/runs/:id/memory/deltas`;
5. **score the map against the bible**: entity recall and precision by kind, first and last chapter accuracy,
   reveals unified, plants kept dormant and paid off, thread statuses, view budget compliance, wall time, and cost
   against the estimate.

This module must provide the memory routes, `jobsByPass`, strategy options and an offline extractor.

**Built.** `npm run simulate` (service level) and `npm run simulate:http` (API level) are documented in the
[README](../README.md#simulations-npm-run-simulate-and-npm-run-simulatehttp). Both open questions were settled by
supporting both options:

- **Server.** `simulate:http` starts a temporary in-process server (with the BibleOracle plugged in) and stops it
  when finished, or uses a running server with `--url`.
- **Scorecard.** It is a text table grouped by area, or JSON with `--json`.
- **Several stories.** By default it simulates four generated stories, one per variation in
  `config/simulate.config.json` (both kits, spelled-out and roman numbers, a contents page, reveals, a chapter too
  long for one passage), on one app or server. `--stories N` changes the count.

## 12. Decisions to take

**Accepted: every recommendation below.**

| # | Decision | Options | Recommendation |
|---|---|---|---|
| D1 | **Packaging and plug mechanism** | (a) `AppModule` with everything in `src/memoryMap/`, registered in `DEFAULT_MODULES`; (b) core library only, strategy in `src/strategies/`, wired by hand | **(a)**: one line to plug in or out, enforced by tests |
| D2 | **Module storage** | (a) `store.defineCollection()` by the module, unknown collections preserved on load; (b) add the collections to the static `COLLECTIONS` list | **(a)**: the store stays ignorant of the module, and unplugging never loses data |
| D3 | **What is persisted** | (a) deltas + final map, prefix maps folded on demand; (b) also a snapshot after every split | **(a)**: cheap to recompute; snapshots bloat the JSON store |
| D4 | **Delta reuse across runs** | (a) run-scoped now, cache-key fields recorded for later; (b) shared cache per (manuscript, passage hash, model, schema, prompt) now | **(a)**: correct billing and estimates today. Reuse is a clean follow-up that needs estimate changes |
| D5 | **Config file** | (a) one `config/memory-map.config.json`; (b) schema and tuning in separate files | **(a)**, with sections |
| D6 | **Folding granularity** | (a) per split, in split order; references by chapter, `parts` when > 1, each review sees everything before its split (including earlier parts of its chapter); (b) whole chapters only | **(a)**: (b) fails when a chapter does not fit the context |
| D7 | **Chapter numbering** | (a) position in the detected chapters, with the title shown to the AI (a "Front Matter" chapter counts); (b) numbers parsed from headings; (c) front matter excluded from numbering | **(a)**: always defined and matches the service. Simulate maps bible chapters by title. [Known issue 2](known-issues.md#2-a-long-table-of-contents-becomes-a-front-matter-chapter-fixed) was fixed separately, so a contents page no longer adds a chapter |
| D8 | **Failure policy** | (a) permanent extract or review failure → stop new work, finish in-flight work, fail the run; (b) continue with a memory gap and flag it in the report | **(a)**: explicit and consistent with one-pass. (b) can be an option later |
| D9 | **Concurrency** | (a) config default 4, per-run `options.concurrency` 1-16 through `POST /runs`; (b) config only | **(a)** |
| D10 | **Test memory budget** | (a) config `memoryTokens` (1,200), capped at 40% of the model's available input, behind a `MemoryBudgetPolicy` the upload-percentage task will replace; (b) a fixed number | **(a)**: works from `mock-lite` (2.5k context) to large models, and the later task swaps one function |
| D11 | **Token counting for views** | (a) pessimistic counter (every word and punctuation mark); (b) `chars/4` + 30% margin | **(a)** for enforcement: never over budget. Calibrate later from real provider usage |
| D12 | **Extraction output cap** | (a) `maxOutputTokens` on the request (1,500, or the model's limit if lower), used by the estimate; (b) reserve the model's full output | **(a)**: pass 1 reserves the cap instead of the model's full output limit, so estimates stay closer to actual cost |
| D13 | **Review contract in two-pass** | (a) today's review JSON, no memory part; issues may add optional `refs: [ids]` and types `continuity` / `callback`; (b) a new review format | **(a)**: report and renderers keep working; refs can be shown later |
| D14 | **Report additions** | (a) a "Story memory" section: cast and places by importance, threads still open at the end, **setups never paid off**, continuity issues; (b) none for now | **(a)**: unpaid setups are a standout beta-reader finding, and it is one module-owned section |
| D15 | **Offline extraction** | (a) mock heuristic extractor (names, places, chapter summary; no threads) registered by the module, plus the test-only BibleOracle; (b) BibleOracle only | **(a)**: any manuscript runs two-pass offline through the API, and the oracle gives exact tests |
| D16 | **Memory endpoints** | (a) the three routes in §8, live during a run; (b) final map only | **(a)**: needed for debugging prompts and for simulate |
| D17 | **Legacy memory** | (a) `one-pass-memory` keeps `src/ai/memory.js` unchanged; (b) migrate it to the map | **(a)**: separate concern, zero risk to existing behaviour |

## 13. Work plan

| Milestone | Content | Done when |
|---|---|---|
| M1 Seams | every change in §6, no memory map code yet | all existing tests pass; new seam tests pass; known issue 5 and the two planning findings fixed; one-pass fingerprints unchanged |
| M2 Core | `src/memoryMap/core/`, `config/memory-map.config.json` | core, ground-truth (BibleOracle) and extensibility tests pass; the prototype numbers in memory-map.md §6 are reproduced |
| M3 Module | strategy, prompts, repository, routes, report section, mock extractor, `createMemoryMapModule` | strategy, API, modularity and budget tests pass; a 65-chapter generated book runs end to end through HTTP |
| M4 Docs | module README; updates to architecture, pipeline, extending and memory-map docs | docs describe what was built |
| Next | `npm run simulate` | planned separately (§11) |

## 14. Risks

- **Extraction quality with real models is untested:** no real provider exists yet. The BibleOracle and simulate
  make quality measurable as soon as one does.
- **Concurrency bugs:** store writes are synchronous, so budget checks stay safe (an architecture rule). The
  ordering and limit tests in §10 cover the pipeline itself.
- **Small models:** two prompts carry a legend and a map. On `mock-lite`, two-pass splits are small and numerous.
  D10 caps the memory share, and too-small models are reported as unsupported rather than breaking listings.
- **Prompt injection through manuscript text:** the delta parser only accepts schema-shaped data with capped text.
  Map text is JSON-escaped when placed back into prompts.

## 15. As built: changes from the plan

| Area | Plan | As built | Why |
|---|---|---|---|
| **Token unit** | pessimistic counter | the larger of "one token per word, number or punctuation mark" and "characters / 4" | the word count alone under-counts long words, and prompts are sized with chars/4 |
| **Test budget (D10)** | 1,200 tokens | 2,000, still capped at 40% of what the model can take in | under the new unit, 1,200 held about 60% of what the prototype's 1,200 did |
| **Importance cap** | N new importance-5 entities per delta | at most 5 entities rated 5 per delta (`delta.maxCoreEntities`) | with 3, honest first chapters lost core elements |
| **Delta format** | same shape as the map | same, except the passage's chapter record is `"chapter": {…}`; code files it under `chs[n]` | the model does not need to know chapter keys |
| **Word caps** | ~12-15 words | 14 for entity text and notes, 30 for chapter summaries, 16 for relationships | a balance of detail and size |
| **Config loading** | `core/config.js` | `src/memoryMap/config.js` | it reads a file; the core stays free of I/O |
| **Bookkeeping** | span check | `splits: [first, last]` for coverage; `merged` on chapter records (hidden from views) for averaging part scores | linear folding at split granularity |
| **Extraction prompt** | schema guide | schema guide **and** the legend | the extractor reads the same map view as the reviewer |
| **Report sections** | `(run, manuscript, chapters)` | also receive the store | the Story memory section reads the module's saved map |
| **Providers** | `registerTask` | also `ProviderRegistry.all()`, so the module reaches the replay provider's fallback mock | two-pass runs on `replay-lite` too |
| **Review issues** | optional `refs` | kept by `parseReviewResponse` (IDs only, up to 6) | D13 |
| **Identity** | explicit `same`, then name matching | explicit links (`same` and existing `moved`) always win; name matching skips entities already linked and never creates a cycle | the associativity test found two folded halves contradicting each other |
| **Mock extractor** | heuristic | heuristic that also reads the map in the prompt and keeps known names in their kind | consistent IDs across chapters, as a real model would |
| **View on small budgets** | timeline limited by its share through older chapters only | also trims recent chapters (all but the last to their summary, then the oldest go), and a final pass measures the real view and adds dropped entities as index lines while they fit | on tight budgets the view held only the timeline, or left about 20% of the budget unused |
| **Concurrency (D9)** | at most `concurrency` reviews in flight, the extraction on top | at most `concurrency` provider calls in flight, extraction included; the next extraction takes the first free slot ahead of queued reviews | "N at once" means N calls, as a provider's rate limit counts them; priority keeps the extraction chain, which every later review waits on, at full speed |
| **BibleOracle** | finds a passage's chapter | skips the heading line (readers render headings differently) and throws when it cannot place a passage | a DOCX upload silently produced empty deltas before |

Verified at the end (full suite: 338 tests):

- **Scale.** A generated 65-chapter, 218k-word book was uploaded as DOCX over HTTP and run with `two-pass-memory` on
  `mock-pro` with the BibleOracle: 136 calls in about 5 s, actual cost $1.28 against a $2.41 estimate, and no
  reservation left held.
- **Ground truth.** The stored map matched it exactly: 0 entity mismatches, 4/4 reveals unified, 27/27 thread
  statuses, and parts recorded for the 3 oversized chapters only.
- **No regressions.** One-pass estimates, splits, runs and reports (all 5 formats) are byte-identical to before the
  work, with the module switched on.
