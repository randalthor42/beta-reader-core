# Pipeline

```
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
| `numbered-headings` | "Chapter 3", "Chapter Three", "CHAPTER IV", or an isolated numeral line | `0.55 + 0.35 × sequential ratio` |
| `markdown-headings` | The most frequent ATX heading level | `0.85` |
| fallback | nothing reached `minConfidence` (0.5) | one "Full Text" chapter |

Text before the first heading becomes a "Front Matter" chapter only if it has at least 150 words; shorter title pages
and contents blocks are skipped.

## 3. Splitting

The splitter is greedy: it adds whole paragraphs until the next one would exceed the budget. Paragraphs that are too
large on their own are cut at sentence ends, and sentences that are still too large are cut at whitespace. Splits are
contiguous and depend on the model, so they are stored per `(manuscriptId, modelKey)` and reused.

## 4. Estimation

Each strategy predicts its calls with `plan()`. `one-pass-memory` assumes, per split, the full prompt overhead, the full
memory budget and `maxOutputTokens` of output. That makes estimates conservative: actual cost is normally lower.

## 5. Running

`RunService.startRun` reserves the estimate and creates the run and its jobs in one transaction, so a budget failure
leaves nothing behind. `executeRun` runs the strategy, then always releases the reservation and stores the actual cost.

`JobRunner.execute` retries errors whose `retryable` flag is true (rate limits, timeouts, server errors, malformed
responses) with exponential backoff, up to `maxAttempts`. Non-retryable errors fail the job immediately, and the
strategy stops the run.

Billing rule: a call is billed when the provider returns usage, even if the output turns out to be malformed.
Calls that fail before returning usage cost nothing.

## 6. Reporting

`buildReport` groups split results by chapter, averages scores, sorts issues by severity, and lists the cast from the
final story memory. Renderers turn that object into JSON, Markdown or HTML.
