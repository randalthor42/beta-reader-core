import { createServer as createHttpServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createApp } from '../app.js';
import { AppError } from '../shared/errors.js';
import { createStore } from '../storage/createStore.js';
import { createRoutes } from './routes.js';

/** HTTP status for each application error code. */
export const STATUS_BY_CODE = { VALIDATION_ERROR: 400, BUDGET_EXCEEDED: 402, NOT_FOUND: 404, CONFLICT: 409, PAYLOAD_TOO_LARGE: 413 };

/** Default request body limit (base64 uploads are ~33% larger than the file). */
export const DEFAULT_MAX_BODY_BYTES = 8 * 1024 * 1024;

/**
 * Creates the JSON HTTP server.
 *
 * @param {ReturnType<typeof createApp>} app
 * @param {{maxBodyBytes?: number}} [options]
 * @returns {import('node:http').Server}
 */
export function createServer(app, { maxBodyBytes = DEFAULT_MAX_BODY_BYTES } = {}) {
  const routes = createRoutes(app);
  return createHttpServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const match = findRoute(routes, req.method, url.pathname);
      if (!match) return send(res, 404, { error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${url.pathname}` } });
      const body = req.method === 'POST' ? await readJson(req, maxBodyBytes) : undefined;
      const result = await match.route.handler({ params: match.params, query: url.searchParams, body });
      if (result.text !== undefined) return sendText(res, result.status ?? 200, result.text, result.contentType);
      return send(res, result.status ?? 200, result.json);
    } catch (error) {
      if (error instanceof AppError) {
        return send(res, STATUS_BY_CODE[error.code] ?? 400, { error: { code: error.code, message: error.message, details: error.details } });
      }
      app.logger.error('http.unhandled', { message: error.message, stack: error.stack });
      return send(res, 500, { error: { code: 'INTERNAL', message: 'Internal server error' } });
    }
  });
}

function findRoute(routes, method, path) {
  for (const route of routes) {
    if (route.method !== method) continue;
    const match = path.match(route.pattern);
    if (match) return { route, params: { ...match.groups } };
  }
  return null;
}

async function readJson(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new AppError('PAYLOAD_TOO_LARGE', `Request body exceeds ${limit} bytes`);
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AppError('VALIDATION_ERROR', 'Request body must be valid JSON');
  }
}

function send(res, status, json) {
  sendText(res, status, JSON.stringify(json), 'application/json; charset=utf-8');
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'content-type': contentType, 'x-content-type-options': 'nosniff' });
  res.end(text);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.env.PORT ?? 3000);
  const app = createApp({ store: createStore(process.env.STORE ?? ':memory:') });
  createServer(app).listen(port, () => process.stdout.write(`Beta reader API listening on http://localhost:${port}\n`));
}
