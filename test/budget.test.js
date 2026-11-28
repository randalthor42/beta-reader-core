import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { ModelCatalog } from '../src/ai/modelCatalog.js';
import { BudgetGuard } from '../src/budget/budgetGuard.js';
import { UsageLedger } from '../src/budget/usageLedger.js';
import { callCost, estimateCalls } from '../src/pricing/costEstimator.js';
import { BudgetError, ConflictError, ValidationError } from '../src/shared/errors.js';
import { createManualClock, createMemoryLogger } from '../src/shared/runtime.js';
import { MemoryStore } from '../src/storage/memoryStore.js';
import { tinyCatalog } from './helpers.js';

const model = new ModelCatalog(tinyCatalog('1')).getModel('mock-lite');

describe('cost estimation', () => {
  it('prices input and output tokens separately', () => {
    assert.equal(callCost(model, { inputTokens: 1_000_000, outputTokens: 1_000_000 }), 750_000);
    assert.equal(callCost(model, { inputTokens: 1000, outputTokens: 0 }), 150);
  });

  it('rolls costs up per split and chapter', () => {
    const chapters = [{ id: 'c1', index: 0, title: 'One' }, { id: 'c2', index: 1, title: 'Two' }];
    const calls = [
      { splitId: 's1', chapterId: 'c1', inputTokens: 1000, outputTokens: 1000 },
      { splitId: 's2', chapterId: 'c1', inputTokens: 1000, outputTokens: 0 },
      { splitId: 's3', chapterId: 'c2', inputTokens: 2000, outputTokens: 0 },
    ];
    const estimate = estimateCalls(model, calls, chapters);
    assert.equal(estimate.totalMicros, 750 + 150 + 300);
    assert.deepEqual(estimate.byChapter.map((c) => [c.title, c.micros, c.calls]), [['One', 900, 2], ['Two', 300, 1]]);
    assert.equal(estimate.bySplit.s1, 750);
  });
});

describe('BudgetGuard', () => {
  let store;
  let guard;
  beforeEach(() => {
    store = new MemoryStore();
    guard = new BudgetGuard({ store, clock: createManualClock(1000), logger: createMemoryLogger().logger, ttlMs: 500 });
    guard.ensureBudget('mock', 1000);
  });

  it('does not overwrite an existing budget', () => {
    guard.ensureBudget('mock', 5);
    assert.equal(guard.getBalance('mock').remaining, 1000);
  });

  it('reserves, charges and releases', () => {
    const reservation = guard.reserve('mock', 600, { runId: 'run_1' });
    assert.equal(reservation.expiresAt, 1500);
    assert.deepEqual(guard.getBalance('mock'), { providerKey: 'mock', remaining: 1000, held: 600, available: 400 });
    guard.charge(reservation.id, 250);
    assert.deepEqual(guard.getBalance('mock'), { providerKey: 'mock', remaining: 750, held: 350, available: 400 });
    assert.equal(guard.release(reservation.id), 350);
    assert.equal(guard.release(reservation.id), 0);
    assert.deepEqual(guard.getBalance('mock'), { providerKey: 'mock', remaining: 750, held: 0, available: 750 });
  });

  it('never lets concurrent reservations exceed the budget', async () => {
    const attempts = await Promise.allSettled(Array.from({ length: 5 }, () => Promise.resolve().then(() => guard.reserve('mock', 300))));
    assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 3);
    assert.ok(attempts.filter((a) => a.status === 'rejected').every((a) => a.reason instanceof BudgetError));
    assert.equal(guard.getBalance('mock').available, 100);
  });

  it('rejects invalid amounts and charges on closed reservations', () => {
    assert.throws(() => guard.reserve('mock', 1.5), ValidationError);
    assert.throws(() => guard.reserve('mock', 1001), BudgetError);
    const reservation = guard.reserve('mock', 10);
    guard.release(reservation.id);
    assert.throws(() => guard.charge(reservation.id, 1), ConflictError);
  });

  it('logs overruns but still charges the real cost', () => {
    const { logger, entries } = createMemoryLogger();
    const local = new BudgetGuard({ store, clock: createManualClock(), logger });
    const reservation = local.reserve('mock', 100);
    local.charge(reservation.id, 150);
    assert.equal(local.getBalance('mock').remaining, 850);
    assert.ok(entries.some((e) => e.event === 'budget.overrun'));
  });
});

describe('UsageLedger', () => {
  it('records calls and charges the reservation atomically', () => {
    const store = new MemoryStore();
    const clock = createManualClock();
    const guard = new BudgetGuard({ store, clock, logger: createMemoryLogger().logger });
    guard.ensureBudget('mock', 10_000);
    const ledger = new UsageLedger({ store, budgetGuard: guard, clock });
    const reservation = guard.reserve('mock', 5_000);
    const base = { runId: 'r', jobId: 'j', splitId: 's', pass: 'review', attempt: 1, model, reservationId: reservation.id };

    ledger.record({ ...base, usage: { inputTokens: 1000, outputTokens: 1000 }, ok: true });
    ledger.record({ ...base, attempt: 2, usage: null, ok: false, errorKind: 'timeout' });
    assert.deepEqual(ledger.totalsForRun('r'), { calls: 2, okCalls: 1, failedCalls: 1, inputTokens: 1000, outputTokens: 1000, costMicros: 750 });
    assert.equal(guard.getBalance('mock').remaining, 10_000 - 750);

    guard.release(reservation.id);
    assert.throws(() => ledger.record({ ...base, usage: { inputTokens: 10, outputTokens: 0 }, ok: true }), ConflictError);
    assert.equal(store.find('aiCalls').length, 2, 'failed charge must roll back the call record');
  });
});
