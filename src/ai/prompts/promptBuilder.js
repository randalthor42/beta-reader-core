import { NotFoundError } from '../../shared/errors.js';
import { estimateTokens } from '../../shared/text.js';
import { CONTENT_END, CONTENT_START, TEMPLATES } from './templates.js';

/** Extra tokens reserved for variable values such as titles. */
const VARIABLE_MARGIN_TOKENS = 32;

/**
 * @typedef {object} Prompt
 * @property {string} template template name
 * @property {string} task
 * @property {string} system
 * @property {string} user
 * @property {number} inputTokens estimated tokens of system + user
 */

/**
 * Renders prompt templates by injecting title, memory and passage text.
 */
export class PromptBuilder {
  /** @param {Record<string, import('./templates.js').PromptTemplate>} [templates] */
  constructor(templates = TEMPLATES) {
    this.templates = templates;
  }

  /**
   * @param {string} name
   * @returns {import('./templates.js').PromptTemplate}
   * @throws {NotFoundError}
   */
  get(name) {
    const template = this.templates[name];
    if (!template) throw new NotFoundError('Prompt template', name);
    return template;
  }

  /**
   * @param {string} name template name
   * @param {Record<string, string|number>} vars placeholder values
   * @returns {Prompt}
   */
  build(name, vars) {
    const template = this.get(name);
    const system = render(template.system, vars);
    const user = render(template.user, vars);
    return { template: name, task: template.task, system, user, inputTokens: estimateTokens(system) + estimateTokens(user) };
  }

  /**
   * Tokens a template costs before any memory or passage text is added.
   *
   * @param {string} name
   * @returns {number}
   */
  overheadTokens(name) {
    const empty = this.build(name, { title: '', chapterTitle: '', part: 0, parts: 0, memory: '', content: '' });
    return empty.inputTokens + VARIABLE_MARGIN_TOKENS;
  }
}

/**
 * Returns the passage between the content markers of a rendered prompt.
 *
 * @param {string} user rendered user message
 * @returns {string}
 */
export function extractContent(user) {
  const start = user.indexOf(CONTENT_START);
  const end = user.lastIndexOf(CONTENT_END);
  if (start === -1 || end === -1 || end < start) return '';
  return user.slice(start + CONTENT_START.length + 1, end - 1);
}

function render(text, vars) {
  return text.replace(/\{\{(\w+)\}\}/g, (_, key) => String(vars[key] ?? ''));
}
