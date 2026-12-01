#!/usr/bin/env node
/**
 * Simulates review runs on generated stories and scores each against its
 * story's ground truth.
 *
 *   npm run simulate [-- options]        in-process: calls the services directly
 *   npm run simulate:http [-- options]   through the HTTP API: starts a temporary server on a free port,
 *                                        and stops it when the simulation ends (or pass --url to use a running server)
 *
 * Several stories by default (config defaults.stories), each from the next
 * config variation, with seeds base, base+1, ... One app (one server) serves
 * them all, one after another. Per story: generate → upload → list strategies
 * and models → estimate → run (with progress) → budgets → reports in every
 * format → story map, views and deltas → scorecard. Exit code: 0 every check
 * of every story passes, 1 bad arguments or setup, 2 a check failed or the
 * simulation broke.
 *
 * Options (defaults in config/simulate.config.json):
 *   --stories N           how many stories (1-50)                    --model KEY      model from config/catalog.json
 *   --strategy NAME       one-pass-memory | two-pass-memory          --format FMT     upload format: txt md html rtf docx odt epub
 *   --concurrency N       two-pass calls in flight at once (1-16)
 *   --extractor NAME      oracle (exact, from the ground truth) | heuristic (the mock's own)
 *   --latency MS          mock latency of a review call (every one-pass call is one)
 *   --extract-latency MS  mock latency of an extraction call (default: latency × extractLatencyRatio)
 *   --fail SPEC           inject failures into every run, e.g. 3:1:timeout:extract (repeatable)
 *   --expect OUTCOME      completed | failed                         --timeout S      give up on a run after S seconds
 *   --http                go through the HTTP API                    --url URL        use a running server instead of a temporary one
 *   --host H --port N     temporary server address (port 0 = any free port)
 *   --json                print the result as JSON                   --out DIR        save scorecards, reports, maps and ground truth
 *   --quiet               no progress line
 *   --config FILE         story generator config override           --memory-config FILE   memory map config override
 *   --simulate-config FILE  simulate config override
 *   Story options, as for npm run story, apply to every story: --seed 7 --chapters 30 --wordsPerChapter 2000-3000 ...
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseFailureSpecs } from '../src/ai/providers/mockProvider.js';
import { createServer } from '../src/http/server.js';
import { loadMemoryMapConfig } from '../src/memoryMap/config.js';
import { OPTION_NAMES, loadStoryConfig } from '../test/support/story/config.js';
import { generateStory } from '../test/support/story/generator.js';
import { EXTRACTORS, MAX_STORIES, OUTCOMES, loadSimulateConfig, planStories } from '../test/support/simulate/config.js';
import { HttpDriver, ServiceDriver } from '../test/support/simulate/drivers.js';
import { renderScorecard, renderStoryLine, renderTotals } from '../test/support/simulate/scorecard.js';
import { createSimulationApp, simulate } from '../test/support/simulate/simulation.js';

const FLAGS = {
  http: 'flag', json: 'flag', quiet: 'flag',
  stories: 'int', url: 'string', host: 'string', port: 'int', model: 'string', strategy: 'string', concurrency: 'int', extractor: 'string',
  latency: 'int', 'extract-latency': 'int', fail: 'list', format: 'string', timeout: 'int', expect: 'string', out: 'string',
  config: 'string', 'memory-config': 'string', 'simulate-config': 'string',
};
const LOCAL_ONLY = ['latency', 'extract-latency', 'fail', 'memory-config', 'host', 'port'];

/**
 * @param {string[]} argv
 * @returns {{flags: object, story: object}} simulation flags and story options
 * @throws {Error} on unknown or malformed arguments
 */
