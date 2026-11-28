import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { costForTokens, formatUsd, usdToMicros } from '../src/shared/money.js';
import { countWords, estimateTokens, normalizeText, scanLines } from '../src/shared/text.js';
import { ValidationError } from '../src/shared/errors.js';

describe('money', () => {
  it('converts dollars to integer micros without float drift', () => {
    assert.equal(usdToMicros('12.50'), 12_500_000);
    assert.equal(usdToMicros('0.000001'), 1);
    assert.equal(usdToMicros(3), 3_000_000);
    assert.equal(usdToMicros('0.1') + usdToMicros('0.2'), usdToMicros('0.3'));
  });

  it('rejects malformed amounts', () => {
    for (const bad of ['-1', '1.0000001', 'abc', '']) assert.throws(() => usdToMicros(bad), ValidationError);
  });

  it('rounds token costs up to a whole micro', () => {
    assert.equal(costForTokens(1, 150_000), 1);
    assert.equal(costForTokens(1_000_000, 150_000), 150_000);
    assert.equal(costForTokens(0, 150_000), 0);
  });

  it('formats micros as dollars', () => {
    assert.equal(formatUsd(12_345), '$0.0123');
    assert.equal(formatUsd(-2_500_000, 2), '-$2.50');
  });
});

describe('text', () => {
  it('normalizes line endings, BOM, trailing spaces and blank runs', () => {
    assert.equal(normalizeText('﻿a  \r\nb\r\n\r\n\r\n\r\nc\n'), 'a\nb\n\nc');
  });

  it('estimates tokens at four characters per token', () => {
    assert.equal(estimateTokens(''), 0);
    assert.equal(estimateTokens('abcd'), 1);
    assert.equal(estimateTokens('abcde'), 2);
  });

  it('counts words and scans lines with offsets', () => {
    assert.equal(countWords('  one two\nthree  '), 3);
    const lines = scanLines('ab\ncd');
    assert.deepEqual(lines, [{ text: 'ab', start: 0, end: 2 }, { text: 'cd', start: 3, end: 5 }]);
  });
});
