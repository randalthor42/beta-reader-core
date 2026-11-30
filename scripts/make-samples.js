#!/usr/bin/env node
/**
 * Regenerates the binary sample manuscripts from the text samples:
 *   samples/the-lantern-keeper.docx  (from the-lantern-keeper.txt)
 *   samples/ash-and-ember.epub       (from ash-and-ember.md)
 *
 * Usage: node scripts/make-samples.js [--check]
 * With --check it only verifies the committed files match what would be built.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { markdownReader } from '../src/manuscript/readers/markdownReader.js';
import { txtReader } from '../src/manuscript/readers/txtReader.js';
import { buildDocx, buildEpub, chaptersFromText } from '../src/tools/documentBuilders.js';

const samples = (name) => fileURLToPath(new URL(`../samples/${name}`, import.meta.url));

/**
 * @returns {{file: string, content: Buffer}[]} the samples to write
 */
export function buildSamples() {
  const lantern = txtReader.read(readFileSync(samples('the-lantern-keeper.txt')));
  const ash = markdownReader.read(readFileSync(samples('ash-and-ember.md')));
  return [
    {
      file: 'the-lantern-keeper.docx',
      content: buildDocx({ title: 'The Lantern Keeper', chapters: nonEmpty(chaptersFromText(lantern.text)) }),
    },
    {
      file: 'ash-and-ember.epub',
      content: buildEpub({
        title: ash.title ?? 'Ash and Ember',
        chapters: nonEmpty(chaptersFromText(ash.text)),
        identifier: 'urn:uuid:5f1c2a9e-0b6d-4c39-9d0e-2f7a8b1c3d4e',
      }),
    },
  ];
}

function nonEmpty(chapters) {
  return chapters.filter((chapter) => chapter.paragraphs.length);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const { file, content } of buildSamples()) {
    if (check) {
      let current = null;
      try { current = readFileSync(samples(file)); } catch { /* missing */ }
      const same = current !== null && Buffer.compare(current, content) === 0;
      if (!same) stale += 1;
      process.stdout.write(`${same ? 'up to date' : 'STALE     '} samples/${file}\n`);
    } else {
      writeFileSync(samples(file), content);
      process.stdout.write(`wrote samples/${file} (${content.length} bytes)\n`);
    }
  }
  process.exitCode = stale ? 1 : 0;
}
