import { NotFoundError } from '../shared/errors.js';
import { formatUsd } from '../shared/money.js';

/**
 * @typedef {object} ReportRenderer
 * @property {string} format e.g. "md"
 * @property {string} contentType HTTP content type
 * @property {string} extension file extension including the dot
 * @property {(report: object) => string} render
 */

/** @type {ReportRenderer} */
export const jsonRenderer = {
  format: 'json',
  contentType: 'application/json; charset=utf-8',
  extension: '.json',
  render: (report) => `${JSON.stringify(report, null, 2)}\n`,
};

/** @type {ReportRenderer} */
export const markdownRenderer = {
  format: 'md',
  contentType: 'text/markdown; charset=utf-8',
  extension: '.md',
  render(report) {
    const lines = [
      `# Beta Reader Report: ${report.title}`,
      '',
      `Model: ${report.model.name} · Strategy: ${report.strategy} · Generated: ${report.generatedAt}`,
      '',
      '## Overview',
      '',
      `- Words: ${report.totals.words} · Chapters: ${report.totals.chapters} · Passages reviewed: ${report.totals.splits}`,
      `- Cost: ${formatUsd(report.totals.actualMicros)} (estimated ${formatUsd(report.totals.estimatedMicros)})`,
      ...scoreLines(report.overall.scores),
      '',
    ];
    if (report.overall.topIssues.length) {
      lines.push('### Top issues', '', ...report.overall.topIssues.map((i) => `- **${i.type}** (${i.severity}, ${i.chapter}): ${i.suggestion}`), '');
    }
    if (report.overall.characters.length) {
      lines.push('### Cast', '', report.overall.characters.map((c) => `${c.name} (${c.mentions})`).join(', '), '');
    }
    if (report.overall.overusedWords?.length) {
      lines.push('### Overused words', '', '| Word | Count | Per 1,000 words |', '|---|---:|---:|',
        ...report.overall.overusedWords.map((w) => `| ${w.word}${w.crutch ? ' (crutch)' : ''} | ${w.count} | ${w.perThousand} |`), '');
    }
    for (const section of report.sections ?? []) {
      lines.push(`## ${section.title}`, '');
      for (const block of section.blocks) lines.push(`### ${block.heading}`, '', ...block.items.map((item) => `- ${item}`), '');
    }
    for (const chapter of report.chapters) {
      lines.push(`## ${chapter.title}`, '', `${chapter.wordCount} words`, '', ...scoreLines(chapter.scores), '');
      chapter.summaries.forEach((summary) => lines.push(`> ${summary}`, ''));
      if (chapter.strengths.length) lines.push('**Strengths**', '', ...chapter.strengths.map((s) => `- ${s}`), '');
      if (chapter.issues.length) {
        lines.push('**Issues**', '', ...chapter.issues.map((i) => `- [${i.severity}] ${i.type}: ${i.excerpt}. ${i.suggestion}`), '');
      }
    }
    return `${lines.join('\n').trimEnd()}\n`;
  },
};

