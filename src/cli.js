#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DEFAULT_CATALOG_PATH, createApp, createDefaultProviders } from './app.js';
import { PROJECT_ROOT, loadAppConfig } from './config/appConfig.js';
import { createLogSystem } from './log/index.js';
import { formatProblems, validateCatalog } from './ai/catalogValidator.js';
import { EXPORT_FORMATS, exportManuscript } from './manuscript/exporter.js';
import { LINT_RULES, lintManuscript } from './manuscript/lint.js';
import { overusedWords, topWords, vocabularyRichness } from './manuscript/wordFrequency.js';
import { parseFailureSpecs } from './ai/providers/mockProvider.js';
import { manuscriptStats } from './manuscript/stats.js';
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
  runs                           List stored runs, newest first (needs --store)
  budgets                        Show provider budgets, holds and spending
  stats    <file>                Word, sentence, dialogue and readability stats (no AI calls)
  lint     <file>                Formatting problems: quotes, brackets, spaces, dashes (exit 1 if any)
  words    <file>                Most used and overused words (no AI calls)
  export   <file>                Write the manuscript as clean md or txt with detected chapters
  check-config [catalog.json]    Validate a model catalog (default: config/catalog.json)

Options:
  --model <key>        Model key from config/catalog.json
  --strategy <name>    Processing strategy (default: one-pass-memory; see GET /strategies)
  --concurrency <n>    With two-pass-memory: calls in flight at once, extraction included
  --store <path>       ":memory:" (default) or a .json file to persist data
  --format <fmt>       Report format: md | html | json | csv | txt; export: md | txt (default: md)
  --out <path>         Write the report to a file instead of stdout
  --fail <spec>        Inject mock failures, e.g. 2:3:rate_limit or 2:1:timeout:extract (repeatable)
  --retry-delay <ms>   Base retry delay in ms (default: 0 in the CLI)
  --status <status>    With runs: only runs in this status (queued, running, completed, failed)
  --limit <n>          With runs or words: show at most n rows (default: 20)
  --json               With runs, budgets, stats, lint and words: print JSON instead of a table
  --rule <id>          With lint: only run this rule (repeatable). Rules: ${LINT_RULES.map((r) => r.id).join(', ')}
  --numbered           With export: number the chapter headings
  --verbose            Print warnings and errors from the log as they happen (default: a one-line count at the end)
  --help               Show this help`;

const OPTIONS = {
  model: { type: 'string' },
  strategy: { type: 'string', default: 'one-pass-memory' },
  concurrency: { type: 'string' },
  store: { type: 'string', default: ':memory:' },
  format: { type: 'string', default: 'md' },
  out: { type: 'string' },
  fail: { type: 'string', multiple: true, default: [] },
  'retry-delay': { type: 'string', default: '0' },
  status: { type: 'string' },
  limit: { type: 'string', default: '20' },
  json: { type: 'boolean', default: false },
  rule: { type: 'string', multiple: true, default: [] },
  numbered: { type: 'boolean', default: false },
  verbose: { type: 'boolean', default: false },
  help: { type: 'boolean', default: false },
};

/**
 * Runs the CLI.
 *
 * Log entries go to the rotating log files as configured. Entries the log
 * would echo to the terminal (warnings and errors by default) are printed
 * only with --verbose; otherwise one line at the end says how many there were
 * and how to read them.
 *
 * @param {string[]} argv arguments without the node binary and script path
 * @param {{stdout?: (text: string) => void, stderr?: (text: string) => void, logger?: import('./shared/runtime.js').Logger, appConfig?: string|object}} [io]
 *   `logger` replaces the log system (tests pass an in-memory one); `appConfig` overrides config/app.config.json
 * @returns {Promise<number>} exit code
 */
export async function main(argv, { stdout = (text) => process.stdout.write(text), stderr = (text) => process.stderr.write(text), logger, appConfig } = {}) {
  const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  const [command, target] = positionals;
  if (values.help || !command) {
    stdout(`${USAGE}\n`);
    return command || values.help ? 0 : 1;
  }

  if (command === 'check-config') {
    return checkConfig(target ?? DEFAULT_CATALOG_PATH, values, (line = '') => stdout(`${line}
