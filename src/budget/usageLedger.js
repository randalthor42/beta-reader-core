import { callCost } from '../pricing/costEstimator.js';

/**
 * Records every provider call and charges its cost in the same transaction,
 * so the budget always equals the starting amount minus logged spend.
 */
export class UsageLedger {
  /**
   * @param {{store: import('../storage/memoryStore.js').MemoryStore, budgetGuard: import('./budgetGuard.js').BudgetGuard, clock: import('../shared/runtime.js').Clock, logger?: import('../shared/runtime.js').Logger}} deps
   */
  constructor({ store, budgetGuard, clock, logger = null }) {
    this.store = store;
    this.budgetGuard = budgetGuard;
    this.clock = clock;
    this.logger = logger;
  }

  /**
   * @param {{runId: string, jobId: string, splitId: string, pass: string, attempt: number, model: import('../ai/modelCatalog.js').Model, reservationId: string, usage: {inputTokens: number, outputTokens: number}|null, ok: boolean, errorKind?: string|null}} call
   * @returns {object} the stored aiCalls record
   */
  record({ runId, jobId, splitId, pass, attempt, model, reservationId, usage, ok, errorKind = null }) {
    const costMicros = usage ? callCost(model, usage) : 0;
    return this.store.transaction((store) => {
      const row = store.insert('aiCalls', {
        runId,
        jobId,
        splitId,
        pass,
        attempt,
        modelKey: model.key,
        providerKey: model.provider,
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        costMicros,
        ok,
        errorKind,
        createdAt: this.clock.now(),
      });
      if (costMicros > 0) this.budgetGuard.charge(reservationId, costMicros);
      const about = { runId, jobId, pass, attempt, modelKey: model.key, inputTokens: row.inputTokens, outputTokens: row.outputTokens, costMicros };
      if (ok) this.logger?.debug('ai.call', about);
      else this.logger?.warn('ai.call_failed', { ...about, errorKind, billed: costMicros > 0 });
      return row;
    });
  }

  /**
   * @param {string} runId
   * @returns {{calls: number, okCalls: number, failedCalls: number, inputTokens: number, outputTokens: number, costMicros: number}}
   */
  totalsForRun(runId) {
    const calls = this.store.find('aiCalls', { runId });
    return calls.reduce((totals, call) => ({
      calls: totals.calls + 1,
      okCalls: totals.okCalls + (call.ok ? 1 : 0),
      failedCalls: totals.failedCalls + (call.ok ? 0 : 1),
      inputTokens: totals.inputTokens + call.inputTokens,
      outputTokens: totals.outputTokens + call.outputTokens,
      costMicros: totals.costMicros + call.costMicros,
    }), { calls: 0, okCalls: 0, failedCalls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0 });
  }
}
