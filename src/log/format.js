import { LEVEL_LABELS } from './levels.js';

/** Entry keys set by the logger; data cannot override them. */
export const RESERVED_KEYS = Object.freeze(['time', 'level', 'channel', 'event']);

/**
 * Builds a log entry: time, level, channel and event first, then the data.
 * Error objects become {name, message, code, stack}; values that JSON cannot
 * represent (functions, symbols) are dropped.
 *
 * @param {{time: number, level: string, channel: string, event: string, data?: object}} input
 * @returns {object}
 */
export function buildEntry({ time, level, channel, event, data = {} }) {
  const entry = { time: new Date(time).toISOString(), level, channel, event: String(event) };
  for (const [key, value] of Object.entries(data)) {
    if (RESERVED_KEYS.includes(key) || value === undefined || typeof value === 'function' || typeof value === 'symbol') continue;
    entry[key] = value instanceof Error ? errorValue(value) : value;
  }
  return entry;
}

/**
 * One entry per line, whatever the data holds: newlines and quotes inside
 * values are escaped, so log text cannot forge extra lines.
 *
 *   text  2026-11-30T21:03:23.993Z SUCCESS [app] run.completed runId=run_0001 actualMicros=1695 title="The Lantern Keeper"
 *   json  {"time":"2026-11-30T21:03:23.993Z","level":"success","channel":"app","event":"run.completed",...}
 *
 * @param {object} entry from buildEntry
 * @param {'text'|'json'} format
 * @returns {string} a single line, without the newline
 */
export function formatEntry(entry, format) {
  if (format === 'json') return JSON.stringify(entry);
  const { time, level, channel, event, ...data } = entry;
  const fields = Object.entries(data).map(([key, value]) => `${safeKey(key)}=${textValue(value)}`);
  return [time, LEVEL_LABELS[level].padEnd(7), `[${channel}]`, singleLine(event), ...fields].join(' ');
}

function textValue(value) {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return /^[\w.:@/+-]+$/.test(value) ? value : JSON.stringify(value);
  return JSON.stringify(value) ?? 'null';
}

function safeKey(key) {
  return String(key).replace(/[^\w.-]/g, '_');
}

function singleLine(text) {
  return text.replace(/[\r\n\t]+/g, ' ');
}

function errorValue(error) {
  return { name: error.name, message: error.message, ...(error.code && { code: error.code }), ...(error.stack && { stack: error.stack }) };
}