`));
  }

  const held = { warn: 0, danger: 0, channels: new Set(), unfiled: 0 };
  const logConfig = logger ? null : loadAppConfig(appConfig).components.log;
  const log = logConfig && createLogSystem(logConfig, {
    root: PROJECT_ROOT,
    stderr,
    echo: values.verbose ? stderr : (_, level, channel) => {
      held[level === 'danger' ? 'danger' : 'warn'] += 1;
      held.channels.add(channel);
      if (!log.channels().find((c) => c.name === channel)?.levels.includes(level)) held.unfiled += 1;
    },
  });
  const app = createApp({
    logger,
    ...(log && { log }),
    store: createStore(values.store),
    providers: createDefaultProviders({ failures: parseFailureSpecs(values.fail) }),
    retry: { baseDelayMs: Number(values['retry-delay']) },
  });
  try {
    return await runCommand(app, { command, target, values, stdout });
  } finally {
    if (held.warn + held.danger) stderr(`${heldSummary(held)}\n`);
  }
}

/** The line the CLI prints instead of the warnings and errors it held back. */
function heldSummary(held) {
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const what = [held.danger && plural(held.danger, 'error'), held.warn && plural(held.warn, 'warning')].filter(Boolean).join(' and ');
  const read = [...held.channels].map((channel) => `npm run logs -- show ${channel} --level warn,danger`).join(' · ');
  return held.unfiled
    ? `${what} held back (not all are written to log files): rerun with --verbose to see them`
    : `${what} logged. Read them: ${read} (or rerun with --verbose)`;
}

async function runCommand(app, { command, target, values, stdout }) {
  const print = (line = '') => stdout(`${line}\n`);
  app.logger.info('cli.command', { command, target: target ?? null, model: values.model ?? null, strategy: values.strategy });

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

  if (command === 'runs') {
    const limit = Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new AppError('VALIDATION_ERROR', '--limit must be a positive whole number');
    const runs = app.runs.listRuns({ status: values.status, limit });
    if (values.json) return printJson(print, runs);
    if (!runs.length) {
      print(values.status ? `No ${values.status} runs.` : 'No runs stored. Use --store <file.json> to keep runs between commands.');
      return 0;
    }
    print(`${'ID'.padEnd(10)} ${'STATUS'.padEnd(10)} ${'MODEL'.padEnd(12)} ${'CALLS'.padStart(5)} ${'ACTUAL'.padStart(10)} ${'ESTIMATE'.padStart(10)}  MANUSCRIPT`);
    for (const run of runs) {
      print(`${run.id.padEnd(10)} ${run.status.padEnd(10)} ${run.modelKey.padEnd(12)} ${String(run.calls).padStart(5)} ` +
        `${formatUsd(run.actualMicros).padStart(10)} ${formatUsd(run.estimatedMicros).padStart(10)}  ${run.manuscriptTitle ?? '?'}`);
    }
    return 0;
  }

  if (command === 'budgets') {
    const budgets = app.catalog.listProviders().map((provider) => app.budget.getSummary(provider.key));
    if (values.json) return printJson(print, budgets);
    print(`${'PROVIDER'.padEnd(10)} ${'REMAINING'.padStart(10)} ${'HELD'.padStart(10)} ${'AVAILABLE'.padStart(10)} ${'SPENT'.padStart(10)}  RESERVATIONS`);
    for (const b of budgets) {
      print(`${b.providerKey.padEnd(10)} ${formatUsd(b.remaining).padStart(10)} ${formatUsd(b.held).padStart(10)} ` +
        `${formatUsd(b.available).padStart(10)} ${formatUsd(b.spent).padStart(10)}  ${b.reservations} (${b.heldReservations} held)`);
    }
    return 0;
  }

  requireValue(target, 'file');

  if (command === 'lint') {
    const { manuscript } = app.manuscripts.ingest({ fileName: basename(target), content: readFileSync(target) });
    let result;
    try {
      result = lintManuscript(manuscript.text, { rules: values.rule });
    } catch (error) {
      if (error instanceof RangeError) throw new AppError('VALIDATION_ERROR', error.message);
      throw error;
    }
    if (values.json) {
      printJson(print, result);
    } else if (!result.findings.length) {
      print(`${basename(target)}: no formatting problems found`);
    } else {
      for (const f of result.findings) print(`${basename(target)}:${f.line}:${f.column}  ${f.rule.padEnd(32)} ${f.message}  ${f.excerpt}`);
      const summary = Object.entries(result.counts).map(([rule, n]) => `${rule} ${n}`).join(', ');
      print(`${Object.values(result.counts).reduce((a, b) => a + b, 0)} problem(s): ${summary}${result.truncated ? ' (some not shown)' : ''}`);
    }
    return result.findings.length ? 1 : 0;
  }

  if (command === 'words') {
    const { manuscript, chapters } = app.manuscripts.ingest({ fileName: basename(target), content: readFileSync(target) });
    const exclude = chapters.flatMap((c) => c.title.match(/[A-Za-z]+/g) ?? []);
    const limit = Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new AppError('VALIDATION_ERROR', '--limit must be a positive whole number');
    const result = {
      words: manuscript.wordCount,
      vocabularyRichness: vocabularyRichness(manuscript.text),
      top: topWords(manuscript.text, { limit, exclude }),
      overused: overusedWords(manuscript.text, { exclude }),
    };
    if (values.json) return printJson(print, result);
    print(`${manuscript.title}: ${result.words} words, vocabulary richness ${result.vocabularyRichness}% distinct`);
    print(`${'WORD'.padEnd(20)} ${'COUNT'.padStart(6)} ${'PER 1K'.padStart(7)}`);
    for (const w of result.top) print(`${w.word.padEnd(20)} ${String(w.count).padStart(6)} ${String(w.perThousand).padStart(7)}`);
    if (result.overused.length) {
      print(`Possibly overused (names included; ignore the ones that are characters or places):`);
      print(`  ${result.overused.map((w) => `${w.word}${w.crutch ? '*' : ''} (${w.perThousand}/1k)`).join(', ')}`);
      if (result.overused.some((w) => w.crutch)) print('  * crutch word editors often cut');
    }
    return 0;
  }

  if (command === 'export') {
    const format = values.format === 'md' || values.format === 'txt' ? values.format : null;
    if (!format) throw new AppError('VALIDATION_ERROR', `export supports --format ${EXPORT_FORMATS.join(' or ')}`);
    const { manuscript, chapters } = app.manuscripts.ingest({ fileName: basename(target), content: readFileSync(target) });
    const output = exportManuscript(manuscript, chapters, { format, numbered: values.numbered });
    if (values.out) {
      writeFileSync(values.out, output);
      print(`Exported ${chapters.length} chapter(s) to ${values.out}`);
    } else {
      stdout(output);
    }
    return 0;
  }

  if (command === 'stats') {
    const { manuscript, chapters } = app.manuscripts.ingest({ fileName: basename(target), content: readFileSync(target) });
    const stats = manuscriptStats(manuscript, chapters);
    if (values.json) return printJson(print, stats);
    const o = stats.overall;
    print(`${stats.title}: ${o.words} words, ${o.sentences} sentences, ${o.paragraphs} paragraphs, about ${o.readingMinutes} min to read`);
    print(`Average sentence ${o.avgSentenceWords} words (longest ${o.longestSentenceWords}) · dialogue ${o.dialoguePercent}% · reading ease ${o.readingEase ?? 'n/a'}`);
    print(`${'#'.padStart(3)} ${'CHAPTER'.padEnd(40)} ${'WORDS'.padStart(6)} ${'AVG'.padStart(5)} ${'DLG%'.padStart(5)} ${'EASE'.padStart(6)}`);
    for (const c of stats.chapters) {
      print(`${String(c.index).padStart(3)} ${truncate(c.title, 40).padEnd(40)} ${String(c.words).padStart(6)} ${String(c.avgSentenceWords).padStart(5)} ` +
        `${String(c.dialoguePercent).padStart(5)} ${String(c.readingEase ?? '-').padStart(6)}`);
    }
    for (const outlier of stats.outliers) {
      print(`Note: "${outlier.title}" is ${outlier.ratio}x the median chapter length.`);
    }
    return 0;
  }

  requireValue(values.model, '--model');
  const { manuscript, chapters } = app.manuscripts.ingest({ fileName: basename(target), content: readFileSync(target) });
  const request = { manuscriptId: manuscript.id, modelKey: values.model, strategy: values.strategy };
  if (values.concurrency !== undefined) request.options = { concurrency: Number(values.concurrency) };

  if (command === 'inspect') {
    const estimate = app.runs.estimate(request);
    print(`${manuscript.title}: ${manuscript.wordCount} words, detected by ${manuscript.detectedBy} (confidence ${manuscript.detectionConfidence.toFixed(2)})`);
    const splits = app.manuscripts.getSplits(manuscript.id, values.model, estimate.splitTokens);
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

function checkConfig(path, values, print) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    print(`${path}: cannot read catalog: ${error.message}`);
    return 1;
  }
  const problems = validateCatalog(raw);
  if (values.json) {
    printJson(print, problems);
  } else if (!problems.length) {
    print(`${path}: OK (${raw.providers.length} providers, ${raw.models.length} models)`);
  } else {
    print(formatProblems(problems));
  }
  return problems.some((p) => p.level === 'error') ? 1 : 0;
}

function printJson(print, value) {
  print(JSON.stringify(value, null, 2));
  return 0;
}

function truncate(text, width) {
  return text.length > width ? `${text.slice(0, width - 1)}…` : text;
}

function requireValue(value, name) {
  if (!value) throw new AppError('VALIDATION_ERROR', `Missing ${name}. Run with --help for usage.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // Output piped into a command that stops reading early (e.g. "| head") is a normal end, not a crash.
  process.stdout.on('error', (error) => { if (error.code === 'EPIPE') process.exit(process.exitCode ?? 0); else throw error; });
  main(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      process.stderr.write(`Error: ${error.message}\n`);
      process.exitCode = 1;
    });
}
