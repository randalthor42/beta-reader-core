import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyMemory, mergeMemory, normalizeMemory, serializeMemory, trimMemory } from '../src/ai/memory.js';
import { ModelCatalog } from '../src/ai/modelCatalog.js';
import { PromptBuilder, extractContent } from '../src/ai/prompts/promptBuilder.js';
import { MockProvider, parseFailureSpecs } from '../src/ai/providers/mockProvider.js';
import { ReplayProvider, contentHash } from '../src/ai/providers/replayProvider.js';
import { parseReviewResponse } from '../src/ai/responseParser.js';
import { NotFoundError, ProviderError, ValidationError } from '../src/shared/errors.js';
import { estimateTokens } from '../src/shared/text.js';
import { tinyCatalog } from './helpers.js';

const model = new ModelCatalog(tinyCatalog('1.00')).getModel('mock-lite');
const prompts = new PromptBuilder();
const reviewPrompt = (content) => prompts.build('beta-reader-v1', { title: 'T', chapterTitle: 'C', part: 1, parts: 1, memory: '{}', content });
const PASSAGE = 'Mira climbed the tower. "Did you hear that?" Tobin asked. Mira nodded slowly and quietly and carefully. Mira lit the lamp in Saltmere.';

describe('ModelCatalog', () => {
  it('normalizes prices into micros and validates references', () => {
    assert.equal(model.inputMicrosPerMTok, 150_000);
    assert.throws(() => new ModelCatalog({ providers: [], models: tinyCatalog('1').models }), ValidationError);
  });

  it('refuses inactive models for new work', () => {
    const raw = tinyCatalog('1');
    raw.models[0].status = 'retired';
    assert.throws(() => new ModelCatalog(raw).requireActiveModel('mock-lite'), ValidationError);
    assert.throws(() => new ModelCatalog(raw).getModel('missing'), NotFoundError);
  });
});

describe('PromptBuilder', () => {
  it('injects variables and round-trips the passage', () => {
    const prompt = reviewPrompt('Line one.\nLine two.');
    assert.equal(prompt.task, 'review');
    assert.match(prompt.user, /Chapter: C \(part 1 of 1\)/);
    assert.equal(extractContent(prompt.user), 'Line one.\nLine two.');
    assert.equal(prompt.inputTokens, estimateTokens(prompt.system) + estimateTokens(prompt.user));
  });

  it('does not expand placeholders found inside manuscript text', () => {
    assert.equal(extractContent(reviewPrompt('Say {{title}}').user), 'Say {{title}}');
  });

  it('reports overhead larger than an empty prompt', () => {
    assert.ok(prompts.overheadTokens('beta-reader-v1') > reviewPrompt('').inputTokens);
  });
});

describe('story memory', () => {
  it('merges counts and keeps the newest events', () => {
    const a = { characters: { Mira: 2 }, places: {}, recentEvents: ['one'] };
    const b = { characters: { Mira: 1, Tobin: 1 }, places: { Saltmere: 1 }, recentEvents: ['two'] };
    assert.deepEqual(mergeMemory(a, b, { maxEvents: 1 }), { characters: { Mira: 3, Tobin: 1 }, places: { Saltmere: 1 }, recentEvents: ['two'] });
  });

  it('trims to a token budget, dropping least-mentioned names first', () => {
    const memory = { characters: { Mira: 9, Tobin: 1 }, places: { Harrow: 2 }, recentEvents: ['x'.repeat(40)] };
    const trimmed = trimMemory(memory, estimateTokens(serializeMemory(memory)) - 3);
    assert.equal(trimmed.characters.Tobin, undefined);
    assert.equal(trimmed.characters.Mira, 9);
    assert.deepEqual(trimMemory(memory, 1), emptyMemory());
  });

  it('normalizes untrusted memory', () => {
    assert.deepEqual(normalizeMemory({ characters: { A: 2, B: -1, ' ': 3 }, recentEvents: ['ok', 5, ''] }), {
      characters: { A: 2 }, places: {}, recentEvents: ['ok'],
    });
    assert.deepEqual(normalizeMemory(null), emptyMemory());
  });
});

