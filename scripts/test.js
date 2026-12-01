#!/usr/bin/env node
/**
 * Runs a layer of the test suite with node:test.
 *
 *   npm test [-- FLAGS|FILES]                 every test        (test/**\/*.test.js)
 *   npm run test:services [-- FLAGS|FILES]    service level     (test/*.test.js and test/timing: services, core, CLI, tools)
 *   npm run test:api [-- FLAGS|FILES]         API level         (test/api/**\/*.test.js: HTTP endpoints, simulate:http)
 *
 * Test files run in parallel, except timing tests (test/timing), which
 * measure wall time: they run afterwards, on their own, so other test files
 * cannot compete for the CPU and skew them.
 *
 * Node test flags are placed before the files, so filters work:
 *   npm run test:api -- --test-name-pattern="contract"
 *   npm run test:services -- --test-reporter=spec
 * Naming files runs just those files, in one run:
 *   npm run test:api -- test/api/contract.test.js
 *
 * Tests inject their own loggers. As a safety net, unless APP_CONFIG is set,
 * the log component is pointed at a temporary directory for the run, so no
 * test can write into the project's runtime/logs.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Timing tests: run after the others, on their own. */
export const TIMING = Object.freeze(['test/timing/**/*.test.js']);

/** Test files of each layer: `parallel` first, then `alone` (timing tests). */
export const LAYERS = Object.freeze({
  all: { parallel: ['test/*.test.js', 'test/api/**/*.test.js'], alone: TIMING },
  services: { parallel: ['test/*.test.js'], alone: TIMING },
  api: { parallel: ['test/api/**/*.test.js'], alone: [] },
});

/**
 * @param {string} layer a key of LAYERS
 * @param {string[]} args extra arguments: node test flags and/or files
 * @returns {string[][]} the `node` arguments of each run, in order
 * @throws {Error} for an unknown layer
 */
export function testRuns(layer, args = []) {
  if (!LAYERS[layer]) throw new Error(`Unknown test layer "${layer}". Layers: ${Object.keys(LAYERS).join(', ')}`);
  const flags = args.filter((a) => a.startsWith('-'));
  const files = args.filter((a) => !a.startsWith('-'));
  if (files.length) return [['--test', ...flags, ...files]];
  const { parallel, alone } = LAYERS[layer];
  return [
    ['--test', ...flags, ...parallel],
    ...(alone.length ? [['--test', '--test-concurrency=1', ...flags, ...alone]] : []),
  ];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [layer = 'all', ...args] = process.argv.slice(2);
  let runs;
  try {
    runs = testRuns(layer, args);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
  const env = { ...process.env };
  let scratch = null;
  if (!env.APP_CONFIG) {
    scratch = mkdtempSync(join(tmpdir(), 'beta-reader-test-logs-'));
    env.APP_CONFIG = join(scratch, 'app.config.json');
    writeFileSync(env.APP_CONFIG, JSON.stringify({ components: { log: { directory: join(scratch, 'logs') } } }));
  }
  const runOne = (argv) => new Promise((resolve) => {
    spawn(process.execPath, argv, { stdio: 'inherit', env }).on('exit', (code, signal) => resolve(signal ? 1 : code));
  });
  let failed = false;
  for (const [i, argv] of runs.entries()) {
    if (i > 0) process.stdout.write('# timing tests: run on their own, after the others\n');
    if ((await runOne(argv)) !== 0) failed = true;
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  process.exitCode = failed ? 1 : 0;
}
