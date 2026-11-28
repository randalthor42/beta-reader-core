import { ValidationError } from './errors.js';

/** Number of micro-dollars in one US dollar. All money is stored as integer micros. */
export const MICROS_PER_USD = 1_000_000;

/**
 * Converts a dollar amount such as "12.50" into integer micro-dollars.
 *
 * @param {string|number} value dollar amount with at most 6 decimals
 * @returns {number} integer micro-dollars
 * @throws {ValidationError} when the value is not a non-negative decimal
 */
export function usdToMicros(value) {
  const text = String(value).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(text)) {
    throw new ValidationError(`Invalid USD amount: ${value}`);
  }
  const [whole, fraction = ''] = text.split('.');
  return Number(whole) * MICROS_PER_USD + Number(fraction.padEnd(6, '0'));
}

/**
 * Formats micro-dollars for display.
 *
 * @param {number} micros integer micro-dollars
 * @param {number} [decimals=4] decimals to show
 * @returns {string} e.g. "$0.0123"
 */
export function formatUsd(micros, decimals = 4) {
  const sign = micros < 0 ? '-' : '';
  return `${sign}$${(Math.abs(micros) / MICROS_PER_USD).toFixed(decimals)}`;
}

/**
 * Cost of a token count at a per-million-token price, rounded up to a whole micro.
 *
 * @param {number} tokens token count
 * @param {number} microsPerMillionTokens price in micros per 1M tokens
 * @returns {number} integer micro-dollars
 */
export function costForTokens(tokens, microsPerMillionTokens) {
  if (tokens <= 0) return 0;
  return Math.ceil((tokens * microsPerMillionTokens) / 1_000_000);
}
