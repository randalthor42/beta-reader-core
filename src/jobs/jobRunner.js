import { sleep as defaultSleep } from '../shared/runtime.js';

/** Default retry policy for provider calls. */
export const DEFAULT_RETRY = Object.freeze({ maxAttempts: 3, baseDelayMs: 250, factor: 2, maxDelayMs: 5000 });

/**
 * Delay before retrying after a failed attempt.
 *
 * @param {number} attempt the attempt that just failed (1-based)
 * @param {typeof DEFAULT_RETRY} policy
 * @returns {number} milliseconds
 */
export function backoffDelay(attempt, policy = DEFAULT_RETRY) {
  return Math.min(policy.maxDelayMs, policy.baseDelayMs * policy.factor ** (attempt - 1));
}

/**
 * Creates jobs and executes them with retries, backoff and idempotency.
 *
 * Job lifecycle: pending → running → succeeded | failed.
 * A succeeded job is never executed again.
 */
export class JobRunner {
  /**
   * @param {{store: import('../storage/memoryStore.js').MemoryStore, logger: import('../shared/runtime.js').Logger, clock: import('../shared/runtime.js').Clock, retry?: Partial<typeof DEFAULT_RETRY>, sleep?: (ms: number) => Promise<void>}} deps
   */
  constructor({ store, logger, clock, retry = {}, sleep = defaultSleep }) {
    this.store = store;
    this.logger = logger;
    this.clock = clock;
    this.retry = { ...DEFAULT_RETRY, ...retry };
    this.sleep = sleep;
  }

  /**
   * Creates one pending job per split for a run and pass.
   *
   * @param {string} runId
   * @param {object[]} splits
   * @param {string} pass e.g. "review"
   * @returns {object[]} job records
   */
  createJobs(runId, splits, pass) {
    this.logger.debug('jobs.created', { runId, pass, count: splits.length });
    return this.store.transaction((store) => splits.map((split) => store.insert('jobs', {
      runId,
      splitId: split.id,
      globalIndex: split.globalIndex,
      pass,
      idempotencyKey: `${runId}:${pass}:${split.id}`,
      status: 'pending',
      attempts: 0,
      lastError: null,
      createdAt: this.clock.now(),
      completedAt: null,
    })));
  }

  /**
   * @param {string} runId
   * @param {string} pass
   * @returns {object[]} jobs ordered by split position
   */
  jobsFor(runId, pass) {
    return this.store.find('jobs', { runId, pass }).sort((a, b) => a.globalIndex - b.globalIndex);
  }

  /**
   * Executes a job, retrying retryable errors with exponential backoff.
   *
   * @template T
   * @param {string} jobId
   * @param {(job: object, attempt: number) => Promise<T>} work
   * @returns {Promise<{skipped: boolean, value?: T}>}
   * @throws the last error when the job fails permanently
   */
  async execute(jobId, work) {
    let job = this.store.require('jobs', jobId);
    if (job.status === 'succeeded') {
      this.logger.debug('job.skipped', { jobId, runId: job.runId, pass: job.pass, idempotencyKey: job.idempotencyKey });
      return { skipped: true };
    }
    const about = { jobId, runId: job.runId, pass: job.pass, splitId: job.splitId };
    for (let attempt = job.attempts + 1; ; attempt += 1) {
      job = this.store.update('jobs', jobId, { status: 'running', attempts: attempt });
      const started = this.clock.now();
      this.logger.debug('job.started', { ...about, attempt });
      try {
        const value = await work(job, attempt);
        this.store.update('jobs', jobId, { status: 'succeeded', lastError: null, completedAt: this.clock.now() });
        this.logger.success('job.succeeded', { ...about, attempt, ms: this.clock.now() - started });
        return { skipped: false, value };
      } catch (error) {
        const lastError = { code: error.code ?? 'INTERNAL', kind: error.kind ?? null, message: error.message };
        const willRetry = error.retryable === true && attempt < this.retry.maxAttempts;
        this.store.update('jobs', jobId, { status: willRetry ? 'pending' : 'failed', lastError });
        const delay = willRetry ? backoffDelay(attempt, this.retry) : null;
        this.logger.warn('job.attempt_failed', { ...about, attempt, willRetry, retryInMs: delay, ...lastError });
        if (!willRetry) {
          this.logger.danger('job.failed', { ...about, attempts: attempt, ...lastError });
          throw error;
        }
        await this.sleep(delay);
      }
    }
  }
}
