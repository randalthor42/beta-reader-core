import { overusedWords } from '../manuscript/wordFrequency.js';

const SEVERITY_RANK = { high: 0, medium: 1, low: 2 };
const SCORE_KEYS = ['pacing', 'prose', 'dialogue', 'clarity'];

/**
 * An extra report section contributed by an app module. Every renderer can
 * print it: a title, then blocks of a heading and plain-text items.
 *
 * @typedef {object} ReportSection
 * @property {string} id stable identifier, e.g. "story-memory"
 * @property {string} title
 * @property {{heading: string, items: string[]}[]} blocks
 */

/**
 * Turns stored split results into a renderer-agnostic report.
 *
 * @param {{run: object, manuscript: object, model: import('../ai/modelCatalog.js').Model, chapters: object[], splits: object[], results: object[], usage: object, sections?: ReportSection[]}} input
 * @returns {object} report data consumed by every renderer
 */
export function buildReport({ run, manuscript, model, chapters, splits, results, usage, sections = [] }) {
  const resultBySplit = new Map(results.map((r) => [r.splitId, r]));
  const chapterReports = chapters.map((chapter) => {
    const chapterResults = splits
      .filter((s) => s.chapterId === chapter.id)
      .sort((a, b) => a.orderIndex - b.orderIndex)
      .map((s) => resultBySplit.get(s.id))
      .filter(Boolean);
    return {
      index: chapter.index,
      title: chapter.title,
      wordCount: chapter.wordCount,
      summaries: chapterResults.map((r) => r.review.summary),
      strengths: unique(chapterResults.flatMap((r) => r.review.strengths)),
      issues: chapterResults.flatMap((r) => r.review.issues).sort(bySeverity),
      scores: averageScores(chapterResults.map((r) => r.review.scores)),
    };
  });

  const allIssues = chapterReports.flatMap((c) => c.issues.map((issue) => ({ ...issue, chapter: c.title })));
  const finalMemory = run.finalMemory ?? { characters: {}, places: {}, recentEvents: [] };
  const characters = topEntries(finalMemory.characters, 10);
  const titleWords = chapters.flatMap((c) => c.title.match(/[A-Za-z]+/g) ?? []);
  const names = [...Object.keys(finalMemory.characters), ...Object.keys(finalMemory.places).flatMap((p) => p.split(/\s+/))];

  return {
    title: manuscript.title,
    generatedAt: new Date(run.completedAt ?? Date.now()).toISOString(),
    model: { key: model.key, name: model.displayName },
    strategy: run.strategy,
    totals: {
      words: manuscript.wordCount,
      chapters: chapters.length,
      splits: splits.length,
      calls: usage.calls,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      estimatedMicros: run.estimatedMicros,
      actualMicros: run.actualMicros,
    },
    overall: {
      scores: averageScores(chapterReports.map((c) => c.scores).filter(Boolean)),
      issueCounts: countBy(allIssues, 'type'),
      topIssues: allIssues.filter((i) => i.severity !== 'low').sort(bySeverity).slice(0, 5),
      characters,
      places: topEntries(finalMemory.places, 10),
      overusedWords: overusedWords(manuscript.text ?? '', { exclude: [...names, ...titleWords], limit: 8 }),
    },
    chapters: chapterReports,
    ...(sections.length && { sections }),
  };
}

function averageScores(list) {
  if (!list.length) return null;
  return Object.fromEntries(SCORE_KEYS.map((key) => [key, Math.round((list.reduce((sum, s) => sum + s[key], 0) / list.length) * 10) / 10]));
}

function bySeverity(a, b) {
  return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.type.localeCompare(b.type);
}

function countBy(items, key) {
  return items.reduce((counts, item) => ({ ...counts, [item[key]]: (counts[item[key]] ?? 0) + 1 }), {});
}

function topEntries(counts, limit) {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, mentions]) => ({ name, mentions }));
}

function unique(list) {
  return [...new Set(list)];
}
