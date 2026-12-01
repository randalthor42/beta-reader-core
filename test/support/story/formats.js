import { escapeXml } from '../../../src/shared/xml.js';
import { buildDocx, buildEpub, buildOdt, buildRtf } from '../../../src/tools/documentBuilders.js';

/**
 * Renders a generated story in every upload format the service reads, and
 * builds request bodies for `POST /manuscripts`.
 */

/** Formats renderStory() supports, with whether the content is binary. */
export const STORY_FORMATS = Object.freeze({
  txt: { binary: false },
  md: { binary: false },
  html: { binary: false },
  rtf: { binary: false },
  docx: { binary: true },
  odt: { binary: true },
  epub: { binary: true },
});

/**
 * @param {import('./generator.js').Story} story
 * @param {keyof STORY_FORMATS} [format]
 * @returns {{fileName: string, content: string|Buffer, binary: boolean}}
 */
export function renderStory(story, format = 'txt') {
  if (!STORY_FORMATS[format]) throw new Error(`Unknown story format "${format}". Use one of: ${Object.keys(STORY_FORMATS).join(', ')}`);
  const book = { title: story.title, chapters: story.chapters.map((c) => ({ title: c.heading, paragraphs: c.paragraphs })) };
  const fileName = `${slug(story.title)}-${story.options.seed}.${format}`;
  const content = {
    txt: () => story.text,
    md: () => [`---\ntitle: ${story.title}\n---`, ...story.chapters.map((c) => [`## ${c.heading}`, ...c.paragraphs].join('\n\n'))].join('\n\n'),
    html: () => html(book, story.language),
    rtf: () => buildRtf(book),
    docx: () => buildDocx(book),
    odt: () => buildOdt(book),
    epub: () => buildEpub({ ...book, identifier: `urn:story:${story.bible.kit}:${story.options.seed}` }),
  }[format]();
  return { fileName, content, binary: STORY_FORMATS[format].binary };
}

/**
 * Request body for `POST /manuscripts`: text formats as `text`, binary ones
 * as `contentBase64`.
 *
 * @param {import('./generator.js').Story} story
 * @param {keyof STORY_FORMATS} [format]
 * @returns {{fileName: string, text?: string, contentBase64?: string}}
 */
export function uploadBody(story, format = 'txt') {
  const { fileName, content, binary } = renderStory(story, format);
  return binary ? { fileName, contentBase64: content.toString('base64') } : { fileName, text: content };
}

function html({ title, chapters }, language) {
  const body = chapters.map((c) => [`<h2>${escapeXml(c.title)}</h2>`, ...c.paragraphs.map((p) => `<p>${escapeXml(p)}</p>`)].join('\n')).join('\n');
  return `<!DOCTYPE html>\n<html lang="${escapeXml(language)}">\n<head><meta charset="utf-8"><title>${escapeXml(title)}</title></head>\n<body>\n<h1>${escapeXml(title)}</h1>\n${body}\n</body>\n</html>\n`;
}

function slug(text) {
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'story';
}