export function parseArgs(argv) {
  const flags = { fail: [] };
  const story = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = /^-[a-zA-Z]{2,}$/.test(argv[i]) ? `-${argv[i]}` : argv[i];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument "${arg}"`);
    const key = arg.slice(2);
    const type = FLAGS[key];
    const next = argv[i + 1];
    const hasValue = next !== undefined && !next.startsWith('--');
    if (type === 'flag') {
      flags[key] = true;
    } else if (type) {
      if (!hasValue) throw new Error(`--${key} needs a value`);
      i += 1;
      if (type === 'int') {
        if (!/^\d+$/.test(next)) throw new Error(`--${key} must be a whole number, got "${next}"`);
        flags[key] = Number(next);
      } else if (type === 'list') flags[key].push(next);
      else flags[key] = next;
    } else if (OPTION_NAMES.includes(key)) {
      story[key] = hasValue ? parseValue(argv[(i += 1)]) : true;
    } else {
      throw new Error(`Unknown option --${key}. Simulate options: ${Object.keys(FLAGS).join(', ')}; story options: ${OPTION_NAMES.join(', ')}`);
    }
  }
  if (flags.url) {
    flags.http = true;
    const local = LOCAL_ONLY.filter((k) => k in flags && !(k === 'fail' && !flags.fail.length));
    if (local.length) throw new Error(`--${local.join(', --')} ${local.length > 1 ? 'configure' : 'configures'} the local app and cannot be used with --url`);
    if (flags.extractor) throw new Error('--extractor configures the local app; with --url the server\'s own extractor is used');
  }
  if (flags.stories !== undefined && !(flags.stories >= 1 && flags.stories <= MAX_STORIES)) throw new Error(`--stories must be from 1 to ${MAX_STORIES}`);
  if (flags.extractor && !EXTRACTORS.includes(flags.extractor)) throw new Error(`--extractor must be one of ${EXTRACTORS.join(', ')}`);
  if (flags.expect && !OUTCOMES.includes(flags.expect)) throw new Error(`--expect must be one of ${OUTCOMES.join(', ')}`);
  return { flags, story };
}

/**
 * @param {string[]} argv
 * @param {{stdout?: (t: string) => void, stderr?: (t: string) => void, progress?: boolean}} [io]
 * @returns {Promise<number>} exit code
 */
export async function main(argv, { stdout = (t) => process.stdout.write(t), stderr = (t) => process.stderr.write(t), progress = process.stderr.isTTY } = {}) {
  let flags;
  let config;
  let memoryConfig;
  let plan;
  try {
    let storyOptions;
    ({ flags, story: storyOptions } = parseArgs(argv));
    config = loadSimulateConfig(flags['simulate-config']);
    memoryConfig = loadMemoryMapConfig(flags['memory-config']);
    const baseSeed = loadStoryConfig(flags.config).defaults.seed;
    const count = flags.stories ?? config.defaults.stories;
    plan = planStories({ count, variations: config.variations, explicit: storyOptions, baseSeed })
      .map((entry) => {
        try {
          return { ...entry, story: generateStory(entry.options, { config: flags.config }) };
        } catch (error) {
          if (count > 1) error.message = `Story ${entry.number} (${entry.label}, seed ${entry.options.seed}): ${error.message}`;
          throw error;
        }
      });
    parseFailureSpecs(flags.fail);
  } catch (error) {
    stderr(`${error.message}\n`);
    return 1;
  }

  const d = config.defaults;
  const latencyMs = flags.latency ?? d.latencyMs;
  const extractLatencyMs = flags['extract-latency'] ?? Math.round(latencyMs * d.extractLatencyRatio);
  const settings = {
    mode: flags.http ? 'http' : 'service',
    modelKey: flags.model ?? d.model,
    strategy: flags.strategy ?? d.strategy,
    options: flags.concurrency !== undefined ? { concurrency: flags.concurrency } : undefined,
    extractor: flags.url ? 'server' : flags.extractor ?? d.extractor,
    format: flags.format ?? d.format,
    expect: flags.expect ?? d.expect,
    ...(!flags.url && { latencyMs, extractLatencyMs }),
    pollMs: d.pollMs,
    timeoutMs: (flags.timeout ?? d.timeoutSeconds) * 1000,
    reportFormats: config.checks.reportFormats,
    dormantViewBudget: config.checks.dormantViewBudget,
    dormantRule: memoryConfig.view.dormant,
  };

  let server = null;
  let app = null;
  let driver;
  let instrumentation;
  let where;
  try {
    if (!flags.url) {
      ({ app, instrumentation } = createSimulationApp({
        stories: plan.map((p) => p.story), extractor: settings.extractor, latencyMs, extractLatencyMs,
        failures: parseFailureSpecs(flags.fail), retryDelayMs: d.retryDelayMs, memoryConfig: flags['memory-config'],
      }));
    }
    if (settings.mode === 'service') {
      driver = new ServiceDriver(app);
      where = 'service (in-process)';
    } else if (flags.url) {
      driver = new HttpDriver(flags.url);
      where = `http ${flags.url}`;
    } else {
      server = createServer(app);
      await new Promise((resolve, reject) => server.once('error', reject).listen(flags.port ?? config.server.port, flags.host ?? config.server.host, resolve));
      const { address, port } = server.address();
      const base = `http://${address.includes(':') ? `[${address}]` : address}:${port}`;
      driver = new HttpDriver(base);
      where = `http, temporary server ${base} (stopped when finished)`;
    }
  } catch (error) {
    await stop(server);
    stderr(`Could not start the simulation: ${error.message}\n`);
    return 1;
  }

  const single = plan.length === 1;
  const describeStory = ({ story }) => {
    const words = story.chapters.reduce((sum, c) => sum + c.words, 0);
    return `"${story.title}" · ${story.chapters.length} chapters · ${words} words · kit ${story.bible.kit} · seed ${story.options.seed}`;
  };
  const header = {
    title: `SIMULATION: ${settings.strategy} on ${settings.modelKey}${single ? '' : ` · ${plan.length} stories`}`,
    lines: [
      `mode       ${where}`,
      ...(single ? [`story      ${describeStory(plan[0])} · uploaded as ${settings.format}`] : [`stories    uploaded as ${settings.format}, one after another`]),
      `extractor  ${settings.extractor}${settings.options ? ` · options ${JSON.stringify(settings.options)}` : ''}${flags.fail.length ? ` · failures ${flags.fail.join(' ')}` : ''} · expect ${settings.expect}`,
      ...(latencyMs || extractLatencyMs ? [`latency    review call ${latencyMs} ms · extraction call ${extractLatencyMs} ms`] : []),
    ],
  };
  const chatty = !flags.json && !flags.quiet;
  if (chatty || (!flags.json && !single)) stdout(`${header.title}\n${header.lines.map((l) => `  ${l}`).join('\n')}\n\n`);

  const results = [];
  try {
    for (const entry of plan) {
      const prefix = single ? '' : `story ${entry.number}/${plan.length} · `;
      const result = await simulate({
        driver, story: entry.story, settings, instrumentation,
        onProgress: progress && chatty ? (run) => stderr(`\r  ${prefix}${describeProgress(run)}   `) : undefined,
      });
      if (progress && chatty) stderr('\n');
      results.push({ entry, result });
      if (!flags.json && !single) stdout(renderStoryLine(entry, describeStory(entry), result));
    }
  } catch (error) {
    stderr(`\nSimulation failed: ${error.message}\n`);
    return 2;
  } finally {
    await stop(server);
  }

  const passed = results.every(({ result }) => result.passed);
  const summaries = results.map(({ entry, result }) => {
    const { artifacts, ...summary } = result;
    return { story: entry.number, variation: entry.label, title: entry.story.title, options: entry.story.options, ...summary };
  });
  if (flags.out) save(flags.out, results, { settings, passed });
  if (flags.json) {
    stdout(`${JSON.stringify({ settings, passed, stories: summaries }, null, 2)}\n`);
  } else {
    stdout(single ? renderScorecard(results[0].result, flags.quiet ? header : undefined) : renderTotals(results.map((r) => r.result)));
    if (flags.out) stdout(`Saved to ${flags.out}\n`);
  }
  return passed ? 0 : 2;
}

