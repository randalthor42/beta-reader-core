import { createServer } from '../../src/http/server.js';

/**
 * Starts the HTTP API of an app on a free port for a test.
 *
 *   const api = await startServer(app);
 *   const { status, body } = await api.get('/runs/run_0001');
 *   await api.post('/runs', { manuscriptId, modelKey });   // the fetch Response
 *   await api.close();
 *
 * @param {object} app
 * @param {{maxBodyBytes?: number}} [options]
 * @returns {Promise<{base: string, get: (path: string) => Promise<{status: number, body: any}>, post: (path: string, body: object) => Promise<Response>, close: () => Promise<void>}>}
 */
export async function startServer(app, options) {
  const server = createServer(app, options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    async get(path) {
      const response = await fetch(`${base}${path}`);
      const text = await response.text();
      let body = text;
      try { body = JSON.parse(text); } catch { /* not JSON */ }
      return { status: response.status, body };
    },
    post: (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(resolve);
    }),
  };
}
