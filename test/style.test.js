import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { analyzeText } from '../src/ai/providers/textAnalysis.js';
import {
  CLICHES, clicheIssues, countSyllables, dialogueTagIssues, readabilityIssues, readingEase, runStyleChecks, sentenceOpeningIssues,
} from '../src/ai/providers/styleChecks.js';

const repeat = (sentence, n) => Array.from({ length: n }, () => sentence);

describe('syllables and reading ease', () => {
  it('counts syllables with the vowel-group heuristic', () => {
    assert.equal(countSyllables('cat'), 1);
    assert.equal(countSyllables('lantern'), 2);
    assert.equal(countSyllables('harbour'), 2);
    assert.equal(countSyllables('cartographer'), 4);
    assert.equal(countSyllables('made'), 1);
    assert.equal(countSyllables(''), 0);
  });

  it('needs at least 30 words to score', () => {
    assert.equal(readingEase(['Too short to judge.']), null);
  });

  it('scores simple prose as easy and dense prose as hard', () => {
    const easy = readingEase(repeat('The dog ran to the old red barn.', 6));
    const hard = readingEase(repeat('Institutional considerations necessitate comprehensive organizational reconfiguration immediately.', 6));
    assert.ok(easy > 80, `easy=${easy}`);
    assert.ok(hard < 0, `hard=${hard}`);
  });

  it('flags only passages below the threshold', () => {
    assert.deepEqual(readabilityIssues(repeat('The dog ran to the old red barn.', 6)), []);
    const [issue] = readabilityIssues(repeat('Institutional considerations necessitate comprehensive organizational reconfiguration.', 6));
    assert.equal(issue.type, 'readability');
    assert.equal(issue.severity, 'medium');
  });
});

describe('sentence openings', () => {
  it('flags a run of three or more identical openers', () => {
    const [issue] = sentenceOpeningIssues(['She ran.', 'She fell.', 'She rose.', 'The end.']);
    assert.equal(issue.type, 'repeated-openings');
    assert.equal(issue.severity, 'low');
    assert.match(issue.excerpt, /3 sentences in a row start with "She"/);
  });

  it('ignores leading quotes and raises severity for long runs', () => {
    const [issue] = sentenceOpeningIssues(['"He left."', 'He paused.', 'He turned.', 'He sighed.', 'He went.']);
    assert.equal(issue.severity, 'medium');
  });

  it('flags one opener dominating a passage even without a run', () => {
    const sentences = ['I ran.', 'Rain fell.', 'I hid.', 'Wind rose.', 'I waited.', 'Night came.', 'I slept.', 'Dawn broke.', 'I woke.', 'Birds sang.'];
    const issues = sentenceOpeningIssues(sentences);
    assert.equal(issues.length, 1);
    assert.match(issues[0].excerpt, /50% of sentences start with "I"/);
  });

  it('passes varied openings', () => {
    assert.deepEqual(sentenceOpeningIssues(['A.', 'B.', 'A.', 'C.']), []);
  });
});

describe('dialogue tags', () => {
  it('counts tags written either way round', () => {
    const { tags } = dialogueTagIssues('"Go," she said. "Now!" hissed Mira. "Why?" Tobin asked.');
    assert.deepEqual(tags, { said: 1, hissed: 1, asked: 1 });
  });

  it('flags said-bookisms when they outnumber said', () => {
    const text = '"No," she hissed. "Yes," he retorted. "Fine," she snapped. "Good," he said.';
    const { issues } = dialogueTagIssues(text);
    assert.equal(issues[0].type, 'dialogue-tags');
    assert.match(issues[0].excerpt, /hissed ×1/);
  });

  it('leaves plain said-heavy dialogue alone', () => {
    const text = '"No," she said. "Yes," he said. "Fine," she said. "Good," he hissed.';
    assert.deepEqual(dialogueTagIssues(text).issues, []);
  });

  it('flags adverbs attached to tags', () => {
    const { issues } = dialogueTagIssues('"Stay," she said softly. "Why," he asked angrily. "Because," she said.');
    assert.deepEqual(issues.map((i) => i.type), ['tag-adverbs']);
    assert.equal(issues[0].excerpt, 'said softly, asked angrily');
  });
});

describe('clichés', () => {
  it('finds stock phrases across line breaks and ignores case', () => {
    const [issue] = clicheIssues('All of a sudden the\nsilence was deafening.');
    assert.equal(issue.type, 'cliche');
    assert.equal(issue.excerpt, '"all of a sudden", "silence was deafening"');
  });

  it('needs whole-word matches', () => {
    assert.deepEqual(clicheIssues('She was cold as icelandic wind.'), []);
  });

  it('keeps the phrase list lower-case and unique', () => {
    assert.equal(new Set(CLICHES).size, CLICHES.length);
    assert.ok(CLICHES.every((p) => p === p.toLowerCase()));
  });
});

describe('integration with the mock reviewer', () => {
  it('adds style issues after the original checks', () => {
    const text = '"Run," she hissed. "Where?" he snapped. "Now!" she exclaimed. All of a sudden the lights died.';
    const types = analyzeText(text).review.issues.map((i) => i.type);
    assert.ok(types.includes('dialogue-tags'));
    assert.ok(types.includes('cliche'));
  });

  it('reports reading ease and praises easy prose', () => {
    const text = repeat('The dog ran to the old red barn and sat down.', 6).join(' ');
    assert.ok(runStyleChecks(text, repeat('The dog ran to the old red barn and sat down.', 6)).readingEase > 80);
    assert.ok(analyzeText(text).review.strengths.some((s) => s.startsWith('Reads easily')));
  });

  it('ends a sentence at a paragraph break, so a heading is not counted into the first sentence', () => {
    const sentence = `The stranger arrived ${repeat('and waited', 22).join(' ')}.`;
    const { review } = analyzeText(`Chapter Three: The Cartographer's Daughter\n\n${sentence}`);
    const long = review.issues.find((i) => i.type === 'long-sentence');
    assert.match(long.excerpt, /^The stranger arrived/);
    assert.match(long.suggestion, /runs 47 words/);
    assert.match(review.summary, /across 2 sentences/);
  });
});
