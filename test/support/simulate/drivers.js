/**
 * Two ways to drive the app, with one interface, so a simulation runs the
 * same steps in-process (`npm run simulate`) or through the HTTP API
 * (`npm run simulate:http`).
 *
 * Every method is async. A memory method answers null when the run's
 * strategy keeps no map, or when the memory map module is switched off.
 */

/** @typedef {{fileName: string, content: string|Buffer, body: object}} Upload a rendered story: raw content, and the POST /manuscripts body */

/** Calls the services directly. */
export class ServiceDriver {
  /** @param {ReturnType<import('../../../src/app.js').createApp>} app */
  constructor(app) {
    this.app = app;
    this.mode = 'service';
    this.memory = app.modules.find((m) => m.name === 'memory-map')?.service ?? null;
  }

  async strategies() {
    return this.app.strategies.list();
  }

  async models(manuscriptId, strategy) {
    return this.app.runs.availableModels(manuscriptId, strategy);
  }

  async budgets() {
    return this.app.catalog.listProviders().map((p) => this.app.budget.getSummary(p.key));
  }

  /** @param {Upload} upload */
  async upload({ fileName, content }) {
    return this.app.manuscripts.ingest({ fileName, content });
  }

  async estimate(request) {
    return this.app.runs.estimate(request);
  }

  /** Queues the run and executes it in the background, as POST /runs does. */
  async startRun(request) {
    const run = this.app.runs.startRun(request);
    this.app.runs.executeRun(run.id).catch((error) => this.app.logger.error('simulate.background_error', { runId: run.id, message: error.message }));
    return run;
  }

  async getRun(id) {
    return this.app.runs.getRun(id);
  }

  /** @returns {Promise<object|string>} the report object for "json", rendered text otherwise */
  async report(id, format) {
    const { getRenderer } = await import('../../../src/report/renderers.js');
    const report = this.app.runs.getReport(id);
    return format === 'json' ? report : getRenderer(format).render(report);
  }

  async map(id, options) {
    return this.#memory(() => this.memory.map(id, options));
  }

  async view(id, options) {
    return this.#memory(() => this.memory.view(id, options));
  }

  async deltas(id) {
    return this.#memory(() => this.memory.deltas(id));
  }

  #memory(read) {
    if (!this.memory) return null;
    try {
      return read();
    } catch (error) {
      if (error.code === 'CONFLICT') return null;
      throw error;
    }
  }
}

/** Calls the HTTP API of a running server. */
export class HttpDriver {
  /** @param {string} base e.g. "http://127.0.0.1:3000" */
  constructor(base) {
    this.base = base.replace(/\/+$/, '');
    this.mode = 'http';
  }

  async strategies() {
    return this.#json('GET', '/strategies');
  }

  async models(manuscriptId, strategy) {
    return this.#json('GET', `/models?manuscriptId=${encodeURIComponent(manuscriptId)}&strategy=${encodeURIComponent(strategy)}`);
  }

  async budgets() {
    return this.#json('GET', '/budgets');
  }

  /** @param {Upload} upload */
  async upload({ body }) {
    return this.#json('POST', '/manuscripts', body);
  }

  async estimate({ manuscriptId, ...rest }) {
    return this.#json('POST', `/manuscripts/${manuscriptId}/estimate`, rest);
  }

  async startRun(request) {
    return this.#json('POST', '/runs', request);
  }

  async getRun(id) {
    return this.#json('GET', `/runs/${id}`);
  }

  async report(id, format) {
    const response = await this.#fetch('GET', `/runs/${id}/report?format=${format}`);
    return format === 'json' ? response.json() : response.text();
  }

  async map(id, { through } = {}) {
    return this.#memory(`/runs/${id}/memory${query({ through })}`);
  }

  async view(id, { through, budgetTokens } = {}) {
    return this.#memory(`/runs/${id}/memory/view${query({ through, budget: budgetTokens })}`);
  }

  async deltas(id) {
    return this.#memory(`/runs/${id}/memory/deltas`);
  }

  async #memory(path) {
    try {
      return await this.#json('GET', path);
    } catch (error) {
      if (error.status === 409 || error.status === 404) return null;
      throw error;
    }
  }

  async #json(method, path, body) {
    return (await this.#fetch(method, path, body)).json();
  }

  async #fetch(method, path, body) {
    let response;
    try {
      response = await fetch(`${this.base}${path}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (error) {
      throw new Error(`Could not reach ${this.base} (${error.cause?.code ?? error.cause?.message ?? error.message})`);
    }
    if (!response.ok) {
      const reply = await response.json().catch(() => null);
      const error = new Error(`${method} ${path} → ${response.status} ${reply?.error ? `${reply.error.code}: ${reply.error.message}` : response.statusText}`);
      error.status = response.status;
      throw error;
    }
    return response;
  }
}

function query(params) {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined);
  return entries.length ? `?${entries.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}` : '';
}
