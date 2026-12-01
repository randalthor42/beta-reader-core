import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { analyzeText } from '../src/ai/providers/textAnalysis.js';
import { createLimiter } from '../src/memoryMap/strategy/limiter.js';
import { STRATEGY, ingest, memoryService, oracleApp, sleep } from './support/memoryMapApp.js';
import { generateStory } from './support/story/generator.js';

/**
 * The promises the two-pass strategy makes, each proven on its own:
 * a hard cap on calls in flight, no look-ahead in any prompt whatever order
 * calls finish in, and money accounting that adds up.
 */

const MAP_HEADINGS = { extract: 'Story map so far (JSON):\n', review: 'Story map of the chapters before this passage (JSON):\n' };

/** The map JSON a captured prompt carried. */
function mapIn(prompt) {
  const start = prompt.user.indexOf(MAP_HEADINGS[prompt.pass]) + MAP_HEADINGS[prompt.pass].length;
  return prompt.user.slice(start, prompt.user.indexOf('\n\nPassage:', start));
}

/** Every chapter number a map view mentions: its span, chapter records, `ch` ranges and [chapter, note] entries. */
function chaptersIn(view) {
  const found = [];
  const walk = (value, key) => {
    if (Array.isArray(value)) {
      if (key === 'ch' || key === 'span') found.push(value[0], value[1]);
      else if (Number.isInteger(value[0]) && typeof value[1] === 'string') found.push(value[0]);
      for (const item of value) walk(item);
    } else if (value && typeof value === 'object') {
      if (key === 'chs') found.push(...Object.keys(value).map(Number));
      for (const [k, v] of Object.entries(value)) walk(v, k);
    }
  };
  walk(view);
  return found.filter(Number.isInteger);
}

/**
 * Holds calls until opened. Opening is the test's own condition; a safety
 * timeout opens it anyway, and the test then fails on `timedOut`. Gates make
 * these tests independent of timing and machine load.
 */
function gate(timeoutMs = 3000) {
  let release;
  const opened = new Promise((resolve) => { release = resolve; });
  const state = { timedOut: false, wait: () => opened };
  const timer = setTimeout(() => { state.timedOut = true; release(); }, timeoutMs);
  state.open = () => { clearTimeout(timer); release(); };
  return state;
}

describe('two-pass-memory: concurrency limit', () => {
  const story = generateStory({ seed: 8, chapters: 10, wordsPerChapter: [300, 400] });

  for (const concurrency of [1, 2, 4]) {
    it(`never has more than ${concurrency} call(s) in flight, and reaches ${concurrency}`, async () => {
      // Maximum pressure: every review is held until the last extraction
      // starts, so queued reviews take every slot they can. With one slot
      // there is nothing to hold: calls simply run one at a time.
      let last = Infinity;
      const held = gate();
      const { app, mock } = oracleApp(story, {
        beforeCall: async ({ pass, globalIndex }) => {
          if (concurrency === 1 || (pass === 'extract' && globalIndex === last)) held.open();
          if (pass === 'review') await held.wait();
        },
      });
      const manuscriptId = ingest(app, story).id;
      last = app.runs.estimate({ manuscriptId, modelKey: 'mock-pro', strategy: STRATEGY }).splits - 1;
      const run = await app.runs.process({ manuscriptId, modelKey: 'mock-pro', strategy: STRATEGY, options: { concurrency } });
      assert.equal(run.status, 'completed', run.error?.message);
      assert.ok(mock.inFlight.maxAll <= concurrency, `${mock.inFlight.maxAll} calls were in flight at once`);
      assert.equal(held.timedOut, false, 'the run got stuck while reviews were held');
      assert.equal(mock.inFlight.maxAll, concurrency);
      assert.ok(mock.inFlight.maxReview >= concurrency - 1, 'reviews fill every slot the extraction chain leaves');
    });
  }

  it('lets the next extraction take the first free slot ahead of queued reviews', async () => {
    // Two slots, and every review is held until the last extraction starts.
    // Were extractions queued behind reviews, the chain would wait for a held
    // review forever; taking the first free slot, it runs to the end.
    let last = Infinity;
    const held = gate();
    const { app, mock } = oracleApp(story, {
      beforeCall: async ({ pass, globalIndex }) => {
        if (pass === 'extract' && globalIndex === last) held.open();
        if (pass === 'review') await held.wait();
      },
    });
    const manuscriptId = ingest(app, story).id;
    last = app.runs.estimate({ manuscriptId, modelKey: 'mock-pro', strategy: STRATEGY }).splits - 1;
    const run = await app.runs.process({ manuscriptId, modelKey: 'mock-pro', strategy: STRATEGY, options: { concurrency: 2 } });
    assert.equal(run.status, 'completed');
    assert.equal(held.timedOut, false, 'the extraction chain got stuck behind held reviews');
    const lastExtractStart = mock.log.findIndex((e) => e.at === 'start' && e.pass === 'extract' && e.globalIndex === last);
    assert.equal(mock.log.slice(0, lastExtractStart).filter((e) => e.at === 'end' && e.pass === 'review').length, 0, 'no review had ended');
  });

  it('limiter: caps tasks in flight and runs a "first" task next', async () => {
    const limit = createLimiter(3);
    let active = 0;
    let peak = 0;
    const order = [];
    const task = (name, ms) => async () => {
      active += 1;
      peak = Math.max(peak, active);
      order.push(name);
      await new Promise((resolve) => setTimeout(resolve, ms));
      active -= 1;
    };
    const all = Array.from({ length: 8 }, (_, i) => limit(task(`t${i}`, 5)));
    all.push(limit(task('urgent', 1), { first: true }));
    await Promise.all(all);
    assert.equal(peak, 3);
    assert.deepEqual(order.slice(0, 4), ['t0', 't1', 't2', 'urgent']);
  });
});