/** @type {ReportRenderer} */
export const htmlRenderer = {
  format: 'html',
  contentType: 'text/html; charset=utf-8',
  extension: '.html',
  render(report) {
    const chapters = report.chapters.map((chapter) => `
  <section class="chapter">
    <h2>${esc(chapter.title)}</h2>
    <p class="muted">${chapter.wordCount} words</p>
    ${scoreTable(chapter.scores)}
    ${chapter.summaries.map((s) => `<blockquote>${esc(s)}</blockquote>`).join('\n    ')}
    ${list('Strengths', chapter.strengths.map(esc))}
    ${list('Issues', chapter.issues.map((i) => `<span class="sev ${i.severity}">${i.severity}</span> <strong>${esc(i.type)}</strong>: ${esc(i.excerpt)}. ${esc(i.suggestion)}`))}
  </section>`).join('\n');

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(report.title)} · Beta Reader Report</title>
<style>
  body { font: 16px/1.6 Georgia, serif; max-width: 52rem; margin: 2rem auto; padding: 0 1rem; color: #222; background: #fdfbf7; }
  h1, h2, h3 { font-family: system-ui, sans-serif; } h1 { margin-bottom: 0; }
  .muted { color: #777; font-size: .9rem; } .chapter { border-top: 1px solid #ddd; padding-top: 1rem; margin-top: 2rem; }
  table { border-collapse: collapse; margin: .5rem 0; } td, th { padding: .25rem .75rem; border: 1px solid #e3ded4; text-align: left; }
  blockquote { margin: .5rem 0; padding-left: 1rem; border-left: 3px solid #c9b99a; color: #555; }
  .sev { font: 600 .75rem system-ui, sans-serif; text-transform: uppercase; padding: 0 .35rem; border-radius: 3px; }
  .sev.high { background: #f6d5d5; } .sev.medium { background: #f7e7c4; } .sev.low { background: #e3ecdf; }
</style>
</head>
<body>
  <h1>${esc(report.title)}</h1>
  <p class="muted">${esc(report.model.name)} · ${esc(report.strategy)} · ${esc(report.generatedAt)}</p>
  <h2>Overview</h2>
  <p>${report.totals.words} words · ${report.totals.chapters} chapters · ${report.totals.splits} passages reviewed ·
     cost ${formatUsd(report.totals.actualMicros)} (estimated ${formatUsd(report.totals.estimatedMicros)})</p>
  ${scoreTable(report.overall.scores)}
  ${list('Top issues', report.overall.topIssues.map((i) => `<strong>${esc(i.type)}</strong> (${i.severity}, ${esc(i.chapter)}): ${esc(i.suggestion)}`))}
  ${list('Cast', report.overall.characters.map((c) => `${esc(c.name)} (${c.mentions})`))}
  ${list('Overused words', (report.overall.overusedWords ?? []).map((w) => `${esc(w.word)}${w.crutch ? ' <span class="muted">(crutch)</span>' : ''}: ${w.count} (${w.perThousand} per 1,000 words)`))}
${(report.sections ?? []).map((section) => `  <h2>${esc(section.title)}</h2>\n  ${section.blocks.map((block) => list(esc(block.heading), block.items.map(esc))).join('\n  ')}\n`).join('')}${chapters}
</body>
</html>
`;
  },
};

/** Columns of the CSV issue export, in order. */
export const CSV_COLUMNS = ['chapter_index', 'chapter', 'type', 'severity', 'excerpt', 'suggestion'];

/**
 * One row per issue, for sorting and filtering in a spreadsheet. Fields are
 * quoted per RFC 4180, and cells that a spreadsheet would run as a formula
 * (starting with =, +, -, @) are prefixed with an apostrophe.
 *
 * @type {ReportRenderer}
 */
export const csvRenderer = {
  format: 'csv',
  contentType: 'text/csv; charset=utf-8',
  extension: '.csv',
  render(report) {
    const rows = [CSV_COLUMNS];
    for (const chapter of report.chapters) {
      for (const issue of chapter.issues) {
        rows.push([chapter.index, chapter.title, issue.type, issue.severity, issue.excerpt, issue.suggestion]);
      }
    }
    return `${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  },
};

/**
 * Plain text for terminals and e-mail: no markup, wrapped at 80 columns.
 *
 * @type {ReportRenderer}
 */
export const textRenderer = {
  format: 'txt',
  contentType: 'text/plain; charset=utf-8',
  extension: '.txt',
  render(report) {
    const out = [];
    const rule = (char) => out.push(char.repeat(Math.min(80, Math.max(20, report.title.length + 22))));
    out.push(`BETA READER REPORT: ${report.title.toUpperCase()}`);
    rule('=');
    out.push(`Model ${report.model.name} | strategy ${report.strategy} | ${report.generatedAt}`);
    out.push(`${report.totals.words} words, ${report.totals.chapters} chapters, ${report.totals.splits} passages`);
    out.push(`Cost ${formatUsd(report.totals.actualMicros)} (estimated ${formatUsd(report.totals.estimatedMicros)})`);
    if (report.overall.scores) out.push(scoreText(report.overall.scores));
    out.push('');
    if (report.overall.topIssues.length) {
      out.push('TOP ISSUES');
      report.overall.topIssues.forEach((i, n) => out.push(...wrap(`${n + 1}. ${i.type} (${i.severity}, ${i.chapter}): ${i.suggestion}`, '   ')));
      out.push('');
    }
    if (report.overall.characters.length) {
      out.push(...wrap(`CAST: ${report.overall.characters.map((c) => `${c.name} (${c.mentions})`).join(', ')}`, '      '), '');
    }
    if (report.overall.overusedWords?.length) {
      out.push(...wrap(`OVERUSED: ${report.overall.overusedWords.map((w) => `${w.word} (${w.count})`).join(', ')}`, '          '), '');
    }
    for (const section of report.sections ?? []) {
      out.push(section.title.toUpperCase());
      for (const block of section.blocks) {
        out.push(`${block.heading}:`);
        block.items.forEach((item) => out.push(...wrap(`- ${item}`, '    ', '  ')));
      }
      out.push('');
    }
    for (const chapter of report.chapters) {
      out.push(chapter.title);
      rule('-');
      out.push(`${chapter.wordCount} words`);
      if (chapter.scores) out.push(scoreText(chapter.scores));
      chapter.summaries.forEach((summary) => out.push(...wrap(summary, '  ', '  ')));
      chapter.strengths.forEach((strength) => out.push(...wrap(`+ ${strength}`, '    ')));
      chapter.issues.forEach((i) => out.push(...wrap(`! [${i.severity}] ${i.type}: ${i.excerpt}. ${i.suggestion}`, '    ')));
      out.push('');
    }
    return `${out.join('\n').trimEnd()}\n`;
  },
};

/** Renderers by format. Register new formats (e.g. PDF) here. */
export const RENDERERS = new Map([jsonRenderer, markdownRenderer, htmlRenderer, csvRenderer, textRenderer].map((r) => [r.format, r]));

/**
 * @param {string} format
 * @returns {ReportRenderer}
 * @throws {NotFoundError}
 */
export function getRenderer(format) {
  const renderer = RENDERERS.get(format);
  if (!renderer) throw new NotFoundError('Report format', format);
  return renderer;
}

/**
 * Escapes text for safe HTML output.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

function scoreLines(scores) {
  if (!scores) return [];
  return [`- Scores: pacing ${scores.pacing} · prose ${scores.prose} · dialogue ${scores.dialogue} · clarity ${scores.clarity}`];
}

function scoreTable(scores) {
  if (!scores) return '';
  const keys = Object.keys(scores);
  return `<table><tr>${keys.map((k) => `<th>${k}</th>`).join('')}</tr><tr>${keys.map((k) => `<td>${scores[k]}</td>`).join('')}</tr></table>`;
}

function list(title, items) {
  if (!items.length) return '';
  return `<h3>${title}</h3><ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`;
}

/**
 * Quotes one CSV cell.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Greedy word wrap.
 *
 * @param {string} text
 * @param {string} [indent] prefix for continuation lines
 * @param {string} [first] prefix for the first line
 * @param {number} [width]
 * @returns {string[]}
 */
export function wrap(text, indent = '', first = '', width = 80) {
  const lines = [];
  let line = first;
  let empty = true;
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    if (!empty && line.length + 1 + word.length > width) {
      lines.push(line);
      line = indent + word;
    } else {
      line = empty ? line + word : `${line} ${word}`;
    }
    empty = false;
  }
  if (!empty) lines.push(line);
  return lines;
}

function scoreText(scores) {
  return `Scores: pacing ${scores.pacing}, prose ${scores.prose}, dialogue ${scores.dialogue}, clarity ${scores.clarity}`;
}
