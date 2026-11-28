/**
 * Base class for every expected, handled application failure.
 */
export class AppError extends Error {
  /**
   * @param {string} code machine-readable error code
   * @param {string} message human-readable message
   * @param {object} [details] extra context for logs and API responses
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.details = details;
  }
}

/** Input failed validation. */
export class ValidationError extends AppError {
  /**
   * @param {string} message
   * @param {object} [details]
   */
  constructor(message, details) {
    super('VALIDATION_ERROR', message, details);
  }
}

/** A requested entity does not exist. */
export class NotFoundError extends AppError {
  /**
   * @param {string} entity entity name, e.g. "Run"
   * @param {string} id the missing id
   */
  constructor(entity, id) {
    super('NOT_FOUND', `${entity} not found: ${id}`, { entity, id });
  }
}

/** The operation conflicts with the current state. */
export class ConflictError extends AppError {
  /**
   * @param {string} message
   * @param {object} [details]
   */
  constructor(message, details) {
    super('CONFLICT', message, details);
  }
}

/** A provider budget cannot cover the requested amount. */
export class BudgetError extends AppError {
  /**
   * @param {string} message
   * @param {object} [details]
   */
  constructor(message, details) {
    super('BUDGET_EXCEEDED', message, details);
  }
}

/** An AI provider call failed. */
export class ProviderError extends AppError {
  /**
   * @param {string} kind failure kind, e.g. "rate_limit", "timeout", "malformed_response"
   * @param {string} message
   * @param {{retryable?: boolean, usage?: {inputTokens: number, outputTokens: number}|null}} [options]
   */
  constructor(kind, message, { retryable = false, usage = null } = {}) {
    super('PROVIDER_ERROR', message, { kind });
    this.kind = kind;
    this.retryable = retryable;
    this.usage = usage;
  }
}
