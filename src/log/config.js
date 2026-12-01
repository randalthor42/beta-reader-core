import { isAbsolute, resolve } from 'node:path';
import { LEVELS } from './levels.js';

/** Formats a channel can write. */
export const FORMATS = Object.freeze(['text', 'json']);
/** Bytes in one MB for maxFileSizeMB (1 MB = 1024 × 1024 bytes). */
export const BYTES_PER_MB = 1024 * 1024;
/** Bounds that keep a typo from filling a disk. */
export const LIMITS = Object.freeze({ maxFileSizeMB: 1024, maxFiles: 1000 });
const SETTINGS = ['enabled', 'levels', 'console', 'format', 'maxFileSizeMB', 'maxFiles'];
const CHANNEL_NAME = /^[a-z][a-z0-9-]*$/;

/**
 * Checks the `log` component configuration (components.log in config/app.config.json).
 *
 * @param {object} config
 * @param {string} [path] prefix for problem paths
 * @returns {string[]} every problem with its path, empty when valid
 */
export function validateLogConfig(config, path = 'components.log') {
  const problems = [];
  const at = (where, message) => problems.push(`${path}.${where}: ${message}`);
  if (!isObject(config)) return [`${path}: must be an object`];
  for (const key of Object.keys(config)) if (!['enabled', 'directory', 'fallbackChannel', 'defaults', 'channels'].includes(key)) at(key, 'unknown key');
  if (typeof config.enabled !== 'boolean') at('enabled', 'must be true or false');
  if (typeof config.directory !== 'string' || !config.directory.trim()) at('directory', 'must be a directory path');
  if (!isObject(config.defaults)) at('defaults', 'must be an object');
  else {
    for (const key of SETTINGS) if (!(key in config.defaults)) at(`defaults.${key}`, 'missing');
    checkSettings(config.defaults, (where, message) => at(`defaults.${where}`, message));
  }
  if (!isObject(config.channels) || !Object.keys(config.channels).length) at('channels', 'must define at least one channel');
  else {
    for (const [name, settings] of Object.entries(config.channels)) {
      if (!CHANNEL_NAME.test(name)) at(`channels.${name}`, 'channel names are lower-case letters, digits and hyphens, starting with a letter');
      if (!isObject(settings)) at(`channels.${name}`, 'must be an object (empty to use the defaults)');
      else checkSettings(settings, (where, message) => at(`channels.${name}.${where}`, message));
    }
  }
  if (config.fallbackChannel !== null && !(typeof config.fallbackChannel === 'string' && config.channels?.[config.fallbackChannel])) {
    at('fallbackChannel', 'must be null or the name of a channel');
  }
  return problems;
}

/**
 * Settings of every channel: its own keys over the defaults, with the size in
 * bytes and the absolute directory (runtime/logs/<channel>).
 *
 * @param {object} config validated log config
 * @param {string} root base for a relative `directory`
 * @returns {Map<string, {name: string, enabled: boolean, levels: string[], console: string[], format: string, maxFileSizeMB: number, maxBytes: number, maxFiles: number, directory: string}>}
 */
export function resolveChannels(config, root) {
  const base = logDirectory(config, root);
  return new Map(Object.entries(config.channels).map(([name, own]) => {
    const settings = { ...config.defaults, ...own };
    return [name, {
      name,
      ...settings,
      enabled: config.enabled && settings.enabled,
      maxBytes: Math.max(1, Math.round(settings.maxFileSizeMB * BYTES_PER_MB)),
      directory: resolve(base, name),
    }];
  }));
}

/**
 * @param {object} config validated log config
 * @param {string} root base for a relative `directory`
 * @returns {string} absolute directory holding one directory per channel
 */
export function logDirectory(config, root) {
  return isAbsolute(config.directory) ? config.directory : resolve(root, config.directory);
}

function checkSettings(settings, at) {
  for (const key of Object.keys(settings)) if (!SETTINGS.includes(key)) at(key, 'unknown setting');
  if ('enabled' in settings && typeof settings.enabled !== 'boolean') at('enabled', 'must be true or false');
  for (const key of ['levels', 'console']) {
    if (!(key in settings)) continue;
    const list = settings[key];
    if (!Array.isArray(list) || !list.every((level) => LEVELS.includes(level)) || new Set(list).size !== list.length) {
      at(key, `must be a list of distinct levels from: ${LEVELS.join(', ')}`);
    }
  }
  if ('format' in settings && !FORMATS.includes(settings.format)) at('format', `must be one of ${FORMATS.join(', ')}`);
  if ('maxFileSizeMB' in settings && !(typeof settings.maxFileSizeMB === 'number' && settings.maxFileSizeMB > 0 && settings.maxFileSizeMB <= LIMITS.maxFileSizeMB)) {
    at('maxFileSizeMB', `must be a number above 0 and at most ${LIMITS.maxFileSizeMB}`);
  }
  if ('maxFiles' in settings && !(Number.isInteger(settings.maxFiles) && settings.maxFiles >= 1 && settings.maxFiles <= LIMITS.maxFiles)) {
    at('maxFiles', `must be a whole number from 1 to ${LIMITS.maxFiles}`);
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
