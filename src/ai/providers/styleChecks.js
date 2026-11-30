/**
 * Extra deterministic style checks used by the offline mock reviewer:
 * readability, repetitive sentence openings, dialogue-tag habits and clichés.
 * Each check returns issues in the shape the response parser accepts, so the
 * mock's output stays indistinguishable in form from a real model's.
 */

const WORD = /[A-Za-z][A-Za-z'’-]*/g;
const SPEECH_VERBS = ['said', 'asked'];
const FANCY_TAGS = ['whispered', 'exclaimed', 'hissed', 'retorted', 'snapped', 'growled', 'barked', 'chuckled',
  'laughed', 'sighed', 'snarled', 'muttered', 'murmured', 'breathed', 'declared', 'announced', 'gasped', 'cried',
  'shouted', 'yelled', 'screamed', 'snorted', 'scoffed', 'smirked', 'grinned', 'sneered', 'stammered', 'whimpered',
  'interjected', 'opined', 'queried', 'inquired', 'replied', 'responded', 'stated', 'remarked', 'admitted'];
const TAG_SUBJECT = '(?:he|she|they|i|we|[A-Z][a-z]+)';
const QUOTE_END = '[,!?…]["”]';

/** Stock phrases a beta reader would point out. Lower-case, matched on word boundaries. */
export const CLICHES = Object.freeze([
  'all of a sudden', 'at the end of the day', 'avoid it like the plague', 'blood ran cold', 'breath she didn’t know she was holding',
  "breath she didn't know she was holding", "breath he didn't know he was holding", 'calm before the storm', 'cold as ice',
  'dead as a doornail', 'easier said than done', 'every fiber of', 'fit as a fiddle', 'heart skipped a beat',
  'in the nick of time', 'it was a dark and stormy night', 'little did he know', 'little did she know',
  'needle in a haystack', 'only time will tell', 'quiet as a mouse', 'scared to death', 'sent shivers down',
  'shivers down her spine', 'shivers down his spine', 'silence was deafening', 'time stood still', 'tip of the iceberg',
  'without further ado', 'white as a sheet', 'eyes like saucers', 'let out a breath', 'a single tear',
  'moment of truth', 'the rest is history', 'pale as a ghost', 'like a deer in headlights', 'last but not least',
]);

/**
 * Counts syllables in an English word with the usual vowel-group heuristic.
 *
 * @param {string} word
 * @returns {number} at least 1
 */
export function countSyllables(word) {
  let w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w.length <= 3) return 1;
  w = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const groups = w.match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}

/**
 * Flesch reading ease (higher is easier; 60-70 is plain English).
 *
 * @param {string[]} sentences
 * @returns {number|null} null when there is not enough text to judge
 */
export function readingEase(sentences) {
  const words = sentences.flatMap((s) => s.match(WORD) ?? []);
  if (words.length < 30 || !sentences.length) return null;
  const syllables = words.reduce((sum, w) => sum + countSyllables(w), 0);
  const score = 206.835 - 1.015 * (words.length / sentences.length) - 84.6 * (syllables / words.length);
  return Math.round(score * 10) / 10;
}

/**
 * Flags passages that are hard to read for general fiction.
 *
 * @param {string[]} sentences
 * @returns {import('../responseParser.js').ReviewIssue[]}
 */
export function readabilityIssues(sentences) {
  const score = readingEase(sentences);
  if (score === null || score >= 45) return [];
  return [{
    type: 'readability',
    severity: score < 25 ? 'medium' : 'low',
    excerpt: `reading ease ${score}`,
    suggestion: 'This passage reads like dense non-fiction. Shorten sentences and prefer shorter words.',
  }];
}

/**
 * Finds runs of sentences that start with the same word ("He… He… He…") and
 * one opener dominating the whole passage.
 *
 * @param {string[]} sentences
 * @returns {import('../responseParser.js').ReviewIssue[]}
 */
