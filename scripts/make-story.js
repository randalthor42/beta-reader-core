#!/usr/bin/env node
/**
 * Writes a synthetic manuscript, its ground truth and a ready-to-send upload
 * body, for trying the API by hand. With --http it also uploads the
 * manuscript to a running server (the same request as the printed curl line).
 *
 * Usage: node scripts/make-story.js [--<option> <value>]... [--format FORMAT] [--out DIR] [--config FILE] [--http [URL]]
 *   npm run story -- --seed 7 --chapters 30 --wordsPerChapter 2000-3000 --kit orbital-station --tableOfContents
 *   npm run story -- --chapters 5 --http                 # upload to cli.apiUrl (http://localhost:3000)
 *   npm run story:http -- --chapters 5                   # the same
 *
 * Any generator option can be passed (see test/support/story/README.md). Ranges use "min-max"; a flag without a
 * value means true. Defaults, including --format, --out and the --http URL, come from
 * config/story-generator.config.json; --config merges another JSON file over it.
 * Note: npm needs "--" before these flags, or it keeps them for itself.
 *
 * Writes DIR/<name>.<format>, DIR/<name>.bible.json and DIR/<name>.upload.json.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { OPTION_NAMES, loadStoryConfig } from '../test/support/story/config.js';
import { STORY_FORMATS, renderStory, uploadBody } from '../test/support/story/formats.js';
import { generateStory } from '../test/support/story/generator.js';

/**
 * @param {string[]} argv arguments after the script name
 * @returns {{options: object, format: string, out: string, config: string|undefined, http: string|null}}
 * @throws {Error} for unknown flags or values
 */
export function parseArgs(argv) {
  // "-http" is accepted as "--http": single-dash long flags are normalised.
  const args = argv.map((arg) => (/^-[a-zA-Z]{2,}$/.test(arg) ? `-${arg}` : arg));
  const configAt = args.indexOf('--config');
  const configPath = configAt === -1 ? undefined : args[configAt + 1];
  if (configAt !== -1 && (!configPath || configPath.startsWith('--'))) throw new Error('--config needs a file path');
  const config = loadStoryConfig(configPath);
  const options = {};
  let { format, outputDirectory: out } = config.cli;
  let http = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument "${arg}"`);
    const key = arg.slice(2);
    const next = args[i + 1];
    const value = next === undefined || next.startsWith('--') ? true : (i += 1, next);
    if (key === 'config') continue;
    if (key === 'format') format = String(value);
    else if (key === 'out') out = String(value);
    else if (key === 'http') http = value === true ? config.cli.apiUrl : String(value);
    else if (OPTION_NAMES.includes(key)) options[key] = parseValue(value);
    else throw new Error(`Unknown option --${key}. Options: format, out, config, http, ${OPTION_NAMES.join(', ')}`);
  }
  if (!STORY_FORMATS[format]) throw new Error(`Unknown format "${format}". Use one of: ${Object.keys(STORY_FORMATS).join(', ')}`);
  if (http !== null && !/^https?:\/\/[^\s/]+/.test(http)) throw new Error(`--http needs an http(s) URL, got "${http}"`);
  return { options, format, out, config: configPath, http: http?.replace(/\/+$/, '') ?? null };
}

/**
 * Generates, writes and optionally uploads a story.
 *
 * @param {string[]} argv
 * @param {{stdout?: (text: string) => void, stderr?: (text: string) => void, fetch?: typeof fetch}} [io]
 * @returns {Promise<number>} exit code: 0 ok, 1 bad arguments or failed upload
 */
export async function main(argv, { stdout = (t) => process.stdout.write(t), stderr = (t) => process.stderr.write(t), fetch: send = fetch } = {}) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    stderr(`${error.message}\n`);
    return 1;
  }
  const { options, format, out, config, http } = args;
  let story;
  try {
    story = generateStory(options, { config });
  } catch (error) {
    stderr(`${error.message}\n`);
    return 1;
  }
  const { fileName, content } = renderStory(story, format);
  const base = fileName.replace(/\.[^.]+$/, '');
  const body = uploadBody(story, format);
  const paths = { manuscript: join(out, fileName), bible: join(out, `${base}.bible.json`), upload: join(out, `${base}.upload.json`) };
  mkdirSync(out, { recursive: true });
  writeFileSync(paths.manuscript, content);
  writeFileSync(paths.bible, `${JSON.stringify(story.bible, null, 2)}\n`);
  writeFileSync(paths.upload, JSON.stringify(body));

  const words = story.chapters.reduce((sum, c) => sum + c.words, 0);
  const curl = (url) => `curl -X POST ${url}/manuscripts -H 'content-type: application/json' -d @${paths.upload}`;
  stdout([
    `"${story.title}": ${story.chapters.length} chapters, ${words} words (kit ${story.bible.kit}, seed ${story.options.seed})`,
    `  ${paths.manuscript}`,
    `  ${paths.bible}   ground truth`,
    `  ${paths.upload}  ${curl(http ?? loadStoryConfig(config).cli.apiUrl)}`,
    '',
  ].join('\n'));
  if (!http) return 0;

  // The same request as the curl line above.
  let response;
  try {
    response = await send(`${http}/manuscripts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch (error) {
    stderr(`Upload failed: could not reach ${http} (${error.cause?.code ?? error.cause?.message ?? error.message}). Is the server running? Start it with "npm start".\n`);
    return 1;
  }
  const reply = await response.json().catch(() => null);
  if (!response.ok) {
    const reason = reply?.error ? `${reply.error.code}: ${reply.error.message}` : response.statusText;
    stderr(`Upload failed: ${response.status} ${reason}\n`);
    return 1;
  }
  const { manuscript, chapters } = reply;
  stdout([
    `Uploaded to ${http}: ${manuscript.id}, ${chapters.length} chapters detected by ${manuscript.detectedBy}`,
    `  next: curl -X POST ${http}/runs -H 'content-type: application/json' -d '{"manuscriptId":"${manuscript.id}","modelKey":"mock-lite"}'`,
    '',
  ].join('\n'));
  return 0;
}

function parseValue(value) {
  if (value === true || value === 'true') return true;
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
