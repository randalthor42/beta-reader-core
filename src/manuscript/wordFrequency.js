/**
 * Word frequency analysis for spotting a writer's pet words: content words
 * used far more often than they would be in typical fiction.
 */

/** Function words that are frequent in any English text and never worth flagging. */
export const COMMON_WORDS = new Set((
  'a about above after again against all am an and any are as at be because been before being below between both ' +
  'but by can could did do does doing down during each few for from further had has have having he her here hers ' +
  'herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on ' +
  'once only or other our ours ourselves out over own same she should so some such than that the their theirs them ' +
  'themselves then there these they this those through to too under until up very was we were what when where which ' +
  'while who whom why will with would you your yours yourself yourselves said says say asked one two back like ' +
  'into still even never ever too also much many us let get got go went come came made make know knew see saw ' +
  'thought think look looked looking upon again yes oh mr mrs ms dont didnt wasnt couldnt wouldnt im ive id youre'
).split(' '));

/**
 * Words that are not pet words in fiction even when frequent, but are
 * still interesting: the classic "crutch" words editors cut.
 */
export const CRUTCH_WORDS = new Set(['just', 'really', 'very', 'suddenly', 'quite', 'rather', 'somehow', 'actually',
  'literally', 'simply', 'basically', 'started', 'began', 'seemed', 'felt', 'almost', 'nearly', 'slightly', 'perhaps']);

/**
 * @typedef {object} WordCount
 * @property {string} word lower-case
 * @property {number} count
 * @property {number} perThousand occurrences per 1,000 words, one decimal
 */

/**
 * Counts words, ignoring case, common function words and (optionally) names.
 *
 * @param {string} text
 * @param {{exclude?: Iterable<string>, minLength?: number}} [options] extra words to ignore (e.g. character names)
 * @returns {{totalWords: number, distinctWords: number, counts: Map<string, number>}}
 */
export function countWordFrequencies(text, { exclude = [], minLength = 3 } = {}) {
  const skip = new Set([...exclude].map((w) => w.toLowerCase()));
  const words = (text.match(/[A-Za-z][A-Za-z'’]*/g) ?? []).map(normalizeWord);
  const counts = new Map();
  for (const word of words) {
    if (word.length < minLength || COMMON_WORDS.has(word) || skip.has(word)) continue;
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return { totalWords: words.length, distinctWords: new Set(words).size, counts };
}

/**
 * Returns the most used content words.
 *
 * @param {string} text
 * @param {{limit?: number, exclude?: Iterable<string>, minCount?: number}} [options]
 * @returns {WordCount[]}
 */
export function topWords(text, { limit = 20, exclude = [], minCount = 2 } = {}) {
  const { totalWords, counts } = countWordFrequencies(text, { exclude });
  return [...counts.entries()]
    .filter(([, count]) => count >= minCount)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([word, count]) => ({ word, count, perThousand: perThousand(count, totalWords) }));
}

/**
 * Pet words: content words used at least `minPerThousand` times per 1,000
 * words and at least `minCount` times, plus any crutch words above half that
 * rate. Character names should be passed in `exclude`.
 *
 * @param {string} text
 * @param {{exclude?: Iterable<string>, minPerThousand?: number, minCount?: number, limit?: number}} [options]
 * @returns {(WordCount & {crutch: boolean})[]}
 */
export function overusedWords(text, { exclude = [], minPerThousand = 3, minCount = 5, limit = 10 } = {}) {
  const { totalWords, counts } = countWordFrequencies(text, { exclude });
  const crutchCounts = countCrutchWords(text);
  const all = new Map([...counts, ...crutchCounts]);
  return [...all.entries()]
    .map(([word, count]) => ({ word, count, perThousand: perThousand(count, totalWords), crutch: CRUTCH_WORDS.has(word) }))
    .filter((w) => w.count >= minCount && w.perThousand >= (w.crutch ? minPerThousand / 2 : minPerThousand))
    .sort((a, b) => b.perThousand - a.perThousand || a.word.localeCompare(b.word))
    .slice(0, limit);
}

/**
 * Lexical density: distinct words / total words, as a percentage.
 *
 * @param {string} text
 * @returns {number}
 */
export function vocabularyRichness(text) {
  const { totalWords, distinctWords } = countWordFrequencies(text, { minLength: 1 });
  return totalWords ? Math.round((distinctWords / totalWords) * 1000) / 10 : 0;
}

function countCrutchWords(text) {
  const counts = new Map();
  for (const raw of text.match(/[A-Za-z]+/g) ?? []) {
    const word = raw.toLowerCase();
    if (CRUTCH_WORDS.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return counts;
}

function normalizeWord(word) {
  return word.toLowerCase().replace(/’/g, "'").replace(/'s$/, '').replace(/'/g, '');
}

function perThousand(count, total) {
  return total ? Math.round((count / total) * 10000) / 10 : 0;
}
