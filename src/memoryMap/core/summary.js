import { idWords } from './schema.js';

/**
 * The small memory shape reports, the CLI and `run.finalMemory` already use:
 * {characters: {name: count}, places: {name: count}, recentEvents: [text]}.
 * Counts are the number of chapters an entity appears in.
 *
 * @param {object} schema compiled schema
 * @param {{characters: string, places: string, recentEvents: number}} settings config.summary
 * @param {object} map
 * @returns {{characters: Record<string, number>, places: Record<string, number>, recentEvents: string[]}}
 */
export function summarize(schema, settings, map) {
  const counts = (kindName) => Object.fromEntries(Object.entries(map[kindName] ?? {})
    .map(([id, entity]) => [entity.name ?? titleCase(idWords(id)), entity.ch?.[2] ?? 1])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
  const events = Object.entries(map.chs ?? {})
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([, record]) => record.sum)
    .filter(Boolean);
  return {
    characters: counts(settings.characters),
    places: counts(settings.places),
    recentEvents: settings.recentEvents ? events.slice(-settings.recentEvents) : [],
  };
}

function titleCase(text) {
  return text.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}
