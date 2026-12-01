# Extending

Every extension point follows the same pattern: implement a small interface, then register it in `src/app.js`
(or the registry noted below). Use the existing implementation as the template.

## New file format (e.g. DOCX, PDF)

Copy `src/manuscript/readers/txtReader.js`.

```js
export const docxReader = {
  format: 'docx',
  extensions: ['.docx'],
  read(content) {
    return { text: normalizeText(extractText(content)), title: null };
  },
};
```

Register it in `createApp`: `new ReaderRegistry([txtReader, markdownReader, docxReader, epubReader])`.

For ZIP-based formats (DOCX, EPUB, ODT) use `ZipArchive` from `src/shared/zip.js`: it verifies checksums, rejects
encrypted and ZIP64 archives, path traversal and archives that expand past 50 MB. `src/shared/xml.js` has the
entity decoding and attribute helpers both bundled readers use. Emit chapter headings as Markdown (`# Title`) so
the Markdown heading detector finds them, as `docxReader` and `epubReader` do.

Test a new binary format with a generated file rather than a committed fixture where you can: see
`src/tools/documentBuilders.js`.

## New chapter detector

Return `{ confidence, headings: [{ title, start }] }` or `null`. `start` is the absolute offset of the heading line.
See `src/manuscript/detection/markdownHeadingDetector.js`. Add it to the `DetectorRegistry` list in `createApp`.

Confidence decides which detector wins. Current values for reference:

| Detector | Confidence |
|---|---|
| `table-of-contents` | up to 0.95 |
| `part-headings` | 0.93 when chapter numbering restarts in each part, 0.7 for parts only, 0.6 otherwise |
| `numbered-headings` | 0.55 to 0.9, by how sequential the numbers are |
| `markdown-headings` | 0.85 |
| `scene-breaks` | 0.5 to 0.6, a fallback that only beats "Full Text" |

## New AI provider

Implement `{ key, complete({ model, prompt, maxOutputTokens, meta }) → { text, usage: { inputTokens, outputTokens } } }`.
Throw `ProviderError(kind, message, { retryable, usage })` on failure. Set `retryable` correctly; the job runner
relies on it. Honour `maxOutputTokens` when it is set (extraction calls are capped below the model's limit, and
estimates rely on it). Answer every prompt `task` the same way: the task only matters to the offline mock and replay
providers. Read API keys from environment variables only, never from files in the repository.

Add the provider and its models to `config/catalog.json`, and register the client in `createDefaultProviders`.

## New processing strategy

Implement the `Strategy` typedef in `src/strategies/strategyRegistry.js`:

- `plan(ctx)` must never under-estimate, because its total is what gets reserved. `ctx.prompts` prices any template.
- `passes` lists the job passes to create (one job per split per pass).
- `run(ctx)` must go through `ctx.jobRunner.execute` and `ctx.callProvider` (or `ctx.callReview`), so retries,
  idempotency and billing apply. Pass `parse` to turn the text into a result: a parse error that is a retryable
  `ProviderError` is billed and retried. Read results back with `ctx.getResult` so that skipped (already succeeded)
  jobs still contribute. Return `{ memory }` in the small `{characters, places, recentEvents}` shape.
- Optional `splitBudget({ model, prompts, defaults })` sets the prompt overhead and memory budget passages must
  leave room for; it gets its own split set.
- Optional `validateOptions(options)` checks and normalises per-run options (`POST /runs` `options`); without it the
  strategy takes none.

Register it in the `StrategyRegistry` list in `createApp`, or ship it in an app module (below).

## New app module

For a feature that spans layers (storage, prompts, a strategy, routes, report), write an `AppModule` (typedef in
`src/app.js`) and add it to `defaultModules()`. `src/memoryMap/index.js` is the example.

```js
export function createMyModule() {
  return {
    name: 'my-module',
    collections: { myThings: 'thg' },                 // store.defineCollection for each
    templates: { 'my-template-v1': { task, system, user } },
    strategies: ({ store, catalog, prompts, logger, clock }) => [myStrategy],
    routes: (app) => [{ method: 'GET', path: '/runs/:id/things', handler: ({ params, query }) => ({ json: … }) }],
    reportSections: [({ run, manuscript, chapters, store }) => ({ id, title, blocks: [{ heading, items }] }) /* or null */],
    register: (app) => app.providers.get('mock').registerTask?.('my-task', (prompt) => '…'),
  };
}
```

Rules:

- **Nothing outside the module imports it**, except `src/app.js`. The module imports only generic parts of the app
  (`shared/`, prompt markers). Copy the boundary test in `test/memoryMapModule.test.js`.
- **Create one instance per app.**
- **Unplugging must be safe:** `createApp({ modules: [] })` keeps every other feature working. The store keeps the
  module's rows untouched while it is off.

## Logging from a new module

Take a channel from the log system, and add the channel to `config/app.config.json`:

```js
strategies: ({ log }) => { const logger = log.channel('my-module'); … }   // in an AppModule
```

```json
"channels": { "app": {}, "http": {}, "memory-map": {}, "my-module": {} }
```

- **Log each important step** at a level that fits: `debug` for detail, `info` for milestones, `success` for
  completions, `warn` for handled trouble, `danger` for failures.
- **Event names** are `area.what_happened` (`memory.delta_saved`).
- **Data goes in fields,** not in the event name.
- **Unconfigured channels:** until the channel is configured, its entries go to the fallback channel (`app`), marked
  with their channel name.
- **Document the events** in [src/log/README.md](../src/log/README.md#events).

## New storage backend

Implement the store contract described in `src/storage/memoryStore.js` and add a factory for its file extension in
`src/storage/createStore.js`. Prove it with the shared contract tests:

```js
import { runStoreContract } from './storageContract.js';
runStoreContract('my backend', () => new MyStore(':memory:'));
```

## New report format

Add a `{ format, contentType, extension, render(report) }` object to `RENDERERS` in `src/report/renderers.js`.
Escape all manuscript-derived text in markup formats. For spreadsheet formats, quote with `csvCell`, which also
neutralizes cells that would run as formulas.

## New lint rule

Add a `{ id, description, scope, check(text) }` object to `LINT_RULES` in `src/manuscript/lint.js`. `scope:
'paragraph'` rules get one paragraph at a time (headings are skipped); `'manuscript'` rules get the whole text and
should report a style problem once. `check` returns `{ index, length?, message }` items with offsets into the text it
was given; line and column are worked out for you.

## Catalog checks

`src/ai/catalogValidator.js` returns every problem with a path (`models[2].contextSize`) and a level. Errors stop
`ModelCatalog` from loading; warnings only show in `beta-reader check-config`. Add a check there when you add a field
to `config/catalog.json`.

## New review check (mock provider)

Add a function returning `ReviewIssue[]` to `src/ai/providers/styleChecks.js` and call it from `runStyleChecks`.
Keep it deterministic and give it a fixed threshold, so reports stay identical between runs.
