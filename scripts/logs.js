#!/usr/bin/env node
/**
 * Inspect and exercise the log files (src/log, configured in config/app.config.json).
 *
 *   npm run logs                                 list channels, their settings and their files
 *   npm run logs -- show <channel> [--level warn,danger] [--grep text] [--tail 50] [--follow]
 *   npm run logs -- demo [--channel demo] [--entries 2000] [--size-kb 16] [--files 3]
 *   npm run logs -- clear [channel ...]
 *   npm run logs -- check
 *
 * Every command accepts --config FILE (an app config override, like APP_CONFIG) and --dir DIR (log directory).
 * Exit code: 0 ok, 1 bad arguments or configuration.
 */
import { existsSync, readdirSync, readFileSync, rmdirSync, statSync, unlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PROJECT_ROOT, loadAppConfig } from '../src/config/appConfig.js';
import { LEVELS, LEVEL_LABELS, createLogSystem, logDirectory, resolveChannels } from '../src/log/index.js';

const COMMANDS = ['list', 'show', 'demo', 'clear', 'check'];
const FLAGS = { config: 'string', dir: 'string', level: 'string', grep: 'string', tail: 'int', follow: 'flag', channel: 'string', entries: 'int', 'size-kb': 'int', files: 'int' };

/**
 * @param {string[]} argv
 * @returns {{command: string, names: string[], flags: object}}
 * @throws {Error} on bad arguments
 */
