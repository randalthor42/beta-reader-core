/**
 * @typedef {object} Clock
 * @property {() => number} now current time in epoch milliseconds
 */

/** Wall clock backed by Date.now(). */
export const systemClock = { now: () => Date.now() };

/**
 * Creates a clock that only moves when told to. Useful in tests.
 *
 * @param {number} [start=0] initial epoch milliseconds
 * @returns {Clock & {advance: (ms: number) => number}}
 */
export function createManualClock(start = 0) {
  let current = start;
  return {
    now: () => current,
    advance: (ms) => (current += ms),
  };
}

/**
 * Resolves after a delay. Zero or negative delays resolve on the next microtask.
 *
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

/**
 * @typedef {object} Logger
 * @property {(event: string, data?: object) => void} debug
 * @property {(event: string, data?: object) => void} info
 * @property {(event: string, data?: object) => void} warn
 * @property {(event: string, data?: object) => void} error
 * @property {(bindings: object) => Logger} child
 */

/**
 * Creates a structured JSON-lines logger.
 *
 * @param {{level?: keyof LEVELS, sink?: (entry: object) => void, bindings?: object, clock?: Clock}} [options]
 * @returns {Logger}
 */
export function createLogger({ level = 'info', sink, bindings = {}, clock = systemClock } = {}) {
  const write = sink ?? ((entry) => process.stderr.write(`${JSON.stringify(entry)}\n`));
  const threshold = LEVELS[level] ?? LEVELS.info;
  const log = (name) => (event, data = {}) => {
    if (LEVELS[name] < threshold) return;
    write({ time: new Date(clock.now()).toISOString(), level: name, event, ...bindings, ...data });
  };
  return {
    debug: log('debug'),
    info: log('info'),
    warn: log('warn'),
    error: log('error'),
    child: (extra) => createLogger({ level, sink: write, bindings: { ...bindings, ...extra }, clock }),
  };
}

/**
 * Creates a logger that keeps entries in memory.
 *
 * @returns {{logger: Logger, entries: object[]}}
 */
export function createMemoryLogger() {
  const entries = [];
  return { logger: createLogger({ level: 'debug', sink: (entry) => entries.push(entry) }), entries };
}
