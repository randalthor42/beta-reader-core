# beta-reader-core

The processing core of a manuscript "beta reader" service: upload a novel, detect its chapters,
split it into model-sized passages, estimate the cost, reserve budget, run a review over every
passage and render a report.

Everything runs **offline**. There are no runtime dependencies, no database server and no API keys.
AI calls go through a provider interface; the bundled providers are:

| Provider | What it does |
|---|---|
| `mock` | Deterministic heuristic reviewer (repetition, long sentences, adverbs, passive voice, dialogue ratio, cast extraction). Can inject failures. |
| `replay` | Replays recorded responses from `fixtures/replay-responses.json`, falling back to the mock for unknown passages. |

## Requirements

- Node.js 22 or newer

## Quick start

```bash
npm test
node src/cli.js models
node src/cli.js inspect  samples/the-lantern-keeper.txt --model mock-lite
node src/cli.js estimate samples/the-lantern-keeper.txt --model mock-lite
node src/cli.js run      samples/the-lantern-keeper.txt --model mock-lite --format html --out report.html
node src/cli.js run      samples/ash-and-ember.md --model replay-lite
```

Simulate provider trouble (split 2 fails twice with a rate limit, then succeeds):

```bash
node src/cli.js run samples/the-lantern-keeper.txt --model mock-lite --fail 2:2:rate_limit
```

Persist data between commands with a JSON store:

```bash
node src/cli.js run samples/the-lantern-keeper.txt --model mock-lite --store data/store.json
node src/cli.js report run_0001 --store data/store.json --format html --out report.html
```

## HTTP API

```bash
npm start            # http://localhost:3000, PORT and STORE env vars are optional
```

| Method | Path | Body / query |
|---|---|---|
| GET | `/health` | |
| GET | `/models` | `?manuscriptId=&strategy=` adds estimates and affordability |
| GET | `/strategies` | |
| GET | `/budgets` | |
| POST | `/manuscripts` | `{ fileName, text }` or `{ fileName, contentBase64 }`, optional `title` |
| GET | `/manuscripts/:id` | |
| POST | `/manuscripts/:id/estimate` | `{ modelKey, strategy? }` |
| POST | `/runs` | `{ manuscriptId, modelKey, strategy? }`, returns 202 and runs in the background |
| GET | `/runs/:id` | |
| GET | `/runs/:id/report` | `?format=json|md|html` |

## Project layout

```
config/catalog.json      providers, models, prices, starting budgets
fixtures/                recorded provider responses
samples/                 original sample manuscripts
src/
  app.js                 composition root
  cli.js                 command-line interface
  shared/                errors, money (integer micro-dollars), text, clock/logger
  storage/               store contract, memory store, JSON file store
  manuscript/            readers, chapter detectors, splitter, ManuscriptService
  ai/                    catalog, prompts, memory, response parsing, providers
  pricing/               cost estimation
  budget/                BudgetGuard (reservations) and UsageLedger
  jobs/                  JobRunner (retries, backoff, idempotency)
  strategies/            processing strategies (one-pass-memory)
  runs/                  RunService orchestration
  report/                report builder and renderers (json, md, html)
  http/                  JSON API
test/                    node:test suites
docs/                    design notes
```

## Documentation

- [docs/architecture.md](docs/architecture.md): modules, data model, design rules
- [docs/pipeline.md](docs/pipeline.md): what happens from upload to report
- [docs/extending.md](docs/extending.md): adding readers, detectors, providers, strategies, stores and renderers

## License

[MIT](LICENSE)
