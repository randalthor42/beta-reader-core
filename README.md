# beta-reader-core

The processing core of a manuscript "beta reader" service: upload a novel (`.txt`, `.md`, `.docx`, `.odt`, `.rtf`, `.epub` or `.html`), detect its chapters,
split it into model-sized passages, estimate the cost, reserve budget, run a review over every
passage and render a report.

Everything runs **offline**. There are no runtime dependencies, no database server and no API keys.
AI calls go through a provider interface; the bundled providers are:

| Provider | What it does |
|---|---|
| `mock` | Deterministic heuristic reviewer (repetition, long sentences, adverbs, passive voice, dialogue ratio, cast extraction). Can inject failures. |
| `replay` | Replays recorded responses from `fixtures/replay-responses.json`, falling back to the mock for unknown passages. |

## Requirements

- Node.js 22.2 or newer (uses `zlib.crc32`)

## Quick start

```bash
npm test                     # every test: service level and API level
npm run simulate             # generate four stories, review them with two-pass-memory, score them against their ground truth
npm run simulate:http        # the same through the HTTP API, on a temporary server
node src/cli.js models
node src/cli.js inspect  samples/the-lantern-keeper.txt --model mock-lite
node src/cli.js estimate samples/the-lantern-keeper.txt --model mock-lite
node src/cli.js run      samples/the-lantern-keeper.txt --model mock-lite --format html --out report.html
node src/cli.js run      samples/ash-and-ember.md --model replay-lite
node src/cli.js run      samples/ash-and-ember.epub --model mock-lite --format csv --out issues.csv
node src/cli.js stats    samples/the-lantern-keeper.docx
```

## Commands

Every npm script, and where to read more. Pass options after `--` (`npm run simulate -- --chapters 30`): without
it npm keeps the options for itself.

