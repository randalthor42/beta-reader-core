import { ValidationError } from '../../shared/errors.js';

/**
 * HTTP routes of the memory map module (memory-map-module.md §8), thin
 * adapters over MemoryMapService:
 *
 *   GET /runs/:id/memory           the final map, or the map so far while the run is going;
 *                                  ?through=<chapter> gives the map of chapters 1..n
 *   GET /runs/:id/memory/view      the view a prompt would get; ?through=&budget=
 *   GET /runs/:id/memory/deltas    every delta with its chapter, part and parse warnings
 *
 * Runs of strategies without a map answer 409.
 *
 * @param {{service: () => import('../service.js').MemoryMapService}} deps `service` is a getter: it exists once the app is built
 * @returns {{method: string, path: string, handler: Function}[]}
 */
export function memoryRoutes({ service }) {
  return [
    {
      method: 'GET',
      path: '/runs/:id/memory',
      handler: ({ params, query }) => ({ json: service().map(params.id, { through: integer(query, 'through', 1, Number.MAX_SAFE_INTEGER) }) }),
    },
    {
      method: 'GET',
      path: '/runs/:id/memory/view',
      handler: ({ params, query }) => ({
        json: service().view(params.id, { through: integer(query, 'through', 1, Number.MAX_SAFE_INTEGER), budgetTokens: integer(query, 'budget', 1, 1_000_000) }),
      }),
    },
    {
      method: 'GET',
      path: '/runs/:id/memory/deltas',
      handler: ({ params }) => ({ json: service().deltas(params.id) }),
    },
  ];
}

function integer(query, name, min, max) {
  if (!query.has(name)) return undefined;
  const value = Number(query.get(name));
  if (!Number.isInteger(value) || value < min || value > max) throw new ValidationError(`${name} must be a whole number from ${min} to ${max}`);
  return value;
}