describe('two-pass-memory: later passages finishing first', () => {
  // Small passages on mock-lite, and an oversized chapter in several parts, so
  // "before this passage" is tested inside a chapter too.
  const story = generateStory({ seed: 31, chapters: 6, wordsPerChapter: [100, 160], oversizedChapters: 1, oversizeFactor: 3 });
  const contexts = new Map();
  const cached = (name, make) => async () => {
    if (!contexts.has(name)) contexts.set(name, make());
    return contexts.get(name);
  };
  const runStory = async (beforeCall, { concurrency, last = () => {} }) => {
    const { app, mock } = oracleApp(story, { beforeCall });
    const manuscriptId = ingest(app, story).id;
    last(app.runs.estimate({ manuscriptId, modelKey: 'mock-lite', strategy: STRATEGY }).splits - 1);
    const run = await app.runs.process({ manuscriptId, modelKey: 'mock-lite', strategy: STRATEGY, options: { concurrency } });
    const splits = app.manuscripts.getSplits(run.manuscriptId, run.modelKey, run.splitTokens);
    return { app, mock, run, splits };
  };

  // Every review waits at a gate until the last review has started, then the
  // later the passage, the sooner it finishes: reviews end in reverse order.
  const runOnce = cached('reverse', () => {
    let last = Infinity;
    let open;
    const gate = new Promise((resolve) => { open = resolve; });
    const beforeCall = async ({ pass, globalIndex }) => {
      if (pass !== 'review') return;
      if (globalIndex === last) open();
      await gate;
      await sleep((last - globalIndex) * 3);
    };
    return runStory(beforeCall, {
      concurrency: 16,
      last: (index) => {
        assert.ok(index + 1 < 16, 'every review fits in flight at once, next to an extraction');
        last = index;
      },
    });
  });

  // Two slots and slow reviews: reviews wait in the queue while the map grows past them.
  const runQueued = cached('queued', () => runStory(({ pass }) => sleep(pass === 'review' ? 15 : 1), { concurrency: 2 }));
  const scenarios = { 'reviews finishing in reverse order': runOnce, 'reviews waiting in a queue': runQueued };

  it('really does finish reviews in reverse order', async () => {
    const { mock, run, splits } = await runOnce();
    assert.equal(run.status, 'completed', run.error?.message);
    assert.ok(splits.length > story.bible.chapters.length, 'some chapter has several passages');
    const ends = mock.log.filter((e) => e.at === 'end' && e.pass === 'review').map((e) => e.globalIndex);
    assert.deepEqual(ends, splits.map((s) => s.globalIndex).reverse());
  });

  it('still reports chapters and passages in manuscript order', async () => {
    const { app, run, splits } = await runOnce();
    const report = app.runs.getReport(run.id);
    assert.equal(report.chapters.length, story.bible.chapters.length);
    report.chapters.forEach((chapter, i) => assert.ok(chapter.title.endsWith(story.bible.chapters[i].title), `${chapter.title} is chapter ${i + 1}`));
    assert.deepEqual(report.chapters.map((c) => c.index), report.chapters.map((_, i) => i));
    report.chapters.forEach((chapter, index) => {
      const expected = splits
        .filter((s) => s.chapterIndex === index)
        .sort((a, b) => a.orderIndex - b.orderIndex)
        .map((s) => analyzeText(app.manuscripts.splitText(s)).review.summary);
      assert.deepEqual(chapter.summaries, expected, `chapter ${index + 1}`);
    });
  });

  for (const [scenario, runScenario] of Object.entries(scenarios)) {
    it(`gives passage i, in both passes, exactly the map folded from passages before i (${scenario})`, async () => {
      const { app, mock, run, splits } = await runScenario();
      assert.equal(run.status, 'completed', run.error?.message);
      const service = memoryService(app);
      const deltas = service.deltas(run.id).deltas.sort((a, b) => a.globalIndex - b.globalIndex);
      assert.deepEqual(deltas.map((d) => d.globalIndex), splits.map((s) => s.globalIndex));
      const budgetTokens = service.view(run.id).budgetTokens;
      const expected = (i) => JSON.stringify(service.mm.view(service.mm.fold(deltas.slice(0, i).map((d) => d.delta)), { budgetTokens }).view);
      assert.equal(mock.prompts.length, splits.length * 2);
      for (const prompt of mock.prompts) {
        assert.equal(mapIn(prompt), expected(prompt.globalIndex), `${prompt.pass} prompt of passage ${prompt.globalIndex}`);
      }
    });

    it(`never shows a passage anything from its own chapter onwards, except earlier parts of a split chapter (${scenario})`, async () => {
      const { mock, splits } = await runScenario();
      const byIndex = new Map(splits.map((s) => [s.globalIndex, s]));
      for (const prompt of mock.prompts) {
        const split = byIndex.get(prompt.globalIndex);
        const chapter = split.chapterIndex + 1;
        const view = JSON.parse(mapIn(prompt));
        const mentioned = chaptersIn(view);
        const latest = Math.max(0, ...mentioned);
        const limit = split.orderIndex === 0 ? chapter - 1 : chapter;
        assert.ok(latest <= limit, `${prompt.pass} prompt of passage ${prompt.globalIndex} (chapter ${chapter}, part ${split.orderIndex + 1}) mentions chapter ${latest}`);
        const previous = byIndex.get(prompt.globalIndex - 1);
        if (previous) assert.equal(view.span[1], previous.chapterIndex + 1, 'the map reaches the passage just before');
        else assert.equal(mentioned.length, 0, 'the first passage gets an empty map');
      }
    });
  }
});

