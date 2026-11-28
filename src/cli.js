#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createApp, createDefaultProviders } from './app.js';
import { parseFailureSpecs } from './ai/providers/mockProvider.js';
import { getRenderer } from './report/renderers.js';
import { AppError } from './shared/errors.js';
import { formatUsd } from './shared/money.js';
import { createStore } from './storage/createStore.js';

const USAGE = `Usage: beta-reader <command> [options]

Commands:
  models                         List active models and provider budgets
  inspect  <file> --model <key>  Show detected chapters and splits
  estimate <file> --model <key>  Estimate cost
  run      <file> --model <key>  Review a manuscript and write a report
  report   <runId>               Render the report of a stored run (needs --store)

Options:
  --model <key>        Model key from config/catalog.json
  --strategy <name>    Processing strategy (default: one-pass-memory)
  --store <path>       ":memory:" (default) or a .json file to persist data
  --format <fmt>       Report format: md | html | json (default: md)
  --out <path>         Write the report to a file instead of stdout
  --fail <spec>        Inject mock failures, e.g. 2:3:rate_limit (repeatable)
  --retry-delay <ms>   Base retry delay in ms (default: 0 in the CLI)
  --help               Show this help`;

const OPTIONS = {
  model: { type: 'string' },
  strategy: { type: 'string', default: 'one-pass-memory' },
  store: { type: 'string', default: ':memory:' },
  format: { type: 'string', default: 'md' },
  out: { type: 'string' },
  fail: { type: 'string', multiple: true, default: [] },
  'retry-delay': { type: 'string', default: '0' },
  help: { type: 'boolean', default: false },
};

/**
 * Runs the CLI.
 *
 * @param {string[]} argv arguments without the node binary and script path
 * @param {{stdout?: (text: string) => void}} [io]
 * @returns {Promise<number>} exit code
 */
export async function main(argv, { stdout = (text) => process.stdout.write(text) } = {}) {
  const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  const [command, target] = positionals;
  if (values.help || !command) {
    stdout(`${USAGE}\n`);
    return command || values.help ? 0 : 1;
  }

  const app = createApp({
    store: createStore(values.store),
    providers: createDefaultProviders({ failures: parseFailureSpecs(values.fail) }),
    retry: { baseDelayMs: Number(values['retry-delay']) },
  });
  const print = (line = '') => stdout(`${line}\n`);

  if (command === 'models') {
    for (const model of app.catalog.listModels({ status: 'active' })) {
      print(`${model.key.padEnd(14)} ${model.displayName.padEnd(14)} provider=${model.provider} context=${model.contextSize}`);
    }
    for (const provider of app.catalog.listProviders()) {
      const balance = app.budget.getBalance(provider.key);
      print(`budget ${provider.key}: remaining ${formatUsd(balance.remaining)}, available ${formatUsd(balance.available)}`);
    }
    return 0;
  }

  if (command === 'report') {
    requireValue(target, 'runId');
    return emitReport(app, target, values, print);
  }

  requireValue(target, 'file');
  requireValue(values.model, '--model');
  const { manuscript, chapters } = app.manuscripts.ingest({ fileName: basename(target), content: readFileSync(target) });
  const request = { manuscriptId: manuscript.id, modelKey: values.model, strategy: values.strategy };

  if (command === 'inspect') {
    const estimate = app.runs.estimate(request);
    print(`${manuscript.title}: ${manuscript.wordCount} words, detected by ${manuscript.detectedBy} (confidence ${manuscript.detectionConfidence.toFixed(2)})`);
    const splits = app.store.find('splits', { manuscriptId: manuscript.id, modelKey: values.model });
    for (const chapter of chapters) {
      const parts = splits.filter((s) => s.chapterId === chapter.id);
      print(`  [${chapter.index}] ${chapter.title} · ${chapter.wordCount} words · ${parts.length} split(s): ${parts.map((s) => s.tokenCount).join(', ')} tokens`);
    }
    print(`${estimate.splits} splits total`);
    return 0;
  }

  if (command === 'estimate') {
    const estimate = app.runs.estimate(request);
    print(`${manuscript.title} · ${estimate.modelKey} · ${estimate.strategy}`);
    for (const chapter of estimate.byChapter) print(`  ${chapter.title.padEnd(40)} ${formatUsd(chapter.micros)} (${chapter.calls} calls)`);
    print(`Total: ${formatUsd(estimate.totalMicros)} for ${estimate.calls} calls · available ${formatUsd(estimate.availableMicros)} · ${estimate.affordable ? 'affordable' : 'NOT affordable'}`);
    return 0;
  }

  if (command === 'run') {
    const run = await app.runs.process(request);
    const details = app.runs.getRun(run.id);
    const balance = app.budget.getBalance(details.providerKey);
    print(`Run ${run.id} ${run.status} · ${details.usage.calls} provider calls (${details.usage.okCalls} ok, ${details.usage.failedCalls} failed) · ` +
      `estimated ${formatUsd(run.estimatedMicros)} · actual ${formatUsd(run.actualMicros)} · budget remaining ${formatUsd(balance.remaining)}`);
    if (run.status !== 'completed') {
      print(`Error: ${run.error?.message}`);
      return 2;
    }
    return emitReport(app, run.id, values, print);
  }

  throw new AppError('VALIDATION_ERROR', `Unknown command: ${command}`);
}

function emitReport(app, runId, values, print) {
  const renderer = getRenderer(values.format);
  const output = renderer.render(app.runs.getReport(runId));
  if (values.out) {
    writeFileSync(values.out, output);
    print(`Report written to ${values.out}`);
  } else {
    print(output);
  }
  return 0;
}

function requireValue(value, name) {
  if (!value) throw new AppError('VALIDATION_ERROR', `Missing ${name}. Run with --help for usage.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      process.stderr.write(`Error: ${error.message}\n`);
      process.exitCode = 1;
    });
}
