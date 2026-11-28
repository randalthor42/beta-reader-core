import { estimateTokens } from '../shared/text.js';

/**
 * Rolling story memory passed between sequential review calls.
 *
 * @typedef {object} StoryMemory
 * @property {Record<string, number>} characters name to mention count
 * @property {Record<string, number>} places name to mention count
 * @property {string[]} recentEvents most recent last
 */

/** Maximum events kept after a merge. */
export const MAX_EVENTS = 8;

/** @returns {StoryMemory} */
export function emptyMemory() {
  return { characters: {}, places: {}, recentEvents: [] };
}

/**
 * Coerces untrusted provider output into a valid memory object.
 *
 * @param {unknown} raw
 * @returns {StoryMemory}
 */
export function normalizeMemory(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    characters: countsOnly(value.characters),
    places: countsOnly(value.places),
    recentEvents: Array.isArray(value.recentEvents) ? value.recentEvents.filter((e) => typeof e === 'string' && e.trim()).map((e) => e.trim()) : [],
  };
}

/**
 * Combines two memories: counts are summed and events appended, keeping the newest.
 *
 * @param {StoryMemory} base
 * @param {StoryMemory} update
 * @param {{maxEvents?: number}} [options]
 * @returns {StoryMemory} a new object
 */
export function mergeMemory(base, update, { maxEvents = MAX_EVENTS } = {}) {
  return {
    characters: sumCounts(base.characters, update.characters),
    places: sumCounts(base.places, update.places),
    recentEvents: [...base.recentEvents, ...update.recentEvents].slice(-maxEvents),
  };
}

/**
 * @param {StoryMemory} memory
 * @returns {string} compact JSON
 */
export function serializeMemory(memory) {
  return JSON.stringify(memory);
}

/**
 * Shrinks a memory until its JSON fits a token budget. Drops the least
 * mentioned names first, then the oldest events.
 *
 * @param {StoryMemory} memory
 * @param {number} maxTokens
 * @returns {StoryMemory} a new object
 */
export function trimMemory(memory, maxTokens) {
  const result = structuredClone(memory);
  while (estimateTokens(serializeMemory(result)) > maxTokens) {
    const weakest = leastMentioned(result);
    if (weakest) delete result[weakest.group][weakest.name];
    else if (result.recentEvents.length) result.recentEvents.shift();
    else break;
  }
  return result;
}

function leastMentioned(memory) {
  let weakest = null;
  for (const group of ['places', 'characters']) {
    for (const [name, count] of Object.entries(memory[group])) {
      if (!weakest || count < weakest.count || (count === weakest.count && name < weakest.name)) weakest = { group, name, count };
    }
  }
  return weakest;
}

function countsOnly(value) {
  const result = {};
  if (!value || typeof value !== 'object') return result;
  for (const [name, count] of Object.entries(value)) {
    if (name.trim() && Number.isFinite(count) && count > 0) result[name.trim()] = Math.round(count);
  }
  return result;
}

function sumCounts(a, b) {
  const result = { ...a };
  for (const [name, count] of Object.entries(b)) result[name] = (result[name] ?? 0) + count;
  return result;
}
