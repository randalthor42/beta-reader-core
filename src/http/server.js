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
  const log = app.log?.channel('http') ?? app.logger;
  return createHttpServer(async (req, res) => {
    const started = process.hrtime.bigint();
    const url = new URL(req.url, 'http://localhost');
    let failure = null;
    res.on('finish', () => logRequest(log, req, res, url, started, failure));
    try {
      const match = findRoute(routes, req.method, url.pathname);
      if (!match) {
        failure = { code: 'NOT_FOUND', message: `No route for ${req.method} ${url.pathname}` };
        return send(res, 404, { error: failure });
      }
      const body = req.method === 'POST' ? await readJson(req, maxBodyBytes) : undefined;
      const result = await match.route.handler({ params: match.params, query: url.searchParams, body });
      if (result.text !== undefined) return sendText(res, result.status ?? 200, result.text, result.contentType);
      return send(res, result.status ?? 200, result.json);
    } catch (error) {
      if (error instanceof AppError) {
        failure = { code: error.code, message: error.message };
        return send(res, STATUS_BY_CODE[error.code] ?? 400, { error: { code: error.code, message: error.message, details: error.details } });
      }
      failure = { code: 'INTERNAL', message: error.message };
      log.danger('http.unhandled', { method: req.method, path: url.pathname, error });
      return send(res, 500, { error: { code: 'INTERNAL', message: 'Internal server error' } });
    }
  });
}

/**
 * One entry per request once the response is sent: 5xx danger, 4xx warn,
 * POST info, GET debug (status polling would otherwise flood the log).
 */
function logRequest(log, req, res, url, started, failure) {
  const entry = {
    method: req.method,
    path: url.pathname,
    ...(url.search && { query: url.search.slice(1) }),
    status: res.statusCode,
    ms: Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10,
    ...(failure && { code: failure.code, message: failure.message }),
  };
  if (res.statusCode >= 500) log.danger('http.request', entry);
  else if (res.statusCode >= 400) log.warn('http.request', entry);
  else if (req.method === 'GET') log.debug('http.request', entry);
  else log.info('http.request', entry);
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
  const store = process.env.STORE ?? ':memory:';
  const app = createApp({ store: createStore(store) });
  const log = app.log.channel('http');
  const server = createServer(app).listen(port, () => {
    log.success('http.listening', { port, store, logs: app.log.directory });
    process.stdout.write(`Beta reader API listening on http://localhost:${port}\n`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      log.info('http.stopping', { signal });
      server.closeAllConnections?.();
      server.close(() => process.exit(0));
    });
  }
}
