import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConflictError, NotFoundError } from '../src/shared/errors.js';

/**
 * Behaviour every store backend must satisfy. Call it from a *.test.js file
 * with a factory that returns a fresh, empty store.
 *
 * @param {string} name backend name for test titles
 * @param {() => object} createStore
 */
export function runStoreContract(name, createStore) {
  describe(`store contract: ${name}`, () => {
    it('generates prefixed sequential ids', () => {
      const store = createStore();
      assert.equal(store.insert('runs', { status: 'queued' }).id, 'run_0001');
      assert.equal(store.insert('runs', { status: 'queued' }).id, 'run_0002');
      assert.equal(store.insert('budgets', { id: 'mock', remaining: 1 }).id, 'mock');
    });

    it('returns copies so callers cannot mutate stored rows', () => {
      const store = createStore();
      const row = store.insert('runs', { status: 'queued', nested: { a: 1 } });
      row.status = 'hacked';
      row.nested.a = 2;
      assert.deepEqual(store.get('runs', row.id), { id: row.id, status: 'queued', nested: { a: 1 } });
    });

    it('finds by field equality in insertion order', () => {
      const store = createStore();
      store.insert('jobs', { runId: 'a', n: 1 });
      store.insert('jobs', { runId: 'b', n: 2 });
      store.insert('jobs', { runId: 'a', n: 3 });
      assert.deepEqual(store.find('jobs', { runId: 'a' }).map((j) => j.n), [1, 3]);
      assert.equal(store.findOne('jobs', { runId: 'zzz' }), null);
      assert.equal(store.find('jobs').length, 3);
    });

    it('updates by shallow merge and keeps the id', () => {
      const store = createStore();
      const { id } = store.insert('runs', { status: 'queued', cost: 0 });
      const updated = store.update('runs', id, { status: 'running', id: 'other' });
      assert.deepEqual(updated, { id, status: 'running', cost: 0 });
    });

    it('reports missing rows', () => {
      const store = createStore();
      assert.equal(store.get('runs', 'nope'), null);
      assert.throws(() => store.require('runs', 'nope'), NotFoundError);
      assert.throws(() => store.update('runs', 'nope', {}), NotFoundError);
      assert.equal(store.remove('runs', 'nope'), false);
    });

    it('rejects duplicate ids', () => {
      const store = createStore();
      store.insert('budgets', { id: 'mock', remaining: 1 });
      assert.throws(() => store.insert('budgets', { id: 'mock', remaining: 2 }), ConflictError);
    });

    it('rolls back every write when a transaction throws', () => {
      const store = createStore();
      const { id } = store.insert('budgets', { id: 'mock', remaining: 100 });
      assert.throws(() => store.transaction((tx) => {
        tx.update('budgets', id, { remaining: 50 });
        tx.insert('reservations', { amount: 50 });
        throw new Error('boom');
      }), /boom/);
      assert.equal(store.get('budgets', id).remaining, 100);
      assert.equal(store.find('reservations').length, 0);
    });

    it('commits nested transactions with the outer one', () => {
      const store = createStore();
      const result = store.transaction((tx) => tx.transaction((inner) => inner.insert('runs', { status: 'queued' })));
      assert.equal(store.get('runs', result.id).status, 'queued');
    });
  });
}
