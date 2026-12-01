import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createServer } from '../../src/http/server.js';
import { createTestApp } from '../helpers.js';
import { uploadBody } from '../support/story/formats.js';
import { generateStory } from '../support/story/generator.js';

describe('story generator: over HTTP', () => {
  let server;
  let base;
  before(async () => {
    const { app } = createTestApp();
    server = createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((resolve) => server.close(resolve)));

  const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('uploads generated text and binary manuscripts, runs them and serves reports', async () => {
    const story = generateStory({ seed: 12, kit: 'orbital-station', chapters: 4, wordsPerChapter: [250, 350] });
    for (const format of ['txt', 'docx']) {
      const upload = await post('/manuscripts', uploadBody(story, format));
      assert.equal(upload.status, 201, format);
      const { manuscript, chapters } = await upload.json();
      assert.deepEqual(chapters.map((c) => c.title), story.chapters.map((c) => c.heading));

      const started = await post('/runs', { manuscriptId: manuscript.id, modelKey: 'mock-lite' });
      assert.equal(started.status, 202);
      const { id } = await started.json();
      let run;
      for (let i = 0; i < 200 && !['completed', 'failed'].includes(run?.status); i += 1) {
        run = await (await fetch(`${base}/runs/${id}`)).json();
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(run.status, 'completed', format);
      const report = await (await fetch(`${base}/runs/${id}/report?format=json`)).json();
      assert.equal(report.chapters.length, story.chapters.length);
    }
  });
});
