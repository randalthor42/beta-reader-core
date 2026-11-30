# Architecture

## Design rules

- **No runtime dependencies.** Only Node built-ins (`node:test`, `node:http`, `node:fs`, `node:crypto`).
- **One interface, one registry, one example** for every extension point. New behaviour is a new file plus one `register` call.
- **Money is integer micro-dollars** (`1 USD = 1_000_000`). Never use floats for prices or balances.
- **Storage is synchronous.** Any check and the write that depends on it run without an `await` between them, which is what makes budget reservations safe under concurrent async work.
- **Deterministic by default.** Clocks, sleeps and providers are injectable; tests use a manual clock and the mock provider.
- **Composition happens in one place:** `src/app.js`. Modules receive their dependencies through constructors.

## Modules

| Module | Responsibility |
|---|---|
| `shared/` | Error types, money helpers, text helpers, clock, sleep, JSON logger, ZIP reader/writer, XML text helpers |
| `storage/` | Store contract (`insert`, `get`, `require`, `update`, `find`, `findOne`, `remove`, `transaction`) and its backends |
| `manuscript/` | Upload safety, readers per format (txt, md, docx, odt, rtf, epub, html), chapter detection, paragraph-aware splitting, prose statistics, word frequency, formatting lint, export |
| `ai/` | Model catalog and its validator, prompt templates, story memory, response validation, provider clients |
| `pricing/` | Cost of a call; roll-ups per split, chapter and manuscript |
| `budget/` | `BudgetGuard` holds and spends provider money; `UsageLedger` logs each call and charges it in the same transaction |
| `jobs/` | Job records with idempotency keys; retries with exponential backoff for retryable errors |
| `strategies/` | How a manuscript is processed (which calls, in what order) |
| `runs/` | `RunService`: estimate → reserve → jobs → strategy → reconcile → report data |
| `report/` | Report data model and renderers (json, md, html, csv, txt) |
| `tools/` | Builders for minimal DOCX/EPUB files, used by `scripts/make-samples.js` and tests |
| `http/`, `cli.js` | Thin adapters over the services |

## Data model

| Collection | Key fields |
|---|---|
| `manuscripts` | `title, originalFileName, extension, format, text, wordCount, estimatedTokens, detectedBy, detectionConfidence` |
| `chapters` | `manuscriptId, index, title, startOffset, endOffset, wordCount, tokenCount` |
| `splits` | `manuscriptId, chapterId, chapterIndex, modelKey, orderIndex, globalIndex, startOffset, endOffset, tokenCount` |
| `runs` | `manuscriptId, modelKey, providerKey, strategy, status, estimatedMicros, actualMicros, reservationId, finalMemory, error` |
| `jobs` | `runId, splitId, globalIndex, pass, idempotencyKey, status, attempts, lastError` |
| `aiCalls` | `runId, jobId, splitId, pass, attempt, modelKey, providerKey, inputTokens, outputTokens, costMicros, ok, errorKind` |
| `splitResults` | `runId, splitId, chapterId, globalIndex, review, memory` |
| `budgets` | `id = providerKey, remaining` |
| `reservations` | `providerKey, runId, amount, spent, status (held/released), createdAt, expiresAt, closedAt` |

Offsets always refer to the normalized manuscript text, so any chapter or split can be sliced back out of `manuscripts.text`.

## Invariants

1. `budgets.remaining == starting budget - sum(aiCalls.costMicros)` for each provider.
2. A provider's available balance is `remaining - sum(max(0, amount - spent))` over its held reservations, and never goes below zero through `reserve`.
3. After a run finishes (completed or failed) its reservation is no longer held.
4. A job with status `succeeded` is never executed again.
5. Splits of a chapter are contiguous and cover the chapter exactly.
