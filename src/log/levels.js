/** Log levels, from least to most severe. A channel records the levels it lists. */
export const LEVELS = Object.freeze(['debug', 'info', 'success', 'warn', 'danger']);

/** How each level is written in text logs. */
export const LEVEL_LABELS = Object.freeze({ debug: 'DEBUG', info: 'INFO', success: 'SUCCESS', warn: 'WARN', danger: 'DANGER' });

/** Methods every logger has besides the levels: `error` is an alias of `danger`. */
export const ALIASES = Object.freeze({ error: 'danger' });
