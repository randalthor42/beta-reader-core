import { BudgetError, ConflictError, ValidationError } from '../shared/errors.js';

/** Default reservation lifetime: 30 minutes. */
export const DEFAULT_RESERVATION_TTL_MS = 30 * 60 * 1000;

/**
 * Tracks provider budgets and reservations.
 *
 * Every method is synchronous on purpose: a check and the write that depends
 * on it happen with no `await` in between, so concurrent requests in the same
 * process cannot both spend the same money.
 */
export class BudgetGuard {
  /**
   * @param {{store: import('../storage/memoryStore.js').MemoryStore, clock: import('../shared/runtime.js').Clock, logger: import('../shared/runtime.js').Logger, ttlMs?: number}} deps
   */
  constructor({ store, clock, logger, ttlMs = DEFAULT_RESERVATION_TTL_MS }) {
    this.store = store;
    this.clock = clock;
    this.logger = logger;
    this.ttlMs = ttlMs;
  }

  /**
   * Creates the budget row for a provider if it does not exist yet.
   *
   * @param {string} providerKey
   * @param {number} micros starting budget
   * @returns {object} budget record
   */
  ensureBudget(providerKey, micros) {
    return this.store.get('budgets', providerKey)
      ?? this.store.insert('budgets', { id: providerKey, providerKey, remaining: micros, updatedAt: this.clock.now() });
  }

  /**
   * @param {string} providerKey
   * @returns {{providerKey: string, remaining: number, held: number, available: number}}
   */
  getBalance(providerKey) {
    const budget = this.store.require('budgets', providerKey);
    const held = this.store.find('reservations', { providerKey, status: 'held' })
      .reduce((sum, r) => sum + Math.max(0, r.amount - r.spent), 0);
    return { providerKey, remaining: budget.remaining, held, available: Math.max(0, budget.remaining - held) };
  }

  /**
   * Balance plus reservation and spending figures for reporting.
   *
   * @param {string} providerKey
   * @returns {{providerKey: string, remaining: number, held: number, available: number, heldReservations: number, spent: number, reservations: number}}
   */
  getSummary(providerKey) {
    const balance = this.getBalance(providerKey);
    const reservations = this.store.find('reservations', { providerKey });
    return {
      ...balance,
      heldReservations: reservations.filter((r) => r.status === 'held').length,
      spent: reservations.reduce((sum, r) => sum + r.spent, 0),
      reservations: reservations.length,
    };
  }

  /**
   * Holds money for upcoming work.
   *
   * @param {string} providerKey
   * @param {number} amount micro-dollars, non-negative integer
   * @param {{runId?: string, ttlMs?: number}} [options]
   * @returns {object} reservation record
   * @throws {BudgetError} when the available balance is too small
   */
  reserve(providerKey, amount, { runId = null, ttlMs = this.ttlMs } = {}) {
    if (!Number.isInteger(amount) || amount < 0) throw new ValidationError(`Invalid reservation amount: ${amount}`);
    return this.store.transaction((store) => {
      const { available } = this.getBalance(providerKey);
      if (amount > available) {
        this.logger.warn('budget.insufficient', { providerKey, runId, requested: amount, available });
        throw new BudgetError(`Provider ${providerKey} cannot cover this request`, { providerKey, requested: amount, available });
      }
      const now = this.clock.now();
      const reservation = store.insert('reservations', {
        providerKey, runId, amount, spent: 0, status: 'held', createdAt: now, expiresAt: now + ttlMs, closedAt: null,
      });
      this.logger.info('budget.reserved', { reservationId: reservation.id, providerKey, runId, amount, availableAfter: available - amount });
      return reservation;
    });
  }

  /**
   * Spends money against a held reservation and lowers the provider budget.
   *
   * @param {string} reservationId
   * @param {number} micros
   * @returns {object} updated reservation
   * @throws {ConflictError} when the reservation is not held
   */
  charge(reservationId, micros) {
    return this.store.transaction((store) => {
      const reservation = store.require('reservations', reservationId);
      if (reservation.status !== 'held') {
        throw new ConflictError(`Reservation ${reservationId} is ${reservation.status}`, { reservationId });
      }
      const budget = store.require('budgets', reservation.providerKey);
      store.update('budgets', budget.id, { remaining: budget.remaining - micros, updatedAt: this.clock.now() });
      const spent = reservation.spent + micros;
      this.logger.debug('budget.charged', { reservationId, providerKey: reservation.providerKey, micros, spent, remaining: budget.remaining - micros });
      if (spent > reservation.amount) {
        this.logger.warn('budget.overrun', { reservationId, amount: reservation.amount, spent });
      }
      return store.update('reservations', reservationId, { spent });
    });
  }

  /**
   * Closes a reservation and frees whatever was not spent. Safe to call twice.
   *
   * @param {string} reservationId
   * @returns {number} micro-dollars returned to the available balance
   */
  release(reservationId) {
    const reservation = this.store.require('reservations', reservationId);
    if (reservation.status !== 'held') return 0;
    this.store.update('reservations', reservationId, { status: 'released', closedAt: this.clock.now() });
    const freed = Math.max(0, reservation.amount - reservation.spent);
    this.logger.info('budget.released', { reservationId, freed, spent: reservation.spent });
    return freed;
  }
}
