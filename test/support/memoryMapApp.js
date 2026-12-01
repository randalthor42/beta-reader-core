import assert from 'node:assert/strict';
import { extractContent } from '../../src/ai/prompts/promptBuilder.js';
import { MockProvider } from '../../src/ai/providers/mockProvider.js';
import { ProviderRegistry } from '../../src/ai/providers/providerRegistry.js';
import { createTestApp } from '../helpers.js';
import { oracleExtractor } from './story/oracle.js';

/** Resolves after `ms` milliseconds. */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Strategy name of the memory map module. */
export const STRATEGY = 'two-pass-memory';

/**
 * An app whose mock provider logs when each call starts and ends, counts
 * calls in flight (per pass and in total), keeps every prompt it was sent,
 * and answers extraction with the BibleOracle.
 *
 * `beforeCall(meta)` runs (and is awaited) at the start of every call, on
 * top of `latencyMs`: a per-pass delay, or a gate that makes later passages
 * finish first.
 */
export function oracleApp(story, { latencyMs = 0, failures = [], beforeCall = null, ...options } = {}) {
  const inner = new MockProvider({ latencyMs, failures });
  const log = [];
  const prompts = [];
  const mock = {
    key: 'mock',
    log,
    prompts,
    inFlight: { extract: 0, review: 0, all: 0, maxReview: 0, maxAll: 0 },
    registerTask: (task, handler) => inner.registerTask(task, handler),
    async complete(request) {
      const { pass, globalIndex } = request.meta;
      log.push({ at: 'start', pass, globalIndex });
      prompts.push({ pass, globalIndex, attempt: request.meta.attempt, user: request.prompt.user });
      this.inFlight[pass] += 1;
      this.inFlight.all += 1;
      if (pass === 'review') this.inFlight.maxReview = Math.max(this.inFlight.maxReview, this.inFlight.review);
      this.inFlight.maxAll = Math.max(this.inFlight.maxAll, this.inFlight.all);
      try {
        if (beforeCall) await beforeCall(request.meta);
        return await inner.complete(request);
      } finally {
        this.inFlight[pass] -= 1;
        this.inFlight.all -= 1;
        log.push({ at: 'end', pass, globalIndex });
      }
    },
  };
  const { app, logs } = createTestApp({ providers: new ProviderRegistry([mock]), ...options });
  if (story) inner.registerTask('extract', oracleExtractor(story, extractContent));
  return { app, mock, inner, logs };
}

/** Ingests a generated story as plain text. */
export function ingest(app, story) {
  return app.manuscripts.ingest({ fileName: 'story.txt', content: story.text }).manuscript;
}

/** Budget equals start minus logged spend, and no reservation is left held. */
export function budgetInvariant(app) {
  const spent = app.store.find('aiCalls', { providerKey: 'mock' }).reduce((sum, c) => sum + c.costMicros, 0);
  assert.equal(app.budget.getBalance('mock').remaining, app.catalog.getProvider('mock').budgetMicros - spent);
  assert.equal(app.store.find('reservations', { status: 'held' }).length, 0);
}

/** The memory map module's service of an app (the same data as the /runs/:id/memory routes). */
export function memoryService(app) {
  return app.modules.find((m) => m.name === 'memory-map').service;
}
