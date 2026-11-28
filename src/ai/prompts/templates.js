/** Marker that opens the manuscript text inside a prompt. */
export const CONTENT_START = '<<<MANUSCRIPT>>>';
/** Marker that closes the manuscript text inside a prompt. */
export const CONTENT_END = '<<<END>>>';

/**
 * @typedef {object} PromptTemplate
 * @property {string} task what the provider is asked to do, e.g. "review"
 * @property {string} system system instructions
 * @property {string} user user message with {{placeholders}}
 */

/** @type {Record<string, PromptTemplate>} */
export const TEMPLATES = {
  'beta-reader-v1': {
    task: 'review',
    system: [
      'You are an experienced beta reader and developmental editor.',
      'Review the passage for pacing, prose, dialogue and clarity. Be specific and kind.',
      'Use the story memory for continuity, and update it with what this passage adds.',
      'Respond with JSON only, no prose around it, using exactly this shape:',
      '{"review":{"summary":string,"strengths":string[],"issues":[{"type":string,"severity":"low"|"medium"|"high","excerpt":string,"suggestion":string}],',
      '"scores":{"pacing":1-10,"prose":1-10,"dialogue":1-10,"clarity":1-10}},',
      '"memory":{"characters":{name:mentions},"places":{name:mentions},"recentEvents":string[]}}',
    ].join('\n'),
    user: [
      'Manuscript: {{title}}',
      'Chapter: {{chapterTitle}} (part {{part}} of {{parts}})',
      '',
      'Story memory so far (JSON):',
      '{{memory}}',
      '',
      'Passage:',
      CONTENT_START,
      '{{content}}',
      CONTENT_END,
    ].join('\n'),
  },
};
