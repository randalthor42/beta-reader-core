# Pipeline

```text
upload ─▶ ReaderRegistry ─▶ normalized text
       ─▶ DetectorRegistry (every detector runs, highest confidence wins) ─▶ chapters
       ─▶ splitter (budget = context − max output − prompt overhead − memory budget) ─▶ splits
       ─▶ strategy.plan() ─▶ estimateCalls() ─▶ estimate
       ─▶ BudgetGuard.reserve(estimate)
       ─▶ run + jobs created (one job per split per pass)
       ─▶ strategy.run()
            per split: PromptBuilder(template + memory + passage)
                       ─▶ provider.complete()
                       ─▶ UsageLedger.record() (logs call, charges reservation)
                       ─▶ parseReviewResponse() ─▶ splitResults
       ─▶ release reservation, record actual cost
       ─▶ buildReport() ─▶ renderer (json / md / html)
```

## 1. Ingestion

`ManuscriptService.ingest` sanitizes the file name (base name only, safe characters, extension required), enforces the
size limit, picks a reader by extension, normalizes the text (NFC, LF, no BOM, single blank lines) and stores the
manuscript and its chapters in one transaction.

## 2. Chapter detection

| Detector | Signal | Confidence |
|---|---|---|
| `table-of-contents` | A "Contents" block whose entries appear later as standalone lines | `0.95 × found / listed` |
| `numbered-headings` | "Chapter 3", "Chapter Twenty-One" (number words up to 999), "CHAPTER IV", or an isolated numeral line | `0.55 + 0.35 × sequential ratio` |
| `markdown-headings` | The most frequent ATX heading level | `0.85` |
| fallback | nothing reached `minConfidence` (0.5) | one "Full Text" chapter |

Text before the first heading becomes a "Front Matter" chapter only if it has at least 150 words of its own; shorter
title pages are skipped. A table of contents never counts: the "Contents" line and lines naming a detected heading
(with or without a page number) are left out of the count, however long the list.

## 3. Splitting

The splitter is greedy: it adds whole paragraphs until the next one would exceed the budget. Paragraphs that are too
large on their own are cut at sentence ends, and sentences that are still too large are cut at whitespace. Splits are
contiguous and depend on the model and on the room a strategy's prompts leave for text, so they are stored per
`(manuscriptId, modelKey, maxTokens)` (a *split set*) and reused. A strategy sets its room with `splitBudget()`;
`two-pass-memory` leaves space for two prompts and a story map, so its split set has smaller splits.

## 4. Estimation

Each strategy predicts its calls with `plan()`. `one-pass-memory` assumes, per split, the full prompt overhead, the full
memory budget and `maxOutputTokens` of output. That makes estimates conservative: actual cost is normally lower.
Estimates are rolled up per chapter and per pass (`byPass`). `two-pass-memory` prices an `extract` call (output
reserved at its cap, `delta.maxOutputTokens`) and a `review` call for every split: about twice one-pass.

## 5. Running

`RunService.startRun` reserves the estimate and creates the run and its jobs in one transaction, so a budget failure
leaves nothing behind. `executeRun` runs the strategy, then always releases the reservation and stores the actual cost.

`JobRunner.execute` retries errors whose `retryable` flag is true (rate limits, timeouts, server errors, malformed
responses) with exponential backoff, up to `maxAttempts`. Non-retryable errors fail the job immediately, and the
strategy stops the run.

Billing rule: a call is billed when the provider returns usage, even if the output turns out to be malformed.
Calls that fail before returning usage cost nothing.

### Two-pass memory (memory map module)

```text
extract   [E1][E2][E3][E4][E5]              one at a time; En sees view(map before n)
review    [R1─────────]                     Rn starts as soon as E(n-1) is folded into the map
              [R2─────────]                 at most `concurrency` calls at once, extraction included
                  [R3─────────]
```

1. **Extract.** Each extraction prompt carries the passage and a budgeted view of the map so far. The model answers
   with a delta; `parseDelta` cleans it (anything off-schema is dropped and listed as a warning), it is stored, and
   it is folded into the map.
2. **Review.** The review of a passage is queued with the map as it was before that passage, and reviews run
   concurrently. `options.concurrency` (default 4) caps the run's provider calls in flight, extraction included;
   the next extraction takes the first free slot ahead of queued reviews, so the chain never waits behind them.
3. **Failure.** A permanent failure in either pass stops new work, lets running calls finish, and fails the run.
4. **Finish.** The final map is stored; `run.finalMemory` gets its small summary (characters, places, recent events).

`GET /runs/:id/memory` serves the map, even while the run is going.

## 6. Reporting

`buildReport` groups split results by chapter, averages scores, sorts issues by severity, and lists the cast from the
final story memory. Modules can add sections (the memory map module adds "Story memory": characters, places, threads
still open, set-ups never paid off, continuity notes). Renderers turn that object into JSON, Markdown, HTML, CSV or
text.