describe('two-pass-memory and one-pass: money adds up', () => {
  const stories = [
    generateStory({ seed: 3, chapters: 6, wordsPerChapter: [300, 500] }),
    generateStory({ seed: 12, chapters: 5, wordsPerChapter: [300, 400], oversizedChapters: 1, oversizeFactor: 6, tableOfContents: true }),
  ];
  const logged = (logs, runId) => logs.filter((e) => (e.event === 'ai.call' || e.event === 'ai.call_failed') && e.runId === runId).reduce((sum, e) => sum + e.costMicros, 0);

  for (const [s, story] of stories.entries()) {
    for (const modelKey of ['mock-lite', 'mock-pro']) {
      for (const strategy of ['one-pass-memory', STRATEGY]) {
        it(`story ${s + 1}, ${modelKey}, ${strategy}: estimate ≥ actual, and remaining = start − logged costs`, async () => {
          const { app, logs } = oracleApp(story);
          const start = app.catalog.getProvider('mock').budgetMicros;
          const manuscriptId = ingest(app, story).id;
          const estimate = app.runs.estimate({ manuscriptId, modelKey, strategy });
          const run = await app.runs.process({ manuscriptId, modelKey, strategy });
          assert.equal(run.status, 'completed', run.error?.message);
          const calls = app.store.find('aiCalls', { runId: run.id });
          assert.equal(calls.length, estimate.calls, 'one call per planned call: nothing failed or retried');
          const spent = calls.reduce((sum, c) => sum + c.costMicros, 0);
          assert.ok(spent > 0);
          assert.equal(run.actualMicros, spent);
          assert.ok(spent <= estimate.totalMicros, `spent ${spent} > estimated ${estimate.totalMicros}`);
          assert.equal(run.estimatedMicros, estimate.totalMicros);
          assert.equal(logged(logs, run.id), spent, 'the log records every micro-dollar');
          const balance = app.budget.getBalance('mock');
          assert.equal(balance.remaining, start - spent);
          assert.equal(app.budget.getSummary('mock').heldReservations, 0);
        });
      }
    }
  }

  it('keeps remaining = start − logged costs across several runs, including billed failures', async () => {
    const [story] = stories;
    const { app, logs } = oracleApp(story, { failures: [{ globalIndex: 1, times: 1, kind: 'malformed', pass: 'extract' }, { globalIndex: 2, times: 1, kind: 'malformed', pass: 'review' }] });
    const start = app.catalog.getProvider('mock').budgetMicros;
    const manuscriptId = ingest(app, story).id;
    const runs = [];
    for (const strategy of [STRATEGY, 'one-pass-memory', STRATEGY]) runs.push(await app.runs.process({ manuscriptId, modelKey: 'mock-pro', strategy }));
    assert.deepEqual(runs.map((r) => r.status), ['completed', 'completed', 'completed']);
    assert.ok(logs.some((e) => e.event === 'ai.call_failed' && e.costMicros > 0), 'a failed call was billed');
    const total = runs.reduce((sum, run) => sum + logged(logs, run.id), 0);
    assert.equal(total, runs.reduce((sum, run) => sum + run.actualMicros, 0));
    assert.equal(app.budget.getBalance('mock').remaining, start - total);
    assert.equal(app.budget.getSummary('mock').heldReservations, 0);
  });
});