export function sentenceOpeningIssues(sentences) {
  const openers = sentences.map((s) => (s.replace(/^["'“‘(\s]+/, '').match(WORD)?.[0] ?? '').toLowerCase());
  const issues = [];

  let longest = { word: '', length: 0 };
  let run = 1;
  for (let i = 1; i < openers.length; i += 1) {
    run = openers[i] && openers[i] === openers[i - 1] ? run + 1 : 1;
    if (run > longest.length) longest = { word: openers[i], length: run };
  }
  if (longest.length >= 3) {
    issues.push({
      type: 'repeated-openings',
      severity: longest.length >= 5 ? 'medium' : 'low',
      excerpt: `${longest.length} sentences in a row start with "${capitalize(longest.word)}"`,
      suggestion: 'Vary how consecutive sentences begin: lead with an action, a detail or a clause.',
    });
  }

  const counts = new Map();
  openers.filter(Boolean).forEach((w) => counts.set(w, (counts.get(w) ?? 0) + 1));
  const [top, count] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? [];
  if (sentences.length >= 10 && count / sentences.length > 0.3 && top !== longest.word) {
    issues.push({
      type: 'repeated-openings',
      severity: 'low',
      excerpt: `${Math.round((count / sentences.length) * 100)}% of sentences start with "${capitalize(top)}"`,
      suggestion: 'One word opens too many sentences in this passage.',
    });
  }
  return issues;
}

/**
 * Looks at speech tags after dialogue: flags heavy use of "said-bookisms"
 * (hissed, exclaimed, retorted) and adverbs attached to tags ("said softly").
 *
 * @param {string} text
 * @returns {{issues: import('../responseParser.js').ReviewIssue[], tags: Record<string, number>}}
 */
export function dialogueTagIssues(text) {
  const verbs = [...SPEECH_VERBS, ...FANCY_TAGS].join('|');
  const afterQuote = new RegExp(`${QUOTE_END}\\s+(?:${TAG_SUBJECT}\\s+(${verbs})|(${verbs})\\s+${TAG_SUBJECT})\\b(\\s+\\w+ly\\b)?`, 'g');
  const tags = {};
  let adverbs = [];
  for (const match of text.matchAll(afterQuote)) {
    const verb = (match[1] ?? match[2]).toLowerCase();
    tags[verb] = (tags[verb] ?? 0) + 1;
    if (match[3] && !/^(?:only|early|family)$/i.test(match[3].trim())) adverbs.push(`${verb}${match[3]}`);
  }
  adverbs = [...new Set(adverbs)];

  const plain = SPEECH_VERBS.reduce((sum, v) => sum + (tags[v] ?? 0), 0);
  const fancyEntries = Object.entries(tags).filter(([verb]) => !SPEECH_VERBS.includes(verb));
  const fancy = fancyEntries.reduce((sum, [, n]) => sum + n, 0);
  const issues = [];
  if (fancy >= 3 && fancy > plain) {
    issues.push({
      type: 'dialogue-tags',
      severity: fancy >= 6 ? 'medium' : 'low',
      excerpt: fancyEntries.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([v, n]) => `${v} ×${n}`).join(', '),
      suggestion: 'Let "said" do the work and show tone through the words and actions around the line.',
    });
  }
  if (adverbs.length >= 2) {
    issues.push({
      type: 'tag-adverbs',
      severity: 'low',
      excerpt: adverbs.slice(0, 3).join(', '),
      suggestion: 'Adverbs on speech tags tell the tone; make the dialogue itself carry it.',
    });
  }
  return { issues, tags };
}

/**
 * Finds stock phrases from {@link CLICHES}.
 *
 * @param {string} text
 * @returns {import('../responseParser.js').ReviewIssue[]}
 */
export function clicheIssues(text) {
  const lower = text.toLowerCase().replace(/\s+/g, ' ');
  const found = [...new Set(CLICHES.filter((phrase) => new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower)))];
  if (!found.length) return [];
  return [{
    type: 'cliche',
    severity: found.length >= 3 ? 'medium' : 'low',
    excerpt: found.slice(0, 3).map((p) => `"${p}"`).join(', '),
    suggestion: 'Replace stock phrases with an image specific to this scene and point of view.',
  }];
}

/**
 * Runs every style check.
 *
 * @param {string} text passage
 * @param {string[]} sentences passage split into sentences
 * @returns {{issues: import('../responseParser.js').ReviewIssue[], readingEase: number|null}}
 */
export function runStyleChecks(text, sentences) {
  return {
    issues: [
      ...readabilityIssues(sentences),
      ...sentenceOpeningIssues(sentences),
      ...dialogueTagIssues(text).issues,
      ...clicheIssues(text),
    ],
    readingEase: readingEase(sentences),
  };
}

function capitalize(word) {
  return word ? word[0].toUpperCase() + word.slice(1) : word;
}
