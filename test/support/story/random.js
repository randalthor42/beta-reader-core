/**
 * Seeded, deterministic randomness for the story generator. The same seed
 * always produces the same sequence, so generated manuscripts are stable
 * across runs and machines.
 *
 * `fork(label)` derives an independent stream: each part of the generator
 * uses its own stream, so changing how many numbers one part consumes does
 * not reshuffle every other part of the story.
 */

/**
 * @typedef {object} Random
 * @property {() => number} next float in [0, 1)
 * @property {(min: number, max: number) => number} int integer in [min, max]
 * @property {(p: number) => boolean} chance true with probability p
 * @property {<T>(items: T[]) => T} pick one item
 * @property {<T>(items: T[], weight: (item: T) => number) => T} weighted one item, by weight
 * @property {<T>(items: T[]) => T[]} shuffle a shuffled copy
 * @property {<T>(items: T[], count: number) => T[]} sample `count` distinct items
 * @property {(label: string) => Random} fork independent child stream
 */

/**
 * @param {number|string} seed
 * @returns {Random}
 */
export function createRandom(seed) {
  const seedText = String(seed);
  let state = hash(seedText);

  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const random = {
    next,
    int(min, max) {
      if (max < min) throw new RangeError(`int(${min}, ${max}): max is below min`);
      return min + Math.floor(next() * (max - min + 1));
    },
    chance(p) {
      return next() < p;
    },
    pick(items) {
      if (!items.length) throw new RangeError('pick() from an empty list');
      return items[Math.floor(next() * items.length)];
    },
    weighted(items, weight) {
      const weights = items.map((item) => Math.max(0, weight(item)));
      const total = weights.reduce((sum, w) => sum + w, 0);
      if (!items.length || total <= 0) throw new RangeError('weighted() needs at least one positive weight');
      let roll = next() * total;
      for (let i = 0; i < items.length; i += 1) {
        roll -= weights[i];
        if (roll < 0) return items[i];
      }
      return items[items.length - 1];
    },
    shuffle(items) {
      const copy = [...items];
      for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = Math.floor(next() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    },
    sample(items, count) {
      if (count > items.length) throw new RangeError(`sample(${count}) from ${items.length} items`);
      return random.shuffle(items).slice(0, count);
    },
    fork(label) {
      return createRandom(`${seedText}/${label}`);
    },
  };
  return random;
}

/** FNV-1a, 32-bit. */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
