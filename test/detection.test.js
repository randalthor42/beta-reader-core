import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DetectorRegistry } from '../src/manuscript/detection/detectorRegistry.js';
import { markdownHeadingDetector } from '../src/manuscript/detection/markdownHeadingDetector.js';
import { numberedHeadingDetector } from '../src/manuscript/detection/numberedHeadingDetector.js';
import { partHeadingDetector } from '../src/manuscript/detection/partHeadingDetector.js';
import { findSceneBreaks, sceneBreakDetector } from '../src/manuscript/detection/sceneBreakDetector.js';
import { tocDetector } from '../src/manuscript/detection/tocDetector.js';
import { createTestApp, ingestSample } from './helpers.js';

const prose = (n, word = 'river') => `${Array.from({ length: n }, (_, i) => `${word}${i}`).join(' ')}.`;
const allDetectors = () => new DetectorRegistry([
  tocDetector, numberedHeadingDetector, markdownHeadingDetector, partHeadingDetector, sceneBreakDetector,
]);

describe('scene break detector', () => {
  it('finds standalone break lines in their common forms', () => {
    const text = ['A', '', '* * *', '', 'B', '', '#', '', 'C', '', '~~~', '', 'D', '', '§', '', 'E', '', '***', '', 'F'].join('\n');
    assert.equal(findSceneBreaks(text).length, 5);
  });

  it('ignores break characters that are part of a paragraph', () => {
    assert.deepEqual(findSceneBreaks('Line one\n***\nLine two'), []);
    assert.deepEqual(findSceneBreaks('He wrote # on the wall.'), []);
  });

  it('splits scenes and names them in order', () => {
    const text = [prose(60), '* * *', prose(60), '* * *', prose(60)].join('\n\n');
    const result = sceneBreakDetector.detect(text);
    assert.deepEqual(result.headings.map((h) => h.title), ['Scene 1', 'Scene 2', 'Scene 3']);
    assert.equal(result.headings[0].start, 0);
    assert.ok(result.confidence >= 0.5 && result.confidence <= 0.6);
  });

  it('merges scenes that would be too short', () => {
    const text = [prose(60), '#', prose(5), '#', prose(60)].join('\n\n');
    assert.equal(sceneBreakDetector.detect(text).headings.length, 2);
    assert.equal(sceneBreakDetector.detect([prose(60), '#', prose(5)].join('\n\n')), null);
  });

  it('beats the full-text fallback but loses to real headings', () => {
    const scenes = [prose(60), '* * *', prose(60)].join('\n\n');
    assert.equal(allDetectors().detect(scenes).detectedBy, 'scene-breaks');
    const chaptered = ['Chapter 1', prose(60), '* * *', prose(60), 'Chapter 2', prose(60)].join('\n\n');
    assert.equal(allDetectors().detect(chaptered).detectedBy, 'numbered-headings');
  });
});

describe('part heading detector', () => {
  it('uses parts as chapters when there are no chapter headings', () => {
    const text = ['Part One', prose(30), 'Part Two: The Return', prose(30), 'Part III', prose(30)].join('\n\n');
    const result = partHeadingDetector.detect(text);
    assert.deepEqual(result.headings.map((h) => h.title), ['Part One', 'Part Two: The Return', 'Part III']);
    assert.equal(result.confidence, 0.7);
  });

  it('prefixes chapters with their part when numbering restarts', () => {
    const text = [
      'Part One', 'Chapter 1', prose(20), 'Chapter 2', prose(20),
      'Part Two', 'Chapter 1', prose(20), 'Chapter 2', prose(20),
    ].join('\n\n');
    const result = allDetectors().detect(text);
    assert.equal(result.detectedBy, 'part-headings');
    assert.deepEqual(result.chapters.map((c) => c.title), [
      'Part One / Chapter 1', 'Part One / Chapter 2', 'Part Two / Chapter 1', 'Part Two / Chapter 2',
    ]);
  });

  it('starts the first chapter of each part at the part heading', () => {
    const text = ['Part One', 'Epigraph line.', 'Chapter 1', prose(10), 'Part Two', 'Chapter 1', prose(10)].join('\n\n');
    const { headings } = partHeadingDetector.detect(text);
    assert.equal(headings[0].start, text.indexOf('Part One'));
    assert.equal(headings[1].start, text.indexOf('Part Two'));
  });

  it('leaves continuously numbered books to the numbered detector', () => {
    const text = ['Part One', 'Chapter 1', prose(20), 'Chapter 2', prose(20), 'Part Two', 'Chapter 3', prose(20), 'Chapter 4', prose(20)].join('\n\n');
    const result = allDetectors().detect(text);
    assert.equal(result.detectedBy, 'numbered-headings');
    assert.equal(result.chapters.length, 4);
  });

  it('skips a contents list that repeats the parts', () => {
    const text = ['Contents', 'Part One', '', 'Part Two', '', 'Part One', prose(20), 'Part Two', prose(20)].join('\n\n');
    const result = partHeadingDetector.detect(text);
    assert.equal(result.headings.length, 2);
    assert.equal(result.headings[0].start, text.lastIndexOf('Part One'));
  });

  it('accepts book, act and volume divisions and ignores sentences', () => {
    assert.equal(partHeadingDetector.detect(['Book I', prose(5), 'Book II', prose(5)].join('\n\n')).headings.length, 2);
    assert.equal(partHeadingDetector.detect(['Act 1', prose(5), 'Act 2', prose(5)].join('\n\n')).headings.length, 2);
    assert.equal(partHeadingDetector.detect(`Part of me wanted to stay.\n\n${prose(5)}\n\nPart of me did not.`), null);
  });
});

describe('detection on the bundled samples', () => {
  it('keeps the existing detectors in charge of the samples', () => {
    const { app } = createTestApp();
    assert.equal(ingestSample(app).manuscript.detectedBy, 'table-of-contents');
    assert.equal(ingestSample(app, 'ash-and-ember.md').manuscript.detectedBy, 'markdown-headings');
  });
});
