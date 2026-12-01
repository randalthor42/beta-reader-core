import { systemClock } from '../shared/runtime.js';
import { logDirectory, resolveChannels } from './config.js';
import { buildEntry, formatEntry } from './format.js';
import { ALIASES, LEVELS } from './levels.js';
import { RotatingFile } from './rotatingFile.js';

/**
 * The log component: named channels, each with its own switch, levels,
 * console echo, format and rotating files in <directory>/<channel>/.
 *
 *   const log = createLogSystem(appConfig.components.log, { root });
 *   const logger = log.channel('memory-map').child({ runId });
 *   logger.success('memory.map_saved', { span: [1, 12] });
 *
 * Loggers have one method per level (debug, info, success, warn, danger),
 * `error` as an alias of `danger`, and `child(bindings)` to add fields to
 * every entry. A logger never throws: a file that cannot be written is
 * reported once on stderr and that channel's file output stops.
 *
 * @param {object} config validated components.log section
 * @param {{root: string, clock?: {now: () => number}, stderr?: (text: string) => void, echo?: (text: string, level: string, channel: string) => void}} options
 *   `root` resolves a relative `directory`; `stderr` receives the log's own problems; `echo` receives console
 *   echoes (default: `stderr`; the CLI counts them instead unless --verbose)
 * @returns {LogSystem}
 */
export function createLogSystem(config, { root, clock = systemClock, stderr = (text) => process.stderr.write(text), echo = stderr }) {
  const settings = resolveChannels(config, root);
  const files = new Map();
  const broken = new Set();

  const fileOf = (name) => {
    if (!files.has(name)) {
      const s = settings.get(name);
      files.set(name, new RotatingFile({ directory: s.directory, name, maxBytes: s.maxBytes, maxFiles: s.maxFiles }));
    }
    return files.get(name);
  };

  /** Which configured channel a name writes to: itself, the fallback, or none. */
  const targetOf = (name) => (settings.has(name) ? name : config.fallbackChannel);

  const write = (channel, level, event, data) => {
    const target = targetOf(channel);
    const s = target && settings.get(target);
    if (!s?.enabled) return;
    const toFile = s.levels.includes(level) && !broken.has(target);
    const toConsole = s.console.includes(level);
    if (!toFile && !toConsole) return;
    const line = formatEntry(buildEntry({ time: clock.now(), level, channel, event, data }), s.format);
    if (toFile) {
      try {
        fileOf(target).write(line);
      } catch (error) {
        broken.add(target);
        stderr(`log: cannot write the "${target}" log in ${s.directory} (${error.code ?? error.message}); its file output is off until restart\n`);
      }
    }
    if (toConsole) echo(`${line}\n`, level, target);
  };

  const makeLogger = (channel, bindings) => {
    const logger = { channel };
    for (const level of LEVELS) logger[level] = (event, data = {}) => write(channel, level, event, { ...bindings, ...data });
    for (const [alias, level] of Object.entries(ALIASES)) logger[alias] = logger[level];
    logger.child = (extra) => makeLogger(channel, { ...bindings, ...extra });
    return logger;
  };

  return {
    enabled: config.enabled,
    directory: logDirectory(config, root),

    /**
     * @param {string} name channel name (unknown names write to the fallback channel, or nowhere)
     * @param {object} [bindings] fields added to every entry
     * @returns {import('../shared/runtime.js').Logger & {success: Function, danger: Function, channel: string}}
     */
    channel: (name, bindings = {}) => makeLogger(name, bindings),

    /** @returns {object[]} resolved settings of every configured channel */
    channels: () => [...settings.values()].map((s) => ({ ...s })),

    /**
     * @param {string} name
     * @returns {{index: number, path: string, size: number}[]} the channel's files, oldest first
     */
    files: (name) => (settings.has(name) ? fileOf(name).files() : []),
  };
}

/**
 * A log system that sends every channel to one existing logger (tests pass an
 * in-memory logger). Entries get a `channel` field.
 *
 * @param {import('../shared/runtime.js').Logger} logger
 * @returns {LogSystem}
 */
export function logSystemFromLogger(logger) {
  return {
    enabled: true,
    directory: null,
    channel: (name, bindings = {}) => ({ ...logger.child({ channel: name, ...bindings }), channel: name }),
    channels: () => [],
    files: () => [],
  };
}

/**
 * @typedef {object} LogSystem
 * @property {boolean} enabled
 * @property {string|null} directory where channel directories are created
 * @property {(name: string, bindings?: object) => object} channel
 * @property {() => object[]} channels
 * @property {(name: string) => {index: number, path: string, size: number}[]} files
 */
