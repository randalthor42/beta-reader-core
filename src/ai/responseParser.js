import { ProviderError } from '../shared/errors.js';
import { normalizeMemory } from './memory.js';

const SEVERITIES = ['low', 'medium', 'high'];
const SCORE_KEYS = ['pacing', 'prose', 'dialogue', 'clarity'];

/**
 * @typedef {object} ReviewIssue
 * @property {string} type
 * @property {'low'|'medium'|'high'} severity
 * @property {string} excerpt
 * @property {string} suggestion
 * @property {string[]} [refs] IDs of story-map entities the issue is about (two-pass reviews)
 */

/**
 * @typedef {object} SplitReview
 * @property {string} summary
 * @property {string[]} strengths
 * @property {ReviewIssue[]} issues
 * @property {{pacing: number, prose: number, dialogue: number, clarity: number}} scores
 */

/**
 * Parses and validates a review response. Tolerates ```json fences.
 *
 * @param {string} text raw provider output
 * @returns {{review: SplitReview, memory: import('./memory.js').StoryMemory}}
 * @throws {ProviderError} kind "malformed_response" (retryable) when the output is unusable
 */
export function parseReviewResponse(text) {
  const cleaned = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let data;
  try {
    data = JSON.parse(cleaned);
  } catch {
    throw malformed('Response is not valid JSON');
  }
  const review = data?.review;
  if (!review || typeof review.summary !== 'string') throw malformed('Response is missing review.summary');
  if (!Array.isArray(review.issues)) throw malformed('Response is missing review.issues');

  const scores = {};
  for (const key of SCORE_KEYS) {
    const value = Number(review.scores?.[key]);
    if (!Number.isFinite(value)) throw malformed(`Response is missing score "${key}"`);
    scores[key] = Math.min(10, Math.max(1, Math.round(value)));
  }

  return {
    review: {
      summary: review.summary.trim(),
      strengths: Array.isArray(review.strengths) ? review.strengths.filter((s) => typeof s === 'string') : [],
      issues: review.issues
        .filter((issue) => issue && typeof issue.type === 'string')
        .map((issue) => {
          const refs = Array.isArray(issue.refs) ? issue.refs.filter((r) => typeof r === 'string' && /^[a-z]:[a-z0-9-]+$/.test(r)).slice(0, 6) : [];
          return {
            type: issue.type,
            severity: SEVERITIES.includes(issue.severity) ? issue.severity : 'low',
            excerpt: String(issue.excerpt ?? ''),
            suggestion: String(issue.suggestion ?? ''),
            ...(refs.length && { refs }),
          };
        }),
      scores,
    },
    memory: normalizeMemory(data.memory),
  };
}

function malformed(message) {
  return new ProviderError('malformed_response', message, { retryable: true });
}
