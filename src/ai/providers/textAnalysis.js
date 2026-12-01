import { runStyleChecks } from './styleChecks.js';

const STOPWORDS = new Set(('a an and are as at be been but by for from had has have he her his i in into is it its me my ' +
  'not of on or our she so than that the their them then there they this to up was we were what when which who will with ' +
  'would you your about after again before could every just like only over said some still through under where while ' +
  'somebody someone nobody everybody everyone anyone ask tell look come yes no').split(' '));
const NOT_ADVERBS = new Set(['only', 'family', 'early', 'likely', 'reply', 'fly', 'ugly', 'holy', 'belly', 'lonely',
  'lovely', 'silly', 'daily', 'friendly', 'hilly', 'jelly', 'lily', 'rally', 'ally', 'supply', 'apply', 'july', 'italy']);
const FILTER_WORDS = /\b(felt|feel|saw|see|heard|hear|noticed|notice|realized|realised|seemed|wondered)\b/gi;
const PASSIVE = /\b(was|were|is|are|been|being|be)\s+(\w+ed)\b/gi;
const PLACE_CUE = /\b(?:in|at|to|from|toward|towards|into|near)\s+(?:the\s+)?([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/g;

/**
 * Deterministic, offline review of a passage. Powers the mock provider so the
 * whole pipeline produces meaningful reports without any external API.
 *
 * @param {string} text passage
 * @returns {{review: import('../responseParser.js').SplitReview, memory: import('../memory.js').StoryMemory}}
 */
export function analyzeText(text) {
  const words = text.match(/[A-Za-z][A-Za-z'’-]*/g) ?? [];
  // A paragraph break always ends a sentence, so a heading line ("Chapter 3: The Tide") is not read into the next one.
  const sentences = text.split(/(?<=[.!?]["'”’)]?)\s+|\n\s*\n/).map((s) => s.trim()).filter((s) => /[A-Za-z]/.test(s));
  const sentenceLengths = sentences.map((s) => (s.match(/[A-Za-z][A-Za-z'’-]*/g) ?? []).length);
  const avgSentence = sentenceLengths.length ? words.length / sentenceLengths.length : 0;
  const dialogueRatio = text.length ? dialogueChars(text) / text.length : 0;

  const issues = [
    ...longSentenceIssues(sentences, sentenceLengths),
    ...repetitionIssues(words),
    ...adverbIssues(words),
    ...patternIssue(text, PASSIVE, 3, 'passive-voice', 'Prefer active verbs; show who performs the action.'),
    ...patternIssue(text, FILTER_WORDS, 5, 'filter-words', 'Cut filter verbs and show the sensation directly.'),
  ];
  const style = runStyleChecks(text, sentences);
  issues.push(...style.issues);

  const penalty = (type) => issues.filter((i) => i.type === type).length;
  const scores = {
    pacing: clamp(Math.round(10 - avgSentence / 6 - penalty('long-sentence'))),
    prose: clamp(10 - penalty('repetition') - penalty('adverb-density') - penalty('passive-voice')),
    dialogue: dialogueRatio === 0 ? 5 : dialogueRatio >= 0.15 && dialogueRatio <= 0.55 ? 8 : 6,
    clarity: clamp(Math.round(10 - avgSentence / 8 - penalty('filter-words'))),
  };

  return {
    review: {
      summary: `${words.length} words across ${sentences.length} sentences; ${Math.round(dialogueRatio * 100)}% dialogue. ` +
        (issues.length ? `Main concern: ${issues[0].type.replace('-', ' ')}.` : 'No major concerns.'),
      strengths: strengths({ avgSentence, dialogueRatio, words, issues, readingEase: style.readingEase }),
      issues,
      scores,
    },
    memory: extractMemory(text, sentences),
  };
}

function longSentenceIssues(sentences, lengths) {
  return sentences
    .map((sentence, i) => ({ sentence, length: lengths[i] }))
    .filter(({ length }) => length > 40)
    .slice(0, 3)
    .map(({ sentence, length }) => ({
      type: 'long-sentence',
      severity: length > 60 ? 'high' : 'medium',
      excerpt: `${sentence.split(/\s+/).slice(0, 12).join(' ')}…`,
      suggestion: `This sentence runs ${length} words. Break it into two or three shorter ones.`,
    }));
}

function repetitionIssues(words) {
  const threshold = Math.max(4, Math.ceil(words.length / 150));
  const counts = new Map();
  for (const word of words) {
    const lower = word.toLowerCase();
    if (lower.length >= 5 && !STOPWORDS.has(lower)) counts.set(lower, (counts.get(lower) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= threshold)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([word, count]) => ({
      type: 'repetition',
      severity: count >= threshold * 2 ? 'medium' : 'low',
      excerpt: `"${word}" ×${count}`,
      suggestion: `"${word}" appears ${count} times here. Vary the wording or cut repeats.`,
    }));
}

function adverbIssues(words) {
  const adverbs = words.filter((w) => /ly$/i.test(w) && w.length > 4 && !NOT_ADVERBS.has(w.toLowerCase()));
  if (!words.length || adverbs.length / words.length <= 0.02) return [];
  const sample = [...new Set(adverbs.map((w) => w.toLowerCase()))].slice(0, 3).join(', ');
  return [{ type: 'adverb-density', severity: 'low', excerpt: sample, suggestion: 'Replace some -ly adverbs with stronger verbs.' }];
}

function patternIssue(text, pattern, minimum, type, suggestion) {
  const matches = text.match(new RegExp(pattern.source, 'gi')) ?? [];
  if (matches.length < minimum) return [];
  return [{ type, severity: matches.length >= minimum * 2 ? 'medium' : 'low', excerpt: matches.slice(0, 3).join(', '), suggestion }];
}

function strengths({ avgSentence, dialogueRatio, words, issues, readingEase }) {
  const list = [];
  if (avgSentence > 0 && avgSentence < 18) list.push('Sentences are crisp and easy to follow.');
  if (dialogueRatio >= 0.15 && dialogueRatio <= 0.55) list.push('Dialogue carries a healthy share of the scene.');
  const unique = new Set(words.map((w) => w.toLowerCase())).size;
  if (words.length && unique / words.length > 0.55) list.push('Vocabulary is varied.');
  if (readingEase !== null && readingEase >= 60) list.push('Reads easily: plain words and a comfortable rhythm.');
  if (!issues.length) list.push('Clean prose with no mechanical issues detected.');
  return list.length ? list : ['The passage keeps a clear focus.'];
}

function extractMemory(text, sentences) {
  const places = {};
  for (const match of text.matchAll(PLACE_CUE)) places[match[1]] = (places[match[1]] ?? 0) + 1;

  const firstLine = text.trimStart().split('\n')[0];
  const isHeading = firstLine.length <= 80 && !/[.!?"”]$/.test(firstLine.trim());
  const body = isHeading ? text.trimStart().slice(firstLine.length) : text;
  const inner = {};
  const initial = {};
  for (const sentence of body.split(/(?<=[.!?]["'”’)]?)\s+/)) {
    const tokens = (sentence.match(/[A-Za-z][A-Za-z'’]*/g) ?? []).map((t) => t.replace(/['’]s$/, ''));
    tokens.forEach((name, i) => {
      if (!/^[A-Z][a-z]{2,}$/.test(name) || /ly$/.test(name) || STOPWORDS.has(name.toLowerCase()) || places[name]) return;
      const bucket = i === 0 ? initial : inner;
      bucket[name] = (bucket[name] ?? 0) + 1;
    });
  }
  const lowercase = new Set(text.match(/\b[a-z][a-z'’]*\b/g) ?? []);
  const characters = {};
  for (const name of new Set([...Object.keys(inner), ...Object.keys(initial)])) {
    if (lowercase.has(name.toLowerCase())) continue;
    const total = (inner[name] ?? 0) + (initial[name] ?? 0);
    if (total >= 2 && (inner[name] || initial[name] >= 2)) characters[name] = total;
  }

  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const lastParagraph = paragraphs[paragraphs.length - 1] ?? '';
  const event = (lastParagraph.split(/(?<=[.!?])\s+/)[0] ?? '').slice(0, 140);
  return { characters, places, recentEvents: event ? [event] : [] };
}

function dialogueChars(text) {
  let total = 0;
  for (const match of text.matchAll(/“[^”]*”|"[^"\n]*"/g)) total += match[0].length;
  return total;
}

function clamp(value) {
  return Math.min(10, Math.max(1, value));
}
