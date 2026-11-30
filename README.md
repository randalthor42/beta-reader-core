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
npm test
node src/cli.js models
node src/cli.js inspect  samples/the-lantern-keeper.txt --model mock-lite
node src/cli.js estimate samples/the-lantern-keeper.txt --model mock-lite
node src/cli.js run      samples/the-lantern-keeper.txt --model mock-lite --format html --out report.html
node src/cli.js run      samples/ash-and-ember.md --model replay-lite
node src/cli.js run      samples/ash-and-ember.epub --model mock-lite --format csv --out issues.csv
node src/cli.js stats    samples/the-lantern-keeper.docx
```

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

Simulate provider trouble (split 2 fails twice with a rate limit, then succeeds):

```bash
node src/cli.js run samples/the-lantern-keeper.txt --model mock-lite --fail 2:2:rate_limit
```

Persist data between commands with a JSON store:

```bash
node src/cli.js run samples/the-lantern-keeper.txt --model mock-lite --store data/store.json
node src/cli.js report run_0001 --store data/store.json --format html --out report.html
node src/cli.js runs --store data/store.json --status completed
node src/cli.js budgets --store data/store.json
```

`runs`, `budgets` and `stats` accept `--json` for machine-readable output.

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
| POST | `/manuscripts/:id/estimate` | `{ modelKey, strategy? }` |
| POST | `/runs` | `{ manuscriptId, modelKey, strategy? }`, returns 202 and runs in the background |
| GET | `/runs` | `?status=&manuscriptId=&limit=` (1-500, default 50), newest first |
| GET | `/runs/:id` | |
| GET | `/runs/:id/report` | `?format=json|md|html|csv|txt` |

## Project layout

```
config/catalog.json      providers, models, prices, starting budgets
fixtures/                recorded provider responses
samples/                 original sample manuscripts
src/
  app.js                 composition root
  cli.js                 command-line interface
  shared/                errors, money (integer micro-dollars), text, clock/logger, zip and xml helpers
  storage/               store contract, memory store, JSON file store
  manuscript/            readers, chapter detectors, splitter, stats, ManuscriptService
  ai/                    catalog, prompts, memory, response parsing, providers
  pricing/               cost estimation
  budget/                BudgetGuard (reservations) and UsageLedger
  jobs/                  JobRunner (retries, backoff, idempotency)
  strategies/            processing strategies (one-pass-memory)
  runs/                  RunService orchestration
  report/                report builder and renderers (json, md, html)
  http/                  JSON API
  tools/                 DOCX/EPUB builders used for samples and tests
scripts/make-samples.js  rebuilds samples/*.docx and samples/*.epub (npm run samples)
test/                    node:test suites
docs/                    design notes
```

## Documentation

- [docs/architecture.md](docs/architecture.md): modules, data model, design rules
- [docs/pipeline.md](docs/pipeline.md): what happens from upload to report
- [docs/extending.md](docs/extending.md): adding readers, detectors, providers, strategies, stores and renderers

## License

[MIT](LICENSE)