export function parseArgs(argv) {
  const [first, ...rest] = argv;
  const command = first && !first.startsWith('--') ? first : 'list';
  const args = first && !first.startsWith('--') ? rest : argv;
  if (!COMMANDS.includes(command)) throw new Error(`Unknown command "${command}". Commands: ${COMMANDS.join(', ')}`);
  const flags = {};
  const names = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) { names.push(arg); continue; }
    const key = arg.slice(2);
    if (!FLAGS[key]) throw new Error(`Unknown option --${key}. Options: ${Object.keys(FLAGS).join(', ')}`);
    if (FLAGS[key] === 'flag') { flags[key] = true; continue; }
    const value = args[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${key} needs a value`);
    i += 1;
    if (FLAGS[key] === 'int') {
      if (!/^\d+$/.test(value) || Number(value) < 1) throw new Error(`--${key} must be a whole number >= 1`);
      flags[key] = Number(value);
    } else flags[key] = value;
  }
  if (flags.level) {
    const levels = flags.level.split(',');
    const unknown = levels.filter((l) => !LEVELS.includes(l));
    if (unknown.length) throw new Error(`Unknown level(s) ${unknown.join(', ')}. Levels: ${LEVELS.join(', ')}`);
    flags.level = levels;
  }
  return { command, names, flags };
}

/**
 * @param {string[]} argv
 * @param {{stdout?: (t: string) => void, stderr?: (t: string) => void, signal?: AbortSignal, pollMs?: number}} [io]
 *   `signal` stops `show --follow` (Ctrl+C otherwise)
 * @returns {Promise<number>} exit code
 */
export async function main(argv, { stdout = (t) => process.stdout.write(t), stderr = (t) => process.stderr.write(t), signal, pollMs = 300 } = {}) {
  let parsed;
  let config;
  try {
    parsed = parseArgs(argv);
    config = loadAppConfig(parsed.flags.config).components.log;
    if (parsed.flags.dir) config = { ...config, directory: parsed.flags.dir };
  } catch (error) {
    stderr(`${error.message}\n`);
    return 1;
  }
  const { command, names, flags } = parsed;
  const print = (line = '') => stdout(`${line}\n`);
  const channels = resolveChannels(config, PROJECT_ROOT);
  // Channel directories on disk that the config does not (or no longer) name, e.g. the demo's.
  const base = logDirectory(config, PROJECT_ROOT);
  const found = existsSync(base)
    ? readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory() && !channels.has(e.name)).map((e) => e.name).sort()
    : [];
  for (const name of found) channels.set(name, { name, directory: join(base, name), configured: false });
  const requireChannel = (name) => {
    if (!name) throw new Error(`Name a channel: ${[...channels.keys()].join(', ')}`);
    if (!channels.has(name)) throw new Error(`Unknown channel "${name}". Channels: ${[...channels.keys()].join(', ')}`);
    return channels.get(name);
  };

  try {
    if (command === 'check') {
      print(`App config is valid. Logging is ${config.enabled ? 'on' : 'OFF'}; directory ${display(logDirectory(config, PROJECT_ROOT))}`);
      for (const c of channels.values()) if (c.configured !== false) print(`  ${c.name.padEnd(12)} ${describe(c)}`);
      return 0;
    }

    if (command === 'list') {
      print(`Log directory: ${display(logDirectory(config, PROJECT_ROOT))} (logging ${config.enabled ? 'on' : 'OFF'})`);
      for (const c of channels.values()) {
        const files = filesOf(c);
        print('');
        print(`${c.name}  ${describe(c)}`);
        if (!files.length) print('  (no files yet)');
        for (const f of files) print(`  ${f.name.padEnd(24)} ${size(f.size).padStart(9)}  ${f.lines} ${f.lines === 1 ? 'entry' : 'entries'}  ${f.first ? `${f.first} → ${f.last}` : ''}`.trimEnd());
      }
      return 0;
    }

    if (command === 'show') {
      const c = requireChannel(names[0]);
      const keep = (line) => (!flags.level || flags.level.includes(levelOf(line))) && (!flags.grep || line.includes(flags.grep));
      const lines = filesOf(c).flatMap((f) => readLines(f.path)).filter(keep);
      for (const line of flags.tail ? lines.slice(-flags.tail) : lines) print(line);
      if (flags.follow) await follow(c, keep, print, signal ?? processSignal(), pollMs);
      return 0;
    }

    if (command === 'demo') {
      const name = flags.channel ?? 'demo';
      const entries = flags.entries ?? 2000;
      const sizeKb = flags['size-kb'] ?? 16;
      const maxFiles = flags.files ?? 3;
      const demoConfig = {
        ...config,
        enabled: true,
        channels: { ...config.channels, [name]: { enabled: true, levels: [...LEVELS], console: [], maxFileSizeMB: sizeKb / 1024, maxFiles } },
      };
      const log = createLogSystem(demoConfig, { root: PROJECT_ROOT, stderr });
      const logger = log.channel(name);
      const events = ['demo.step_started', 'demo.step_done', 'demo.cache_hit', 'demo.retrying', 'demo.failed'];
      for (let i = 1; i <= entries; i += 1) {
        const level = LEVELS[i % LEVELS.length];
        logger[level](events[i % events.length], { entry: i, of: entries, note: `demo entry ${i}` });
      }
      const files = filesOf(log.channels().find((x) => x.name === name));
      print(`Wrote ${entries} entries (every level) to the "${name}" channel: files of at most ${sizeKb} KB, at most ${maxFiles} files.`);
      print(`Directory: ${display(files[0] ? join(files[0].path, '..') : '')}`);
      for (const f of files) print(`  ${f.name.padEnd(20)} ${size(f.size).padStart(9)}  entries ${f.firstEntry} to ${f.lastEntry}`);
      const dropped = files.length ? files[0].firstEntry - 1 : 0;
      print('');
      print(`${files[0]?.name ?? '-1'} holds the oldest entries and ${files.at(-1)?.name ?? '-N'} the newest.`);
      print(dropped > 0
        ? `Entries 1 to ${dropped} were in files that rotated out: once all ${maxFiles} files were full, the oldest was deleted and the rest renumbered.`
        : `Nothing rotated out yet: raise --entries or lower --size-kb to see the oldest file deleted.`);
      return 0;
    }

    if (command === 'clear') {
      const targets = names.length ? names.map(requireChannel) : [...channels.values()];
      let removed = 0;
      for (const c of targets) {
        for (const f of filesOf(c)) { unlinkSync(f.path); removed += 1; }
        if (existsSync(c.directory) && !readdirSync(c.directory).length) rmdirSync(c.directory);
      }
      print(`Deleted ${removed} log file(s) from ${targets.map((c) => c.name).join(', ')}.`);
      return 0;
    }
  } catch (error) {
    stderr(`${error.message}\n`);
    return 1;
  }
  return 0;
}

/**
 * Prints lines written after the current end, until aborted. It remembers the
 * last line it saw and prints whatever comes after it across the channel's
 * files, so rotations (renumbered files) need no special handling.
 */
async function follow(channel, keep, print, signal, pollMs) {
  let last = filesOf(channel).flatMap((f) => readLines(f.path)).at(-1) ?? null;
  while (!signal.aborted) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    const lines = filesOf(channel).flatMap((f) => readLines(f.path));
    if (!lines.length) continue;
    const at = last === null ? -1 : lines.lastIndexOf(last);
    for (const line of lines.slice(at + 1)) if (keep(line)) print(line);
    last = lines.at(-1);
  }
}

function processSignal() {
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  return controller.signal;
}

function filesOf(channel) {
  if (!existsSync(channel.directory)) return [];
  const pattern = new RegExp(`^${channel.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)\\.log$`);
  return readdirSync(channel.directory)
    .map((name) => ({ name, index: Number(name.match(pattern)?.[1]) }))
    .filter((f) => f.index)
    .sort((a, b) => a.index - b.index)
    .map((f) => {
      const path = join(channel.directory, f.name);
      const lines = readLines(path);
      const entryOf = (line) => Number(line?.match(/entry(?:=|":)(\d+)/)?.[1]) || null;
      return {
        ...f, path, size: statSync(path).size, lines: lines.length,
        first: lines[0]?.slice(0, 24), last: lines.at(-1)?.slice(0, 24),
        firstEntry: entryOf(lines[0]), lastEntry: entryOf(lines.at(-1)),
      };
    });
}

function readLines(path) {
  return readFileSync(path, 'utf8').split('\n').filter(Boolean);
}

/** Level of a text or JSON line. */
function levelOf(line) {
  if (line.startsWith('{')) {
    try { return JSON.parse(line).level; } catch { return null; }
  }
  const label = line.split(/\s+/)[1];
  return Object.keys(LEVEL_LABELS).find((level) => LEVEL_LABELS[level] === label) ?? null;
}

function describe(c) {
  if (c.configured === false) return '(not configured: files found on disk)';
  const limit = c.maxFileSizeMB >= 1 ? `${c.maxFileSizeMB} MB` : `${Math.round(c.maxFileSizeMB * 1024)} KB`;
  return `${c.enabled ? 'on ' : 'OFF'} · files: ${c.levels.join(' ') || '(none)'} · console: ${c.console.join(' ') || '(none)'} · ${c.format} · ${limit} × ${c.maxFiles} files`;
}

function size(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(2)} MB` : `${(bytes / 1024).toFixed(1)} KB`;
}

function display(path) {
  const rel = relative(process.cwd(), path);
  return rel && !rel.startsWith('..') ? rel : path;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // Output piped into a command that stops reading early (e.g. "| head") is a normal end, not a crash.
  process.stdout.on('error', (error) => { if (error.code === 'EPIPE') process.exit(process.exitCode ?? 0); else throw error; });
  process.exitCode = await main(process.argv.slice(2));
}
