/**
 * The legend a model reads before a map: generated from the schema, so a new
 * kind, field or score key explains itself without a prompt change.
 *
 * @param {object} schema compiled schema
 * @returns {string}
 */
export function buildLegend(schema) {
  const kinds = schema.kinds.map((k) => `${k.prefix}=${k.label}`).join(' ');
  const fieldLines = [];
  for (const kind of schema.kinds) {
    for (const name of kind.fields) {
      const line = schema.fields[name].legend;
      if (line && !fieldLines.includes(line)) fieldLines.push(line);
    }
  }
  return [schema.legend.intro, schema.legend.ids.replace('{kinds}', kinds), ...fieldLines, ...schema.legend.sections].join('\n');
}
