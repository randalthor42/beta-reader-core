import { CONTENT_END, CONTENT_START } from '../../ai/prompts/templates.js';

/** Template names, versioned: a stored delta records the prompt version it came from. */
export const EXTRACT_TEMPLATE = 'memory-extract-v1';
export const REVIEW_TEMPLATE = 'beta-reader-map-v1';

/**
 * The two prompts of the two-pass strategy. `{{guide}}` (the extraction
 * schema) and `{{legend}}` are generated from the map schema, so a new field
 * or kind reaches the model without editing these templates.
 *
 * @type {Record<string, import('../../ai/prompts/templates.js').PromptTemplate>}
 */
export const TEMPLATES = {
  [EXTRACT_TEMPLATE]: {
    task: 'extract',
    system: [
      'You are a story archivist. You do not review or judge the writing; you record what a passage establishes.',
      'Read the passage and the story map of everything before it. Reply with JSON only: a DELTA holding only what this passage',
      'introduces or changes. Leave out anything the passage does not touch.',
      '',
      'Rules:',
      '- IDs are "<prefix>:<lowercase-words-with-hyphens>", e.g. c:mira, p:saltmere-harbour. Reuse an ID from the map for the same entity.',
      '- An ID always means that entity. A name that is also a common word gets its own ID (c:hope the person, m:hope the motif).',
      '- Unnamed entities get a specific ID (c:woman-in-grey-skiff), never a bare role (c:keeper) that others share.',
      '- When the passage reveals that an entity is one already in the map under another ID, write it under its real ID with',
      '  "same": ["<old id>"].',
      '- Notes are short (at most 14 words). Record durable facts, changes of state, arc beats, thread beats and recurring',
      '  concrete images that may pay off later.',
      '- imp is importance to the whole story: 5 core (at most a few), 4 major, 3 supporting or planted, 2 minor, 1 background.',
      '- "chapter" summarises this passage (sum, pov, at, when, phase, imp, scores from 1 to 10 in the order given).',
      '',
      'Delta shape:',
      '{{guide}}',
      '',
      'How to read the story map:',
      '{{legend}}',
    ].join('\n'),
    user: [
      'Manuscript: {{title}}',
      'Chapter {{chapter}} of {{chapters}}: {{chapterTitle}} (part {{part}} of {{parts}})',
      '',
      'Story map so far (JSON):',
      '{{memory}}',
      '',
      'Passage:',
      CONTENT_START,
      '{{content}}',
      CONTENT_END,
    ].join('\n'),
  },

  [REVIEW_TEMPLATE]: {
    task: 'review',
    system: [
      'You are an experienced beta reader and developmental editor.',
      'Review the passage for pacing, prose, dialogue and clarity. Be specific and kind.',
      'Use the story map for continuity, callbacks and payoffs. Flag contradictions with it (type "continuity") and note',
      'earned callbacks to earlier chapters (type "callback"). An issue may list the map IDs it is about in "refs".',
      'Respond with JSON only, no prose around it, using exactly this shape:',
      '{"review":{"summary":string,"strengths":string[],"issues":[{"type":string,"severity":"low"|"medium"|"high","excerpt":string,"suggestion":string,"refs"?:string[]}],',
      '"scores":{"pacing":1-10,"prose":1-10,"dialogue":1-10,"clarity":1-10}}}',
      '',
      '{{legend}}',
    ].join('\n'),
    user: [
      'Manuscript: {{title}}',
      'Chapter {{chapter}} of {{chapters}}: {{chapterTitle}} (part {{part}} of {{parts}})',
      '',
      'Story map of the chapters before this passage (JSON):',
      '{{memory}}',
      '',
      'Passage:',
      CONTENT_START,
      '{{content}}',
      CONTENT_END,
    ].join('\n'),
  },
};

/**
 * A compact description of the delta shape, generated from the schema.
 *
 * @param {object} schema compiled map schema
 * @returns {string}
 */
export function extractionGuide(schema) {
  const describe = (name, field) => {
    switch (field.type) {
      case 'enum': return `${name}: ${field.values.join('|')}`;
      case 'int': return `${name}: ${field.range[0]}-${field.range[1]}`;
      case 'texts': return `${name}: [text]`;
      case 'note': return `${name}: text`;
      case 'notes': return `${name}: [text]`;
      case 'refs': return `${name}: [ID]`;
      case 'ref': return `${name}: ID`;
      case 'scores': return `${name}: [${schema.scoreKeys.join(', ')}]`;
      default: return `${name}: text`;
    }
  };
  const entityFields = (kind) => kind.fields.filter((f) => f !== 'ch').map((f) => describe(f, schema.fields[f])).join('; ');
  return [
    ...schema.kinds.map((kind) => `"${kind.name}": {"${kind.prefix}:...": {${entityFields(kind)}; same?: [ID]}}   (${kind.label})`),
    `"rels": {"ID|ID": text}   (relationship now)`,
    `"chapter": {${Object.entries(schema.chapter).map(([n, f]) => describe(n, f)).join('; ')}}`,
    `"core": {${Object.entries(schema.core).map(([n, f]) => describe(n, f)).join('; ')}}   (only when it changes)`,
    `"voice": {${Object.entries(schema.voice).map(([n, f]) => describe(n, f)).join('; ')}}   (only when it changes)`,
  ].join('\n');
}
