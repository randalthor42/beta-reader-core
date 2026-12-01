import { ValidationError } from '../shared/errors.js';
import { manuscriptStats } from '../manuscript/stats.js';
import { getRenderer } from '../report/renderers.js';

/**
 * @typedef {object} RouteRequest
 * @property {Record<string, string>} params path parameters
 * @property {URLSearchParams} query
 * @property {any} body parsed JSON body (POST only)
 */

/**
 * @typedef {object} RouteResponse
 * @property {number} [status=200]
 * @property {any} [json] serialised as JSON
 * @property {string} [text] raw body
 * @property {string} [contentType]
 */

/**
 * Builds the route table for an app.
 *
 * @param {ReturnType<import('../app.js').createApp>} app
 * @returns {{method: string, pattern: RegExp, handler: (req: RouteRequest) => RouteResponse|Promise<RouteResponse>}[]}
 */
export function createRoutes(app) {
  return [
    route('GET', '/health', () => ({ json: { ok: true } })),

    route('GET', '/models', ({ query }) => {
      const manuscriptId = query.get('manuscriptId');
      if (!manuscriptId) {
        return { json: app.catalog.listModels({ status: 'active' }).map(({ key, displayName, provider, contextSize }) => ({ key, displayName, provider, contextSize })) };
      }
      return { json: app.runs.availableModels(manuscriptId, query.get('strategy') ?? undefined) };
    }),

    route('GET', '/strategies', () => ({ json: app.strategies.list() })),

    route('GET', '/budgets', () => ({ json: app.catalog.listProviders().map((p) => app.budget.getSummary(p.key)) })),

    route('POST', '/manuscripts', ({ body }) => {
      requireFields(body, ['fileName']);
      if (typeof body.text !== 'string' && typeof body.contentBase64 !== 'string') {
        throw new ValidationError('Provide "text" or "contentBase64"');
      }
      const content = typeof body.text === 'string' ? body.text : Buffer.from(body.contentBase64, 'base64');
      const { manuscript, chapters } = app.manuscripts.ingest({ fileName: body.fileName, content, title: body.title });
      return { status: 201, json: { manuscript: withoutText(manuscript), chapters } };
    }),

    route('GET', '/manuscripts/:id', ({ params }) => ({
      json: { manuscript: withoutText(app.manuscripts.getManuscript(params.id)), chapters: app.manuscripts.getChapters(params.id) },
    })),

    route('POST', '/manuscripts/:id/estimate', ({ params, body }) => {
      requireFields(body, ['modelKey']);
      return { json: app.runs.estimate({ manuscriptId: params.id, modelKey: body.modelKey, strategy: body.strategy, options: strategyOptions(body) }) };
    }),

    route('POST', '/runs', ({ body }) => {
      requireFields(body, ['manuscriptId', 'modelKey']);
      const run = app.runs.startRun({ manuscriptId: body.manuscriptId, modelKey: body.modelKey, strategy: body.strategy, options: strategyOptions(body) });
      app.runs.executeRun(run.id).catch((error) => app.logger.danger('run.background_error', { runId: run.id, error }));
      return { status: 202, json: run };
    }),

    route('GET', '/manuscripts/:id/stats', ({ params }) => ({
      json: manuscriptStats(app.manuscripts.getManuscript(params.id), app.manuscripts.getChapters(params.id)),
    })),

    route('GET', '/runs', ({ query }) => {
      const limit = query.has('limit') ? Number(query.get('limit')) : 50;
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new ValidationError('limit must be a whole number from 1 to 500');
      return { json: app.runs.listRuns({ status: query.get('status') ?? undefined, manuscriptId: query.get('manuscriptId') ?? undefined, limit }) };
    }),

    route('GET', '/runs/:id', ({ params }) => ({ json: app.runs.getRun(params.id) })),

    route('GET', '/runs/:id/report', ({ params, query }) => {
      const renderer = getRenderer(query.get('format') ?? 'json');
      return { text: renderer.render(app.runs.getReport(params.id)), contentType: renderer.contentType };
    }),

    ...(app.modules ?? []).flatMap((module) => (module.routes?.(app) ?? []).map((r) => route(r.method, r.path, r.handler))),
  ];
}

function strategyOptions(body) {
  if (body.options === undefined) return undefined;
  if (!body.options || typeof body.options !== 'object' || Array.isArray(body.options)) throw new ValidationError('"options" must be an object');
  return body.options;
}

function route(method, path, handler) {
  const pattern = new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>[\\w-]+)')}$`);
  return { method, pattern, handler };
}

function requireFields(body, fields) {
  const missing = fields.filter((field) => body?.[field] === undefined || body?.[field] === '');
  if (missing.length) throw new ValidationError(`Missing fields: ${missing.join(', ')}`);
}

function withoutText({ text, ...rest }) {
  return rest;
}
