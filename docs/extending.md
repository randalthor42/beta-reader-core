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

Register it in `createApp`: `new ReaderRegistry([txtReader, markdownReader, docxReader])`.

## New chapter detector

Return `{ confidence, headings: [{ title, start }] }` or `null`. `start` is the absolute offset of the heading line.
See `src/manuscript/detection/markdownHeadingDetector.js`. Add it to the `DetectorRegistry` list in `createApp`.

## New AI provider

Implement `{ key, complete({ model, prompt, meta }) → { text, usage: { inputTokens, outputTokens } } }`.
Throw `ProviderError(kind, message, { retryable, usage })` on failure. Set `retryable` correctly; the job runner
relies on it. Read API keys from environment variables only, never from files in the repository.

Add the provider and its models to `config/catalog.json`, and register the client in `createDefaultProviders`.

## New processing strategy

Implement the `Strategy` typedef in `src/strategies/strategyRegistry.js`:

- `plan(ctx)` must never under-estimate, because its total is what gets reserved.
- `passes` lists the job passes to create (one job per split per pass).
- `run(ctx)` must go through `ctx.jobRunner.execute` and `ctx.callReview` so retries, idempotency and billing
  apply. Read results back with `ctx.getResult` so that skipped (already succeeded) jobs still contribute.

Register it in the `StrategyRegistry` list in `createApp`.

## New storage backend

Implement the store contract described in `src/storage/memoryStore.js` and add a factory for its file extension in
`src/storage/createStore.js`. Prove it with the shared contract tests:

```js
import { runStoreContract } from './storageContract.js';
runStoreContract('my backend', () => new MyStore(':memory:'));
```

## New report format

Add a `{ format, contentType, extension, render(report) }` object to `RENDERERS` in `src/report/renderers.js`.
Escape all manuscript-derived text in markup formats.
