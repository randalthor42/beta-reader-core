import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { MockProvider } from '../src/ai/providers/mockProvider.js';
import { ProviderRegistry } from '../src/ai/providers/providerRegistry.js';
import { ReplayProvider } from '../src/ai/providers/replayProvider.js';
import { createManualClock, createMemoryLogger } from '../src/shared/runtime.js';

/** Absolute path of a sample manuscript. */
export const samplePath = (name) => fileURLToPath(new URL(`../samples/${name}`, import.meta.url));

/** Content of a sample manuscript. */
export const sampleContent = (name) => readFileSync(samplePath(name));

/**
 * App wired for tests: manual clock, in-memory logs, zero retry delay.
 *
 * @param {{failures?: object[], catalog?: object, store?: object, memoryBudgetTokens?: number}} [options]
 */
export function createTestApp({ failures = [], ...rest } = {}) {
  const clock = createManualClock(Date.UTC(2026, 0, 1));
  const { logger, entries } = createMemoryLogger();
  const mock = new MockProvider({ failures });
  const replay = new ReplayProvider({ fallback: new MockProvider({ key: 'replay-fallback' }) });
  const app = createApp({
    clock,
    logger,
    providers: new ProviderRegistry([mock, replay]),
    retry: { baseDelayMs: 0 },
    ...rest,
  });
  return { app, clock, logs: entries, mock };
}

/**
 * Small catalog for budget-focused tests.
 *
 * @param {string} budgetUsd mock provider budget
 */
export function tinyCatalog(budgetUsd) {
  return {
    providers: [{ key: 'mock', name: 'Mock', status: 'active', budgetUsd }],
    models: [{
      key: 'mock-lite', provider: 'mock', contextSize: 2560, maxOutputTokens: 1024,
      inputUsdPerMTok: '0.15', outputUsdPerMTok: '0.60', status: 'active',
    }],
  };
}

/** Ingests a sample into an app. */
export function ingestSample(app, name = 'the-lantern-keeper.txt') {
  return app.manuscripts.ingest({ fileName: name, content: sampleContent(name) });
}
