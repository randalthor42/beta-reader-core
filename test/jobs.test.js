import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { JobRunner, backoffDelay } from '../src/jobs/jobRunner.js';
import { ProviderError } from '../src/shared/errors.js';
import { createManualClock, createMemoryLogger } from '../src/shared/runtime.js';
import { MemoryStore } from '../src/storage/memoryStore.js';

function setup(retry = {}) {
  const store = new MemoryStore();
  const delays = [];
  const runner = new JobRunner({
    store, clock: createManualClock(), logger: createMemoryLogger().logger,
    retry: { baseDelayMs: 100, ...retry }, sleep: async (ms) => { delays.push(ms); },
  });
  const [job] = runner.createJobs('run_1', [{ id: 'spl_1', globalIndex: 0 }], 'review');
  return { store, runner, job, delays };
}

const retryable = () => new ProviderError('rate_limit', 'slow down', { retryable: true });

describe('JobRunner', () => {
  it('creates pending jobs with idempotency keys', () => {
    const { job } = setup();
    assert.equal(job.status, 'pending');
    assert.equal(job.idempotencyKey, 'run_1:review:spl_1');
  });

  it('computes capped exponential backoff', () => {
    const policy = { baseDelayMs: 100, factor: 2, maxDelayMs: 350 };
    assert.deepEqual([1, 2, 3, 4].map((a) => backoffDelay(a, policy)), [100, 200, 350, 350]);
  });

  it('retries retryable errors with backoff, then succeeds', async () => {
    const { store, runner, job, delays } = setup();
    let calls = 0;
    const result = await runner.execute(job.id, async () => {
      calls += 1;
      if (calls < 3) throw retryable();
      return 'done';
    });
    assert.deepEqual(result, { skipped: false, value: 'done' });
    assert.deepEqual(delays, [100, 200]);
    const stored = store.get('jobs', job.id);
    assert.equal(stored.status, 'succeeded');
    assert.equal(stored.attempts, 3);
  });

  it('fails after max attempts', async () => {
    const { store, runner, job } = setup({ maxAttempts: 2 });
    await assert.rejects(runner.execute(job.id, async () => { throw retryable(); }), ProviderError);
    const stored = store.get('jobs', job.id);
    assert.equal(stored.status, 'failed');
    assert.equal(stored.attempts, 2);
    assert.equal(stored.lastError.kind, 'rate_limit');
  });

  it('does not retry non-retryable errors', async () => {
    const { runner, job, delays } = setup();
    let calls = 0;
    await assert.rejects(runner.execute(job.id, async () => {
      calls += 1;
      throw new ProviderError('bad_request', 'no', { retryable: false });
    }));
    assert.equal(calls, 1);
    assert.deepEqual(delays, []);
  });

  it('never executes a succeeded job twice', async () => {
    const { runner, job } = setup();
    let calls = 0;
    await runner.execute(job.id, async () => { calls += 1; });
    assert.deepEqual(await runner.execute(job.id, async () => { calls += 1; }), { skipped: true });
    assert.equal(calls, 1);
  });
});
