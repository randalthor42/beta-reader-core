/**
 * Renders a simulation result for a terminal.
 *
 * @param {{checks: object[], metrics: object, passed: boolean, runId: string|null}} result
 * @param {{title: string, lines: string[]}} [header] printed first when given
 * @returns {string}
 */
export function renderScorecard(result, header) {
  const out = header ? [header.title, ...header.lines.map((l) => `  ${l}`), ''] : [];
  const width = Math.max(...result.checks.map((c) => c.label.length));
  for (const area of [...new Set(result.checks.map((c) => c.area))]) {
    out.push(area.toUpperCase());
    for (const check of result.checks.filter((c) => c.area === area)) {
      out.push(`  ${check.status.toUpperCase().padEnd(4)}  ${check.label.padEnd(width)}  ${check.detail}`.trimEnd());
    }
  }
  const m = result.metrics;
  const count = (status) => result.checks.filter((c) => c.status === status).length;
  out.push('', 'METRICS');
  out.push(`  ${m.words} words · ${m.chapters} chapters · ${m.passages} passages · ${m.calls} calls (${m.failedCalls} failed) · ${m.inputTokens} in / ${m.outputTokens} out tokens`);
  out.push(`  cost $${m.actualUsd.toFixed(4)} of $${m.estimatedUsd.toFixed(4)} estimated · run ${seconds(m.runMs)} · total ${seconds(m.totalMs)}${m.maxCallsInFlight ? ` · up to ${m.maxCallsInFlight} call${m.maxCallsInFlight === 1 ? '' : 's'} at once` : ''}`);
  if (m.entityRecall !== undefined) out.push(`  map: entity recall ${percent(m.entityRecall)} · precision ${percent(m.entityPrecision)} · exact presence ${percent(m.presenceExact)} · ${m.deltaWarnings} parse warnings`);
  out.push('', `RESULT: ${result.passed ? 'PASS' : 'FAIL'} · ${count('pass')} passed, ${count('fail')} failed, ${count('info')} info${result.runId ? ` · ${result.runId}` : ''}`);
  return `${out.join('\n')}\n`;
}

/**
 * One story of a several-story simulation: what it was, one line of
 * results, and every check that did not pass.
 *
 * @param {{number: number, label: string}} entry
 * @param {string} description
 * @param {{checks: object[], metrics: object, passed: boolean, runId: string|null}} result
 * @returns {string}
 */
export function renderStoryLine(entry, description, result) {
  const m = result.metrics;
  const count = (status) => result.checks.filter((c) => c.status === status).length;
  const facts = [
    `${count('pass')} passed, ${count('fail')} failed${count('info') ? `, ${count('info')} info` : ''}`,
    `${m.passages} passages · ${m.calls} calls`,
    `$${m.actualUsd.toFixed(4)} of $${m.estimatedUsd.toFixed(4)}`,
    `run ${seconds(m.runMs)}`,
    ...(m.maxCallsInFlight ? [`up to ${m.maxCallsInFlight} call${m.maxCallsInFlight === 1 ? '' : 's'} at once`] : []),
    ...(m.entityRecall !== undefined ? [`map recall ${percent(m.entityRecall)}, precision ${percent(m.entityPrecision)}`] : []),
  ];
  const out = [`STORY ${entry.number}  ${description} · ${entry.label}`, `  ${result.passed ? 'PASS' : 'FAIL'}  ${facts.join(' · ')}`];
  for (const check of result.checks.filter((c) => c.status !== 'pass')) {
    out.push(`  ${check.status.toUpperCase().padEnd(4)}  ${check.area} · ${check.label}  ${check.detail}`.trimEnd());
  }
  return `${out.join('\n')}\n`;
}

/**
 * The closing lines of a several-story simulation.
 *
 * @param {{checks: object[], metrics: object, passed: boolean}[]} results
 * @returns {string}
 */
export function renderTotals(results) {
  const all = results.flatMap((r) => r.checks);
  const count = (status) => all.filter((c) => c.status === status).length;
  const sum = (key) => results.reduce((total, r) => total + (r.metrics[key] ?? 0), 0);
  const storiesPassed = results.filter((r) => r.passed).length;
  return [
    '',
    'TOTALS',
    `  ${sum('words')} words · ${sum('passages')} passages · ${sum('calls')} calls (${sum('failedCalls')} failed) · cost $${sum('actualUsd').toFixed(4)} of $${sum('estimatedUsd').toFixed(4)} estimated · runs ${seconds(sum('runMs'))}`,
    '',
    `RESULT: ${storiesPassed === results.length ? 'PASS' : 'FAIL'} · ${storiesPassed}/${results.length} stories passed · ${count('pass')} checks passed, ${count('fail')} failed, ${count('info')} info`,
    '',
  ].join('\n');
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(2)} s`;
}

function percent(x) {
  return `${Math.round(x * 100)}%`;
}
