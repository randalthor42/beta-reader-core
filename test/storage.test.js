import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { createStore } from '../src/storage/createStore.js';
import { JsonFileStore } from '../src/storage/jsonFileStore.js';
import { MemoryStore } from '../src/storage/memoryStore.js';
import { ValidationError } from '../src/shared/errors.js';
import { runStoreContract } from './storageContract.js';

const dir = mkdtempSync(join(tmpdir(), 'beta-reader-store-'));
let counter = 0;
after(() => rmSync(dir, { recursive: true, force: true }));

runStoreContract('memory', () => new MemoryStore());
runStoreContract('json file', () => new JsonFileStore(join(dir, `store-${++counter}.json`)));

describe('JsonFileStore persistence', () => {
  it('reloads rows and id counters from disk', () => {
    const path = join(dir, 'persist.json');
    const first = new JsonFileStore(path);
    first.insert('runs', { status: 'queued' });
    const second = new JsonFileStore(path);
    assert.equal(second.get('runs', 'run_0001').status, 'queued');
    assert.equal(second.insert('runs', { status: 'queued' }).id, 'run_0002');
  });

  it('does not persist rolled-back transactions', () => {
    const path = join(dir, 'rollback.json');
    const store = new JsonFileStore(path);
    assert.throws(() => store.transaction((tx) => {
      tx.insert('runs', { status: 'queued' });
      throw new Error('fail');
    }));
    assert.equal(new JsonFileStore(path).find('runs').length, 0);
  });
});

describe('JsonFileStore with module collections', () => {
  it('keeps the rows of a collection nobody defines, and serves them again once it is defined', () => {
    const path = join(dir, 'modules.json');
    const withModule = new JsonFileStore(path);
    withModule.defineCollection('notes', 'note');
    withModule.insert('notes', { text: 'remember me' });

    const withoutModule = new JsonFileStore(path);
    assert.throws(() => withoutModule.find('notes'), /Unknown collection/);
    withoutModule.insert('runs', { status: 'queued' });

    const again = new JsonFileStore(path);
    again.defineCollection('notes', 'note');
    assert.deepEqual(again.find('notes').map((n) => n.text), ['remember me']);
    assert.equal(again.insert('notes', { text: 'next' }).id, 'note_0002', 'the id counter survived too');
    assert.equal(again.find('runs').length, 1);
  });
});

describe('createStore', () => {
  it('selects a backend by location', () => {
    assert.ok(createStore() instanceof MemoryStore);
    assert.ok(createStore(join(dir, 'x.json')) instanceof JsonFileStore);
    assert.throws(() => createStore(join(dir, 'x.sqlite')), ValidationError);
  });
});
