import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { main } from '../../scripts/simulate.js';

/**
 * Timing tests measure wall time, so `npm test` runs them after every other
 * test, on their own (scripts/test.js): parallel test files would otherwise
 * compete for the CPU and skew the timings.
 */

async function simulateJson(argv) {
  let out = '';
  const code = await main([...argv, '--json'], { stdout: (t) => { out += t; }, stderr: () => {}, progress: false });
  assert.equal(code, 0, out);
  return JSON.parse(out);
}

describe('timing: two-pass-memory against one-pass-memory', () => {
  it('with --latency 50, two-pass-memory finishes the same story clearly faster', async () => {
    // Review calls take 50 ms, extraction calls latency × extractLatencyRatio (20 ms):
    // a delta is quicker to write than a review.
    const story = ['--stories', '1', '--chapters', '16', '--wordsPerChapter', '200-300', '--seed', '5', '--latency', '50'];
    const onePass = await simulateJson([...story, '--strategy', 'one-pass-memory']);
    const twoPass = await simulateJson([...story, '--strategy', 'two-pass-memory']);
    const ms = (result) => result.stories[0].metrics.runMs;

    assert.equal(twoPass.stories[0].title, onePass.stories[0].title, 'the same story');
    assert.equal(twoPass.stories[0].metrics.passages, 16);
    assert.deepEqual([twoPass.settings.latencyMs, twoPass.settings.extractLatencyMs], [50, 20]);
    assert.ok(ms(onePass) >= 16 * 50, `one-pass makes 16 calls of 50 ms one after another (${ms(onePass)} ms)`);
    assert.ok(ms(twoPass) < ms(onePass) * 0.75, `two-pass took ${ms(twoPass)} ms, one-pass ${ms(onePass)} ms`);
    assert.ok(twoPass.passed && onePass.passed, 'both pass every check');
  });
});