describe('parseReviewResponse', () => {
  const valid = { review: { summary: 's', strengths: ['x'], issues: [{ type: 't', severity: 'huge' }], scores: { pacing: 11, prose: 0.2, dialogue: 5, clarity: 5 } }, memory: {} };

  it('accepts fenced JSON and clamps scores and severities', () => {
    const parsed = parseReviewResponse(`\`\`\`json\n${JSON.stringify(valid)}\n\`\`\``);
    assert.deepEqual(parsed.review.scores, { pacing: 10, prose: 1, dialogue: 5, clarity: 5 });
    assert.equal(parsed.review.issues[0].severity, 'low');
  });

  it('throws a retryable malformed_response error for unusable output', () => {
    for (const bad of ['not json', '{}', JSON.stringify({ review: { summary: 's', issues: [] } })]) {
      assert.throws(() => parseReviewResponse(bad), (error) => error instanceof ProviderError && error.kind === 'malformed_response' && error.retryable);
    }
  });
});

describe('MockProvider', () => {
  it('returns deterministic, parseable reviews with usage', async () => {
    const provider = new MockProvider();
    const a = await provider.complete({ model, prompt: reviewPrompt(PASSAGE), meta: { globalIndex: 0 } });
    const b = await provider.complete({ model, prompt: reviewPrompt(PASSAGE), meta: { globalIndex: 0 } });
    assert.equal(a.text, b.text);
    const parsed = parseReviewResponse(a.text);
    assert.ok(parsed.memory.characters.Mira >= 2);
    assert.ok(parsed.review.issues.some((i) => i.type === 'adverb-density'));
    assert.ok(a.usage.outputTokens > 0 && a.usage.outputTokens <= model.maxOutputTokens);
  });

  it('injects failures per split, then recovers', async () => {
    const provider = new MockProvider({ failures: parseFailureSpecs(['1:2:timeout']) });
    const call = () => provider.complete({ model, prompt: reviewPrompt(PASSAGE), meta: { globalIndex: 1 } });
    await assert.rejects(call, (error) => error.kind === 'timeout' && error.retryable);
    await assert.rejects(call, (error) => error.kind === 'timeout');
    await call();
    assert.equal(provider.callCount({ globalIndex: 1 }), 3);
    assert.equal(provider.callCount({ outcome: 'ok' }), 1);
  });

  it('simulates malformed output and non-retryable errors', async () => {
    const provider = new MockProvider({ failures: [{ globalIndex: 0, times: 1, kind: 'malformed' }, { globalIndex: 2, times: 1, kind: 'bad_request' }] });
    const malformed = await provider.complete({ model, prompt: reviewPrompt(PASSAGE), meta: { globalIndex: 0 } });
    assert.throws(() => parseReviewResponse(malformed.text), ProviderError);
    await assert.rejects(provider.complete({ model, prompt: reviewPrompt(PASSAGE), meta: { globalIndex: 2 } }), (error) => !error.retryable);
  });

  it('rejects tasks it does not support', async () => {
    const prompt = { ...reviewPrompt(PASSAGE), task: 'map' };
    await assert.rejects(new MockProvider().complete({ model, prompt }), (error) => error.kind === 'bad_request');
  });

  it('validates failure specs', () => {
    assert.throws(() => parseFailureSpecs(['x:1:timeout']));
    assert.throws(() => parseFailureSpecs(['1:1:explode']));
  });
});

describe('ReplayProvider', () => {
  it('replays recorded responses by passage hash and falls back otherwise', async () => {
    const recorded = { text: '{"recorded":true}', usage: { inputTokens: 1, outputTokens: 2 } };
    const fallback = new MockProvider();
    const provider = new ReplayProvider({ fixtures: { responses: { [contentHash(PASSAGE)]: recorded } }, fallback });
    assert.deepEqual(await provider.complete({ model, prompt: reviewPrompt(PASSAGE) }), recorded);
    await provider.complete({ model, prompt: reviewPrompt('Something else entirely.') });
    assert.equal(provider.hits, 1);
    assert.equal(fallback.calls.length, 1);
  });

  it('fails without a fallback', async () => {
    await assert.rejects(new ReplayProvider().complete({ model, prompt: reviewPrompt(PASSAGE) }), ProviderError);
  });
});