| Command | Level | What it does |
|---|---|---|
| `npm test` | both | every test (`test/**/*.test.js`); the timing tests (`test/timing`) run last, on their own |
| `npm run test:services` | service | service-level tests: core logic, services, strategies, CLI, tools (`test/*.test.js`, then `test/timing`) |
| `npm run test:api` | API | API-level tests: every HTTP endpoint and the HTTP commands (`test/api/**/*.test.js`) |
| `npm run simulate` | service | generate several stories (four by default), run a strategy on each in-process, score the results against their ground truth |
| `npm run simulate:http` | API | the same through the HTTP API, on a temporary server that stops when finished |
| `npm run story` | | write a synthetic manuscript, its ground truth and an upload body to `data/stories/` |
| `npm run story:http` | API | the same, and upload it to a running server |
| `npm start` | API | the HTTP API on `http://localhost:3000` (`PORT`, `STORE` and `APP_CONFIG` environment variables) |
| `npm run logs` | | list log channels and their files; `show`, `demo`, `clear`, `check` (see [Logs](#logs-npm-run-logs)) |
| `npm run logs:demo` | | write 2,000 entries of every level with tiny files, to watch rotation happen |
| `npm run cli -- <command>` | service | the command-line interface (`node src/cli.js`): see [Quick start](#quick-start) and [Manuscript tools](#manuscript-tools-no-ai-calls-no-cost) |
| `npm run samples` | | rebuild `samples/*.docx` and `samples/*.epub` from their text versions |
| `npm run samples:check` | | check that the binary samples are up to date (exit 1 when stale) |

### Tests: service level and API level

The suite has two layers of equal weight:

- **Service level** (`test/*.test.js`) calls the code directly: the memory map core, the strategies, the services,
  the CLI, the story generator and the simulation's service mode.
- **API level** (`test/api/*.test.js`) goes through real HTTP on a server started for the test. It covers:
  - the contract of every route (status codes, response shapes, content types, every error status);
  - uploads in every format;
  - the two-pass memory routes, live during a run;
  - `npm run story -- --http`;
  - `npm run simulate:http`, both with its temporary server and against a running one.

A parity test runs the same simulation through both layers and expects identical checks and an identical story map.

Test files run in parallel. **Timing tests** (`test/timing/`) measure wall time, so they run afterwards, on their
own, where other files cannot compete for the CPU: `npm test` prints `# timing tests: run on their own, after the
others` and a second summary for them. Every other test is independent of timing: concurrency tests hold calls at
a gate instead of relying on delays.

The two-pass strategy's promises each have a test of their own (`test/memoryMapGuarantees.test.js`):

- **Concurrency:** with `concurrency` N (1, 2 and 4), never more than N calls are in flight, and N is reached, so
  calls really do run at the same time. The next extraction takes the first free slot ahead of queued reviews.
- **Speed** (`test/timing/strategySpeed.test.js`): with `--latency 50`, two-pass finishes the same 16-chapter story
  in under 75% of one-pass's time (about 55% in practice).
- **No look-ahead:** reviews are made to finish in reverse order, and then to queue. Either way the report stays in
  manuscript order, and the prompt of passage *i*, in both passes, holds exactly the map folded from passages
  before *i*, and nothing from its own chapter onward (except earlier parts of a split chapter).
- **Money:** for both strategies, on two models and two stories, the estimate is at least the actual cost, and the
  remaining budget equals the starting budget minus the costs in the log, also across several runs with billed
  failures.

```bash
npm run test:api                                         # only the API level
npm run test:services -- --test-name-pattern="two-pass"  # filter by test name (node:test flags work)
npm run test:api -- test/api/contract.test.js            # one file
npm test -- --test-reporter=spec                         # readable output
```

### Simulations: `npm run simulate` and `npm run simulate:http`

A simulation is an end-to-end test you can run by hand, or in CI (exit code 0 means every check of every story
passed). By default it simulates **four different stories**, one after another, on one app. For each story it:

1. **generates** a story with known ground truth ([story generator](test/support/story/README.md)) and renders it
   in an upload format;
2. **uploads** it, lists the strategies and the models (with estimates), and **estimates** the run;
3. **runs** the strategy, polling its progress (`story 2/4 · running · extract 5/12 · review 3/12` in a terminal);
4. checks the **budgets**, fetches the **report** in every format, and for `two-pass-memory` the **story map**, its
   prompt views and its deltas;
5. **scores** everything against the story's ground truth.

The stories come from the `variations` list in `config/simulate.config.json`: story *n* takes variation *n*, and seed
*base + n − 1* (base: `--seed`, default 1). The bundled variations cover both genre kits, digit, spelled-out and roman
chapter numbers, a contents page, two identity reveals, shared names, a chapter too long for one passage, and an open
ending. Story options given on the command line (`--chapters 30`) apply to every story and win over the variation.

`npm run simulate` does this in-process through the services. `npm run simulate:http` does it through the HTTP
endpoints. It starts one temporary API server on a free port for all the stories, and always stops it at the end,
even after a failure. With `--url` it uses a server that is already running.

```text
SIMULATION: two-pass-memory on mock-pro · 4 stories
  mode       http, temporary server http://127.0.0.1:45579 (stopped when finished)
  stories    uploaded as docx, one after another
  extractor  oracle · expect completed

STORY 1  "Drownreach" · 12 chapters · 11168 words · kit coastal-gothic · seed 1 · defaults
  PASS  28 passed, 0 failed · 12 passages · 24 calls · $0.1187 of $0.3333 · run 0.18 s · up to 2 calls at once · map recall 100%, precision 100%
STORY 2  "What the Signal Hides" · 12 chapters · 10519 words · kit orbital-station · seed 2 · orbital station, spelled-out chapter numbers
  PASS  28 passed, 0 failed · 12 passages · 24 calls · $0.1171 of $0.3311 · run 0.13 s · up to 2 calls at once · map recall 100%, precision 100%
STORY 3  "The Rain of Weirwick" · 12 chapters · 10889 words · kit coastal-gothic · seed 3 · contents page, two reveals, shared names
  PASS  28 passed, 0 failed · 12 passages · 24 calls · $0.1237 of $0.3321 · run 0.14 s · up to 2 calls at once · map recall 100%, precision 100%
STORY 4  "Spoke Seven" · 12 chapters · 18281 words · kit orbital-station · seed 4 · a chapter too long for one passage, roman numerals, open ending
  PASS  28 passed, 0 failed · 13 passages · 26 calls · $0.1529 of $0.3826 · run 0.16 s · up to 2 calls at once · map recall 100%, precision 100%

TOTALS
  50857 words · 49 passages · 98 calls (0 failed) · cost $0.5123 of $1.3790 estimated · runs 0.61 s

RESULT: PASS · 4/4 stories passed · 112 checks passed, 0 failed, 0 info
```

A story that fails lists its failed checks under its line. With `--stories 1` you get the full scorecard of one
story:

```text
SIMULATION: two-pass-memory on mock-pro
  mode       service (in-process)
  story      "Drownreach" · 12 chapters · 11168 words · kit coastal-gothic · seed 1 · uploaded as docx
  extractor  oracle · expect completed
  latency    review call 50 ms · extraction call 20 ms

API
  PASS  strategy two-pass-memory is listed
  PASS  upload detects every chapter                           12 detected, 12 written
  ...
RUN
  PASS  actual cost is within the estimate                     $0.1187 of $0.3333
  PASS  the reservation was released                           0 held
  PASS  the budget fell by exactly the logged cost             $25.0000 − $0.1187 logged = $24.8813
  PASS  reviews ran while extraction continued                 up to 3 reviews at once
  PASS  calls stayed within the concurrency limit              up to 4 calls at once, limit 4
  ...
MEMORY
  PASS  every entity of the story is in the map                21/21 (motifs 3/3, places 5/5, cast 8/8, groups 1/1, lore 2/2, items 2/2)
  PASS  first chapter, last chapter and presence are exact     21/21
  PASS  strangers are unified with their revealed identity     1/1
  PASS  threads end with their true status                     6/6
  PASS  planted items are flagged dormant before their payoff  2/2
  PASS  the prompt view stays within its budget                1947/2000 tokens (17 full, 4 stub, 6 index, 0 left out)

METRICS
  11168 words · 12 chapters · 12 passages · 24 calls (0 failed) · 65174 in / 7440 out tokens
  cost $0.1187 of $0.3333 estimated · run 0.41 s · total 0.57 s · up to 4 calls at once
  map: entity recall 100% · precision 100% · exact presence 100% · 0 parse warnings

RESULT: PASS · 28 passed, 0 failed, 0 info · run_0001
```

**Reading the scorecard.** Checks are grouped by area:

| Area | Checks |
|---|---|
| `API` | the strategy is listed, every chapter is detected, the model is supported and affordable, the estimate is affordable |
| `RUN` | the expected outcome, every job of every pass succeeded, one estimated call per passage per pass, actual cost within the estimate, the reservation released, the budget fell by exactly the run's logged cost, and (local app) reviews overlapping extraction with calls in flight within the concurrency limit |
| `REPORT` | the JSON report covers every chapter, every format renders, and the "Story memory" section is there (two-pass) |
| `MEMORY` | two-pass only: the map covers every chapter, entity recall and precision, exact presence, reveals unified, thread statuses, plants, dormant flags, parse warnings, view within budget |

- **`PASS` / `FAIL`:** a check held or did not.
- **`INFO`:** a measurement with no pass mark. The map is only required to be exact when the **oracle** extractor
  wrote the deltas; it writes the ideal ones. With the mock's **heuristic** extractor, or a remote server's own, map
  accuracy is `INFO`: the figure to improve, not a failure.

**Exit codes:**

| Code | Meaning |
|---|---|
| 0 | every check of every story passed |
| 1 | bad arguments or configuration (including a story the generator cannot write), or the temporary server could not start |
| 2 | a check failed, or the simulation broke (unreachable server, timeout) |

**Options** (defaults in `config/simulate.config.json`):

| Option | Meaning |
|---|---|
| `--stories N` | how many stories (1-50, default 4) |
| `--strategy NAME` | `two-pass-memory` (default) or `one-pass-memory` |
| `--model KEY` | model from `config/catalog.json` (default `mock-pro`) |
| `--concurrency N` | two-pass calls in flight at once, extraction included (1-16) |
| `--format FMT` | upload format: `txt md html rtf docx odt epub` (default `docx`) |
| `--extractor NAME` | `oracle` (exact deltas from the ground truth, default) or `heuristic` (the mock's own) |
| `--latency MS` | mock latency of a review call; every one-pass call is a review (default 0) |
| `--extract-latency MS` | mock latency of an extraction call (default: `--latency` × `extractLatencyRatio`, 0.4) |
| `--fail SPEC` | inject failures into every story's run, e.g. `3:2:rate_limit:extract` (split 3 fails twice in the extract pass); repeatable |
| `--expect OUTCOME` | `completed` (default) or `failed`, for failure drills |
| `--timeout S` | give up on a run after S seconds |
| `--http` | go through the HTTP API (what `simulate:http` adds) |
| `--url URL` | use a running server instead of a temporary one (local-only options are refused) |
| `--host H`, `--port N` | address of the temporary server (port 0 = any free port) |
| `--json` | print the result as JSON: `{ settings, passed, stories: [ { story, variation, title, options, checks, metrics, passed, runId } ] }` |
| `--out DIR` | save `summary.json`, and per story `story-N/` with `scorecard.json`, `report.*`, `map.json` and `bible.json` |
| `--quiet` | no progress line |
| `--config FILE` | story generator config override |
| `--memory-config FILE` | memory map config override (budgets, view, schema) |
| `--simulate-config FILE` | simulate config override (defaults and `variations`) |
| story options | as for `npm run story`, applied to every story: `--seed 7 --chapters 30 --wordsPerChapter 2000-3000 --kit orbital-station --tableOfContents ...` |

**Examples** (all run as shown):

```bash
# The defaults: four stories, two-pass-memory, mock-pro, uploaded as DOCX, exact extraction
npm run simulate
npm run simulate:http

# One story, with its full scorecard
npm run simulate -- --stories 1

# Is two-pass faster? The same stories with 50 ms per review call (extractions 20 ms)
npm run simulate -- --latency 50 --strategy one-pass-memory
npm run simulate -- --latency 50
npm run simulate -- --latency 50 --extract-latency 50     # the worst case: extractions as slow as reviews

# Other shapes of book, for every story
npm run simulate:http -- --stories 2 --kit orbital-station --chapters 20 --format epub --tableOfContents
npm run simulate -- --stories 1 --chapters 65 --wordsPerChapter 2500-3500 --cast 40 --plants 10 --reveals 4 --oversizedChapters 3 --quiet

# Failure drills: transient failures are retried; permanent ones fail the run cleanly
npm run simulate -- --fail 3:2:rate_limit:extract --fail 5:1:malformed:review
npm run simulate:http -- --fail 3:9:server_error:review --expect failed

# How well does the offline heuristic extractor do? (map accuracy as INFO)
npm run simulate -- --extractor heuristic

# Try a different memory budget or view without touching the bundled config
echo '{"budget": {"memoryTokens": 800}}' > my-memory.json
npm run simulate -- --memory-config my-memory.json

# Against a running server (npm start in another terminal)
npm run simulate:http -- --url http://localhost:3000

# Keep the evidence
npm run simulate -- --json > result.json
npm run simulate:http -- --out data/simulations/first
```

**Is two-pass faster?** Yes, when an extraction call is quicker than a review call, which is the realistic case.
Extraction is a chain: passage *n* needs the map of everything before it, so extraction calls run one after another;
the reviews run in parallel alongside. A run therefore takes about *passages × extraction latency*, where one-pass
takes *passages × review latency*. The simulation's latency model makes an extraction call `extractLatencyRatio`
(0.4) times a review call, because an extraction writes a short delta (a few hundred tokens) while a real review
writes a long critique, and a model's response time grows with what it writes. On the four default stories with
`--latency 50`, `one-pass-memory` takes about 2.7 s of run time and `two-pass-memory` about 1.5 s. A test holds it: on the same
16-chapter story, two-pass must finish in under 75% of one-pass's time (it takes about 55%). With
`--extract-latency 50` (extractions as slow as reviews) two-pass is no faster than one-pass (about 3.1 s); the ratio
is an assumption, so check it against your provider's real timings. Either way two-pass costs more, about three times as
much here: two calls per passage, each carrying the map. It buys speed and whole-book context, not savings.

### Logs: `npm run logs`

The app logs every important step to rotating files in `runtime/logs/<channel>/` (see [Logging](#logging)).
`npm run logs` inspects them and can exercise rotation on demand.

| Command | What it does |
|---|---|
| `npm run logs` | every channel with its settings, and each file with its size, entry count and time range |
| `npm run logs -- show <channel>` | a channel's entries, oldest to newest across its files |
| `… --level warn,danger` | only these levels |
| `… --grep run_0003` | only lines containing this text |
| `… --tail 50` | only the last 50 entries |
| `… --follow` | keep printing new entries as they are written, across rotations (Ctrl+C to stop) |
| `npm run logs:demo` | write 2,000 entries of every level to a `demo` channel with 16 KB files, 3 at most |
| `npm run logs -- demo --channel memory-map --entries 5000 --size-kb 32 --files 3` | the same, in a real channel's directory |
| `npm run logs -- clear [channel ...]` | delete the log files of some or all channels |
| `npm run logs -- check` | validate `config/app.config.json` (with `APP_CONFIG`) and print each channel's resolved settings |

Every command accepts `--config FILE` (an override, like `APP_CONFIG`) and `--dir DIR` (another log directory).

**Walkthrough: see the logs work.** Every step was run as shown.

```bash
# 1. Rotation, right away: 2,000 entries into 16 KB files, 3 at most
npm run logs:demo
#   demo-1.log   16.0 KB  entries 1543 to 1711
#   demo-2.log   16.0 KB  entries 1712 to 1880
#   demo-3.log   11.3 KB  entries 1881 to 2000
#   Entries 1 to 1542 were in files that rotated out: once all 3 files were full, the oldest was deleted ...

# 2. Real logs: start the API with small files and debug logging for the memory map
cat > small-logs.json <<'JSON'
{ "components": { "log": {
    "defaults": { "maxFileSizeMB": 0.015625, "maxFiles": 3 },
    "channels": { "memory-map": { "levels": ["debug", "info", "success", "warn", "danger"] } } } } }
JSON
APP_CONFIG=small-logs.json npm start                                     # terminal 1

npm run logs -- show http --follow                                       # terminal 2: watch requests arrive
npm run simulate:http -- --url http://localhost:3000 --stories 1 --chapters 20   # terminal 3: a full two-pass run

# 3. Look at what was written (APP_CONFIG: so the listing shows the limits the server used)
APP_CONFIG=small-logs.json npm run logs                                  # files per channel: memory-map has rotated
npm run logs -- show memory-map --level success                          # each delta saved, then the map
npm run logs -- show app --grep run_0001 --tail 20                       # one run's story, from the app's side
curl -s -XPOST localhost:3000/manuscripts -H 'content-type: application/json' -d '{"fileName":"x.exe","text":"x"}'
npm run logs -- show app --level warn,danger                             # the refused upload, with its reason

# 4. Clean up
npm run logs -- clear
```

### Synthetic stories: `npm run story` and `npm run story:http`

```bash
npm run story -- --seed 7 --chapters 30 --wordsPerChapter 2000-3000 --format docx   # writes to data/stories/
npm run story:http -- --chapters 5                  # same, and uploads it to the running API (npm start)
```

Writes the manuscript, its ground truth (`*.bible.json`) and an upload body (`*.upload.json`). All options are in
the [story generator README](test/support/story/README.md).

## Configuration

`config/app.config.json` is the main configuration of the app. Each key of `components` configures one component,
and each component validates its own section when the app starts (every problem is reported at once, with its
path). Today there is one component, `log`.

```json
{ "version": 1, "components": { "log": { "enabled": true, "directory": "runtime/logs", "defaults": { … }, "channels": { … } } } }
```

**Overrides.** To override it, point `APP_CONFIG` at a JSON file with only the keys to change. It is deep-merged
over the bundled file: objects merge, arrays and values replace.

```bash
echo '{"components":{"log":{"enabled":false}}}' > no-logs.json
APP_CONFIG=no-logs.json npm start                       # no log files, nothing echoed
APP_CONFIG=no-logs.json node src/cli.js run samples/the-lantern-keeper.txt --model mock-lite
npm run logs -- check --config no-logs.json             # what the override resolves to
```

| File | Configures |
|---|---|
| `config/app.config.json` | the app's components: `log` |
| `config/catalog.json` | providers, models, prices, starting budgets (`node src/cli.js check-config`) |
| `config/memory-map.config.json` | the memory map module: schema, views, budgets, two-pass strategy |
| `config/story-generator.config.json` | the synthetic story generator (tests and simulations) |
| `config/simulate.config.json` | `npm run simulate` defaults |

## Logging

The log component ([src/log/README.md](src/log/README.md)) writes **structured entries to rotating files, one
directory per channel**, and echoes the serious ones to the terminal.

```text
runtime/logs/
  app/          app-1.log …        manuscripts, runs, jobs, budgets, provider calls, the CLI
  http/         http-1.log …       every request (method, path, status, duration), start-up, shutdown, server errors
  memory-map/   memory-map-1.log … the memory map module: extraction, merges, identity links, reviews, the saved map
```

- **Levels:** `debug`, `info`, `success`, `warn`, `danger`. Each channel lists the levels it writes to its files
  (`levels`) and the ones it echoes to the terminal (`console`).
- **Defaults:** files get `info success warn danger`, and the terminal shows `warn danger`. GET requests (including
  the status polls of a running client) log at `debug`, so they stay out of the files unless you ask for them.
- **The CLI is quieter:** it keeps those terminal lines back and prints one line at the end instead, such as
  `4 warnings logged. Read them: npm run logs -- show app --level warn,danger (or rerun with --verbose)`. With
  `--verbose` it prints them as they happen. The server prints them as they happen.
- **Rotation:** each channel keeps at most `maxFiles` files of at most `maxFileSizeMB` each. The defaults are 1 MB
  and 3 files.
  - New entries go to the newest file.
  - When it is full, the next number starts.
  - When all files are full, `<channel>-1.log` (the oldest) is deleted and the rest are renumbered (2→1, 3→2, …),
    so `-1` is always the oldest and the highest number the newest.
- **Switches:** `enabled` turns all logging off. Each channel has its own `enabled`.
- **Formats:** `text` (readable, the default) or `json` (one object per line, for log tools).

```text
2026-12-01T00:25:02.198Z WARN    [http] http.request method=POST path=/manuscripts status=400 ms=1.5 code=VALIDATION_ERROR message="Unsupported file type: x.exe"
2026-12-01T00:26:51.972Z SUCCESS [memory-map] memory.map_saved runId=run_0001 span=[1,20] splits=20 entities={"cast":11,"places":3} openThreads=0
```

Common changes (in `config/app.config.json`, or an `APP_CONFIG` override):

```jsonc
"memory-map": { "levels": ["debug", "info", "success", "warn", "danger"] }   // everything the module does
"http":       { "levels": ["debug", "info", "success", "warn", "danger"] }   // include GET requests
"app":        { "maxFileSizeMB": 5, "maxFiles": 10 }                          // keep more history
"defaults":   { "console": [] }                                               // a quiet terminal
"defaults":   { "format": "json" }                                            // for log shippers
```

The full list of events, by channel and level, is in [src/log/README.md](src/log/README.md#events).

## Supported input

| Format | Reader | Notes |
|---|---|---|
| `.txt` | `txtReader` | UTF-8 plain text |
| `.md`, `.markdown` | `markdownReader` | Front matter `title:` is used as the title |
| `.docx` | `docxReader` | Word heading styles become chapters; deleted tracked changes are skipped |
| `.epub` | `epubReader` | EPUB 2 and 3, read in spine order; navigation and non-linear items are skipped |
| `.odt` | `odtReader` | OpenDocument (LibreOffice, Google Docs export); outline levels become chapters |
| `.rtf` | `rtfReader` | Text, Windows-1252 and Unicode escapes, `\info` title; headers, footers, footnotes and images are dropped |
| `.html`, `.htm`, `.xhtml` | `htmlReader` | `<h1>`-`<h6>` become chapters; title from `<title>` or the first `<h1>` |

DOCX, ODT and EPUB are read with a small built-in ZIP reader (`src/shared/zip.js`), so there are still no dependencies.

Chapters are found by the most confident detector: table of contents, numbered headings ("Chapter 3", "XII"),
Markdown headings, part headings ("Part One / Chapter 1" when numbering restarts in each part) and, as a last
resort, scene breaks (`* * *`, `#`, `~~~`, `§`).

## Report formats

`--format` (CLI) or `?format=` (HTTP) accepts `md`, `html`, `json`, `csv` (one row per issue, spreadsheet-safe) and `txt`
(plain text wrapped at 80 columns).

The offline mock reviewer checks long sentences, repetition, adverbs, passive voice, filter words, readability
(Flesch reading ease), repeated sentence openings, dialogue tags ("said-bookisms" and tag adverbs) and clichés.

Simulate provider trouble (split 2 fails twice with a rate limit, then succeeds). The retries are logged; the CLI
says how many at the end, or prints them as they happen with `--verbose`:

```bash
node src/cli.js run samples/the-lantern-keeper.txt --model mock-lite --fail 2:2:rate_limit
node src/cli.js run samples/the-lantern-keeper.txt --model mock-lite --fail 2:2:rate_limit --verbose
```

Persist data between commands with a JSON store:

```bash
node src/cli.js run samples/the-lantern-keeper.txt --model mock-lite --store data/store.json
node src/cli.js report run_0001 --store data/store.json --format html --out report.html
node src/cli.js runs --store data/store.json --status completed
node src/cli.js budgets --store data/store.json
```

`runs`, `budgets` and `stats` accept `--json` for machine-readable output. `--fail` also takes a pass, e.g.
`2:1:timeout:extract`, to fail only one pass of a two-pass run.

## Manuscript tools (no AI calls, no cost)

```bash
node src/cli.js lint   samples/the-lantern-keeper.docx                 # exit 1 when problems are found
node src/cli.js lint   draft.txt --rule double-space --rule repeated-word
node src/cli.js words  samples/the-lantern-keeper.txt --limit 15        # top and overused words
node src/cli.js export samples/ash-and-ember.epub --format txt --numbered --out clean.txt
node src/cli.js check-config config/catalog.json                       # every catalog problem at once
```

`lint` rules: unbalanced quotes (allowing speech that continues into the next paragraph), unbalanced brackets, double
spaces, repeated words, space before / missing space after punctuation, and mixed quote, dash or ellipsis styles across
the manuscript. Reports also include an "Overused words" section (character names, places and chapter-title words are
left out).

## HTTP API

```bash
npm start            # http://localhost:3000, PORT and STORE env vars are optional
```

| Method | Path | Body / query |
|---|---|---|
| GET | `/health` | |
| GET | `/models` | `?manuscriptId=&strategy=` adds estimates and affordability |
| GET | `/strategies` | |
| GET | `/budgets` | remaining, held, available, spent and reservation counts per provider |
| POST | `/manuscripts` | `{ fileName, text }` or `{ fileName, contentBase64 }`, optional `title` |
| GET | `/manuscripts/:id` | |
| GET | `/manuscripts/:id/stats` | words, sentences, dialogue %, reading ease per chapter; length outliers |
| POST | `/manuscripts/:id/estimate` | `{ modelKey, strategy?, options? }`; includes `byPass` totals |
| POST | `/runs` | `{ manuscriptId, modelKey, strategy?, options? }`, returns 202 and runs in the background |
| GET | `/runs` | `?status=&manuscriptId=&limit=` (1-500, default 50), newest first |
| GET | `/runs/:id` | includes job counts per pass (`jobsByPass`) |
| GET | `/runs/:id/report` | `?format=json\|md\|html\|csv\|txt` |
| GET | `/runs/:id/memory` | two-pass runs: the story map, also while running; `?through=<chapter>` |
| GET | `/runs/:id/memory/view` | the map view a prompt gets; `?through=&budget=` |
| GET | `/runs/:id/memory/deltas` | every extracted delta with its parse warnings |

## Strategies

| Strategy | How it works | Options |
|---|---|---|
| `one-pass-memory` (default) | Reviews passages one after another; each call carries a small rolling memory | none |
| `two-pass-memory` | **Extract** (sequential): each passage adds a delta to a story map of characters, places, items, threads, world rules and a timeline. **Review** (concurrent): each passage is reviewed with a budgeted view of the map of everything before it. Adds a "Story memory" report section | `concurrency`: calls in flight at once, extraction included (1-16, default 4) |

`two-pass-memory` comes from the memory map app module ([src/memoryMap/README.md](src/memoryMap/README.md)); its
schema, budgets and defaults are in `config/memory-map.config.json`. It costs about twice one-pass (every passage is
read twice), and can finish much sooner on long books, because reviews run in parallel with extraction.

```bash
node src/cli.js run samples/the-lantern-keeper.txt --model mock-pro --strategy two-pass-memory --concurrency 4
```

## Synthetic manuscripts for tests

`test/support/story/` generates deterministic manuscripts of any size in every upload format, together with a
ground-truth bible: entities, the chapters they appear in, plot threads, planted items and payoffs, reveals, deaths
and arcs. All words come from genre kits (`kits/*.json`), and every default and tuning value from
`config/story-generator.config.json`, so neither needs code changes. See
[test/support/story/README.md](test/support/story/README.md), and [Commands](#commands) for `npm run story` and
`npm run simulate`.

## Project layout

```text
config/app.config.json   main configuration: components (log)
config/catalog.json      providers, models, prices, starting budgets
config/memory-map.config.json  memory map schema, view, budgets and two-pass strategy defaults
config/simulate.config.json    defaults of npm run simulate / simulate:http
config/story-generator.config.json  defaults and tuning of the synthetic story generator (tests)
fixtures/                recorded provider responses
samples/                 original sample manuscripts
src/
  app.js                 composition root
  config/                the main configuration loader (config/app.config.json, APP_CONFIG)
  log/                   log component: channels, levels, formats, rotating files
  cli.js                 command-line interface
  shared/                errors, money (integer micro-dollars), text, clock/logger, zip and xml helpers
  storage/               store contract, memory store, JSON file store
  manuscript/            readers, chapter detectors, splitter, stats, ManuscriptService
  ai/                    catalog, prompts, memory, response parsing, providers
  pricing/               cost estimation
  budget/                BudgetGuard (reservations) and UsageLedger
  jobs/                  JobRunner (retries, backoff, idempotency)
  strategies/            processing strategies (one-pass-memory)
  memoryMap/             app module: story memory map core, two-pass-memory strategy, routes, report section
  runs/                  RunService orchestration
  report/                report builder and renderers (json, md, html)
  http/                  JSON API
  tools/                 DOCX/EPUB builders used for samples and tests
scripts/make-samples.js  rebuilds samples/*.docx and samples/*.epub (npm run samples)
scripts/make-story.js    writes a synthetic manuscript + ground truth (npm run story, story:http)
scripts/simulate.js      end-to-end simulation scored against ground truth (npm run simulate, simulate:http)
scripts/test.js          runs a test layer (npm test, test:services, test:api)
scripts/logs.js          inspects and exercises the log files (npm run logs, logs:demo)
runtime/logs/            log files, one directory per channel (git-ignored)
test/                    service-level tests (*.test.js)
  api/                   API-level tests: every endpoint over real HTTP, the HTTP commands
  support/               shared test code: story generator, simulation drivers and scoring, HTTP helper
docs/                    design notes
```

## Documentation

- [docs/architecture.md](docs/architecture.md): modules, data model, design rules
- [docs/pipeline.md](docs/pipeline.md): what happens from upload to report
- [docs/extending.md](docs/extending.md): adding readers, detectors, providers, strategies, stores and renderers
- [docs/memory-map.md](docs/memory-map.md): the story memory map design
- [docs/memory-map-module.md](docs/memory-map-module.md): the memory map module's plan and decisions
- [src/memoryMap/README.md](src/memoryMap/README.md): the memory map module: API, configuration, strategy, routes
- [src/log/README.md](src/log/README.md): the log component: channels, levels, rotation, configuration, every event
- [docs/known-issues.md](docs/known-issues.md): problems found and deferred

## License

[MIT](LICENSE)
