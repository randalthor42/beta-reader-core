import { costForTokens } from '../shared/money.js';

/**
 * @typedef {object} PlannedCall
 * @property {string} splitId
 * @property {string} chapterId
 * @property {string} pass e.g. "review"
 * @property {number} inputTokens
 * @property {number} outputTokens
 */

/**
 * Cost of one call at a model's prices.
 *
 * @param {import('../ai/modelCatalog.js').Model} model
 * @param {{inputTokens: number, outputTokens: number}} usage
 * @returns {number} integer micro-dollars
 */
export function callCost(model, { inputTokens, outputTokens }) {
  return costForTokens(inputTokens, model.inputMicrosPerMTok) + costForTokens(outputTokens, model.outputMicrosPerMTok);
}

/**
 * Prices planned calls and rolls them up per split, per chapter, per pass and in total.
 *
 * @param {import('../ai/modelCatalog.js').Model} model
 * @param {PlannedCall[]} calls
 * @param {object[]} chapters chapter records (id, index, title)
 * @returns {{totalMicros: number, inputTokens: number, outputTokens: number, calls: number, byChapter: {chapterId: string, index: number, title: string, micros: number, calls: number}[], bySplit: Record<string, number>, byPass: Record<string, {calls: number, micros: number, inputTokens: number, outputTokens: number}>}}
 */
export function estimateCalls(model, calls, chapters) {
  const bySplit = {};
  const byPass = {};
  const byChapterId = new Map(chapters.map((c) => [c.id, { chapterId: c.id, index: c.index, title: c.title, micros: 0, calls: 0 }]));
  let totalMicros = 0;
  let inputTokens = 0;
  let outputTokens = 0;

  for (const call of calls) {
    const micros = callCost(model, call);
    totalMicros += micros;
    inputTokens += call.inputTokens;
    outputTokens += call.outputTokens;
    bySplit[call.splitId] = (bySplit[call.splitId] ?? 0) + micros;
    const pass = (byPass[call.pass] ??= { calls: 0, micros: 0, inputTokens: 0, outputTokens: 0 });
    pass.calls += 1;
    pass.micros += micros;
    pass.inputTokens += call.inputTokens;
    pass.outputTokens += call.outputTokens;
    const chapter = byChapterId.get(call.chapterId);
    if (chapter) {
      chapter.micros += micros;
      chapter.calls += 1;
    }
  }
  const byChapter = [...byChapterId.values()].sort((a, b) => a.index - b.index);
  return { totalMicros, inputTokens, outputTokens, calls: calls.length, byChapter, bySplit, byPass };
}
