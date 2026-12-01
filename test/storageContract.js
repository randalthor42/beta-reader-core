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

    it('lets modules define their own collections', () => {
      const store = createStore();
      assert.throws(() => store.insert('notes', { text: 'x' }), /Unknown collection: notes/);
      store.defineCollection('notes', 'note');
      store.defineCollection('notes', 'note');
      assert.equal(store.insert('notes', { text: 'x' }).id, 'note_0001');
      assert.deepEqual(store.find('notes').map((n) => n.text), ['x']);
      assert.throws(() => store.defineCollection('notes', 'nte'), ConflictError);
      assert.throws(() => store.defineCollection('others', 'run'), /Prefix run is already used by runs/);
    });

    it('rolls back writes to module collections too', () => {
      const store = createStore();
      store.defineCollection('notes', 'note');
      store.insert('notes', { text: 'kept' });
      assert.throws(() => store.transaction((tx) => {
        tx.insert('notes', { text: 'lost' });
        throw new Error('boom');
      }), /boom/);
      assert.deepEqual(store.find('notes').map((n) => n.text), ['kept']);
    });

    it('rolls back removals, updates, id counters and a failing nested transaction', () => {
      const store = createStore();
      const a = store.insert('runs', { status: 'queued' });
      const b = store.insert('runs', { status: 'queued' });
      assert.throws(() => store.transaction((tx) => {
        tx.remove('runs', a.id);
        tx.update('runs', b.id, { status: 'running' });
        tx.insert('runs', { status: 'queued' });
        tx.transaction((inner) => {
          inner.insert('jobs', { runId: b.id });
          throw new Error('inner boom');
        });
      }), /inner boom/);
      assert.deepEqual(store.find('runs').map((r) => [r.id, r.status]), [[a.id, 'queued'], [b.id, 'queued']]);
      assert.equal(store.find('jobs').length, 0);
      assert.equal(store.insert('runs', { status: 'queued' }).id, 'run_0003', 'ids continue as if the transaction never ran');
    });

    it('commits nested transactions with the outer one', () => {
      const store = createStore();
      const result = store.transaction((tx) => tx.transaction((inner) => inner.insert('runs', { status: 'queued' })));
      assert.equal(store.get('runs', result.id).status, 'queued');
    });
  });
}
