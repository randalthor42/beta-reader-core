# Known issues

Problems we have found, why they happened, and what was done. Every issue found so far is fixed; each entry names
the tests that keep it fixed.

## 1. CLI prints log lines to the terminal when a run hits provider errors (fixed)

- **Seen:** `beta-reader run … --fail 2:2:rate_limit`, or any run where a provider call fails. Lines like
  `{"time":"…","level":"warn","event":"job.attempt_failed",…}` appeared on stderr, mixed with the human-readable
  output.
- **Why:** `createApp` used the JSON-lines logger (`src/shared/runtime.js`) at level `warn`, writing to stderr. That
  suits the HTTP server, but not a person at a terminal.
- **Fixed in two steps:**
  - The log component made the lines readable text (`WARN    [app] job.attempt_failed … willRetry=true`),
    configurable (`"console": []`), and also written to `runtime/logs/app/`.
  - The CLI now holds terminal echoes back by default and prints one line at the end:
    `4 warnings logged. Read them: npm run logs -- show app --level warn,danger (or rerun with --verbose)`. It names
    every channel that logged something, and says so when some entries are not written to files. `--verbose` prints
    the entries as they happen. The server is unchanged: it prints them as they happen.
- **Tests:** `test/cli.test.js` ("keeps warnings off the terminal by default…", "names every channel…").

## 2. A long table of contents becomes a "Front Matter" chapter (fixed)

- **Seen:** a 65-chapter manuscript with a contents list was ingested as 66 chapters (see the story generator's
  `tableOfContents` option).
- **Why:** text before the first heading becomes a chapter when it has at least 150 words
  (`DetectorRegistry.minFrontMatterWords`), and a long contents list passed that on its own.
- **Fixed:** the count skips the "Contents" line and every line that names a detected heading, with or without a
  page number, in full, by title only or by number only. Real prose before the contents (a preface) still counts.
- **Tests:** `test/manuscript.test.js` ("does not count a table of contents as front matter…"),
  `test/storyGenerator.test.js` ("ingests a long book with a contents page as exactly its chapters…").

## 3. Numbered headings as words stop at "Twenty" (fixed)

- **Seen:** "Chapter Twenty-One" was read as 20.
- **Why:** `numberedHeadingDetector` knew English number words up to "twenty" only.
- **Fixed:** it reads number words from one to 999, with hyphens or spaces and an optional "and" ("Twenty-One",
  "One Hundred and Five"). Both story generator kits now spell chapter numbers up to One Hundred.
- **Tests:** `test/manuscript.test.js` ("parses digits, roman numerals and number words", "reads chapter numbers
  written as words past twenty"), `test/storyGenerator.test.js` ("detects a long book whose chapter numbers are
  spelled out").

## 4. Mock reviewer counts the chapter heading as part of the first sentence (fixed)

- **Seen:** "This sentence runs 114 words" for chapter 3 of `the-lantern-keeper.txt`, with the excerpt starting
  "Chapter Three: The Cartographer's Daughter The stranger arrived…".
- **Why:** `analyzeText` split sentences at end punctuation only, and the heading line has none.
- **Fixed:** a paragraph break also ends a sentence. The sample now reports 109 words and the excerpt starts at "The
  stranger arrived". This changes offline (mock) reports only: sentence counts in summaries, long-sentence figures
  and excerpts. Real providers are not affected.
- **Tests:** `test/style.test.js` ("ends a sentence at a paragraph break…").

## 5. Splits are reused for a model whatever budget they were cut for (fixed)

- **Seen:** `ManuscriptService.prepareSplits` returned the stored splits for `(manuscriptId, modelKey)` without
  checking the prompt overhead or memory budget that produced them.
- **Impact:** none at the time, because there was one strategy with one memory budget. A second strategy with a larger
  budget (two-pass memory) could reuse splits that no longer fit the model's context.
- **Fixed:** splits are stored per `(manuscriptId, modelKey, maxTokens)` (a split set), and a run records its own set in
  `runs.splitTokens` (memory map module, milestone M1). Splits stored before the fix keep working for their runs.

## 6. Transactions copied the whole store (fixed)

- **Seen:** while testing the concurrency limit: a two-pass run of a 40-chapter story took 1.6 s of CPU with the
  mock provider, and one-pass 0.6 s. Two thirds of it was `structuredClone`.
- **Why:** `MemoryStore.transaction` deep-copied every collection (manuscript text included) as its rollback point,
  and every billed call runs in a transaction. The cost grew with calls × stored text.
- **Fixed:** rows are never changed in place, so the rollback point now copies each collection's row list only. The
  two-pass strategy also builds each passage's map view once, not three times. The same runs take 0.44 s and 0.1 s.
  Outputs are unchanged (the one-pass fingerprint is identical before and after).
- **Tests:** the store contract (`test/storageContract.js`, run for every store by `test/storage.test.js`) covers
  rollback of inserts, updates, removals, id counters, module collections and a failing nested transaction.