function describeProgress(run) {
  const passes = Object.entries(run.jobsByPass ?? {}).map(([pass, counts]) => {
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    return `${pass} ${counts.succeeded ?? 0}/${total}`;
  });
  return `${run.status} · ${passes.join(' · ')}`;
}

/** Saves a summary, and per story its scorecard, reports, map and ground truth, in story-N folders. */
function save(dir, results, { settings, passed }) {
  mkdirSync(dir, { recursive: true });
  const stories = [];
  for (const { entry, result } of results) {
    const folder = `story-${entry.number}`;
    const target = join(dir, folder);
    mkdirSync(target, { recursive: true });
    const { artifacts, ...summary } = result;
    stories.push({ story: entry.number, folder, variation: entry.label, title: entry.story.title, seed: entry.story.options.seed, passed: result.passed });
    writeFileSync(join(target, 'scorecard.json'), `${JSON.stringify({ options: entry.story.options, ...summary }, null, 2)}\n`);
    writeFileSync(join(target, 'bible.json'), `${JSON.stringify(entry.story.bible, null, 2)}\n`);
    if (artifacts.map) writeFileSync(join(target, 'map.json'), `${JSON.stringify(artifacts.map, null, 2)}\n`);
    for (const [format, content] of Object.entries(artifacts.reports)) {
      writeFileSync(join(target, `report.${format}`), typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
    }
  }
  writeFileSync(join(dir, 'summary.json'), `${JSON.stringify({ settings, passed, stories }, null, 2)}\n`);
}

async function stop(server) {
  if (!server?.listening) return;
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

function parseValue(value) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^\d+-\d+$/.test(value)) return value.split('-').map(Number);
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return value;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // Output piped into a command that stops reading early (e.g. "| head") is a normal end, not a crash.
  process.stdout.on('error', (error) => { if (error.code === 'EPIPE') process.exit(process.exitCode ?? 0); else throw error; });
  process.exitCode = await main(process.argv.slice(2));
}
