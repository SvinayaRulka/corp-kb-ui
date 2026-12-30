import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONFIG_STORAGE_KEY,
  DB_NAME,
  DEFAULT_CONFIG,
  KbStorage,
  STORES,
  createMemoryLocalStorage,
  createStorage,
  graphCacheNeedsInvalidation,
} from '../js/storage.js';

function makeStorage(initialLocal = {}) {
  const localStorage = createMemoryLocalStorage(initialLocal);
  const storage = new KbStorage({ localStorage, indexedDB: null });
  return { storage, localStorage };
}

const graphV1 = {
  schema_version: 1,
  generated_at: '2026-12-30T09:00:00Z',
  nodes: [{ id: 'a', title: 'Заметка A' }],
  edges: [],
  backlinks: {},
};

const graphV2 = {
  schema_version: 1,
  generated_at: '2026-12-30T10:00:00Z',
  nodes: [{ id: 'a', title: 'Заметка A' }, { id: 'b', title: 'Заметка B' }],
  edges: [],
  backlinks: {},
};

function cloneValue(value) {
  return structuredClone(value);
}

function createFakeStoreHandle(store, tx) {
  const makeRequest = () => ({
    result: undefined,
    error: null,
    onsuccess: null,
    onerror: null,
  });
  const enqueue = (request, operation) => {
    if (tx) tx._pending += 1;
    queueMicrotask(() => {
      try {
        request.result = operation();
        request.onsuccess?.();
        if (tx) tx._finishRequest();
      } catch (error) {
        request.error = error;
        request.onerror?.();
        if (tx) {
          tx._pending -= 1;
          tx._fail(error);
        }
      }
    });
    return request;
  };
  const resolveKey = (record) => {
    const key = store.keyPath ? record[store.keyPath] : undefined;
    return key === undefined || key === null ? null : key;
  };
  return {
    get(key) {
      const request = makeRequest();
      return enqueue(request, () => {
        const value = store.data.get(key);
        return value === undefined ? undefined : cloneValue(value);
      });
    },
    getAll() {
      const request = makeRequest();
      return enqueue(request, () => [...store.data.values()].map((value) => cloneValue(value)));
    },
    put(value) {
      const request = makeRequest();
      return enqueue(request, () => {
        const record = cloneValue(value);
        let key = resolveKey(record);
        if (key === null && store.autoIncrement) {
          key = store.nextId;
          record[store.keyPath] = key;
        }
        if (key === null) throw new Error('Missing key');
        if (store.autoIncrement) store.nextId = Math.max(store.nextId, Number(key) + 1);
        store.data.set(key, record);
        return key;
      });
    },
    add(value) {
      const request = makeRequest();
      return enqueue(request, () => {
        const record = cloneValue(value);
        let key = resolveKey(record);
        if (key === null) {
          if (!store.autoIncrement) throw new Error('Missing key');
          key = store.nextId;
          record[store.keyPath] = key;
        }
        if (store.autoIncrement) store.nextId = Math.max(store.nextId, Number(key) + 1);
        if (store.data.has(key)) throw new Error('ConstraintError: key already exists');
        store.data.set(key, record);
        return key;
      });
    },
    delete(key) {
      const request = makeRequest();
      return enqueue(request, () => {
        store.data.delete(key);
        return undefined;
      });
    },
    clear() {
      const request = makeRequest();
      return enqueue(request, () => {
        store.data.clear();
        return undefined;
      });
    },
  };
}

function createFakeDatabase(record) {
  const db = {
    closed: false,
    version: record.version,
    onversionchange: null,
    objectStoreNames: {
      contains(name) {
        return record.stores.has(name);
      },
      get length() {
        return record.stores.size;
      },
    },
    createObjectStore(name, options = {}) {
      if (record.stores.has(name)) throw new Error(`Object store already exists: ${name}`);
      const store = {
        keyPath: options.keyPath ?? null,
        autoIncrement: Boolean(options.autoIncrement),
        nextId: 1,
        data: new Map(),
      };
      record.stores.set(name, store);
      return createFakeStoreHandle(store, null);
    },
    transaction(storeNames, mode = 'readonly') {
      if (db.closed) throw new Error('Database is closed');
      const names = typeof storeNames === 'string' ? [storeNames] : [...storeNames];
      for (const name of names) {
        if (!record.stores.has(name)) throw new Error(`Unknown object store: ${name}`);
      }
      const transaction = {
        mode,
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
        _pending: 0,
        _failed: false,
        _completed: false,
        objectStore(name) {
          if (!names.includes(name)) throw new Error(`Store ${name} is not in transaction`);
          return createFakeStoreHandle(record.stores.get(name), transaction);
        },
        _finishRequest() {
          transaction._pending -= 1;
          if (transaction._pending === 0 && !transaction._failed && !transaction._completed) {
            transaction._completed = true;
            queueMicrotask(() => transaction.oncomplete?.());
          }
        },
        _fail(error) {
          transaction._failed = true;
          transaction.error = error;
          transaction.onerror?.();
          transaction.onabort?.();
        },
      };
      return transaction;
    },
    close() {
      db.closed = true;
    },
    simulateVersionChange() {
      db.onversionchange?.({
        type: 'versionchange',
        oldVersion: db.version,
        newVersion: db.version + 1,
      });
    },
  };
  return db;
}

function createFakeIndexedDB() {
  const databases = new Map();
  const factory = {
    openCount: 0,
    upgradeCount: 0,
    lastDb: null,
    failMode: null,
    open(name, version = 1) {
      factory.openCount += 1;
      if (factory.failMode === 'throw') {
        factory.failMode = null;
        throw new Error('open threw');
      }
      const mode = factory.failMode;
      if (mode === 'error' || mode === 'blocked') factory.failMode = null;
      const request = {
        result: null,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
      };
      queueMicrotask(() => {
        if (mode === 'error') {
          request.error = new Error('open failed');
          request.onerror?.();
          return;
        }
        if (mode === 'blocked') {
          request.onblocked?.();
          return;
        }
        let record = databases.get(name);
        let needsUpgrade = false;
        if (!record) {
          record = { version: 0, stores: new Map() };
          databases.set(name, record);
          needsUpgrade = true;
        } else if (record.version < version) {
          needsUpgrade = true;
        }
        const db = createFakeDatabase(record);
        request.result = db;
        factory.lastDb = db;
        if (needsUpgrade) {
          request.onupgradeneeded?.({ oldVersion: record.version, newVersion: version });
          record.version = version;
          factory.upgradeCount += 1;
        }
        request.onsuccess?.();
      });
      return request;
    },
    inspect(name) {
      const record = databases.get(name);
      if (!record) return null;
      return {
        version: record.version,
        stores: Object.fromEntries(
          [...record.stores.entries()].map(([storeName, store]) => [
            storeName,
            {
              keyPath: store.keyPath,
              autoIncrement: store.autoIncrement,
              size: store.data.size,
            },
          ]),
        ),
      };
    },
  };
  return factory;
}

test('storage: constants and memory localStorage helper', () => {
  assert.equal(DB_NAME, 'corp-kb-ui-db');
  assert.equal(CONFIG_STORAGE_KEY, 'corp_kb_config_v1');
  assert.deepEqual([...STORES], ['meta', 'notes', 'outbox']);
  assert.equal(DEFAULT_CONFIG.owner, 'SvinayaRulka');
  assert.equal(DEFAULT_CONFIG.repo, 'corp-kb');
  assert.equal(DEFAULT_CONFIG.branch, 'main');

  const local = createMemoryLocalStorage({ a: '1' });
  assert.equal(local.getItem('a'), '1');
  assert.equal(local.getItem('missing'), null);
  local.setItem('b', '2');
  assert.equal(local.length, 2);
  assert.equal(local.key(0), 'a');
  local.removeItem('a');
  assert.equal(local.getItem('a'), null);
  local.clear();
  assert.equal(local.length, 0);
});

test('storage: config save/get/defaults/clear', () => {
  const { storage, localStorage } = makeStorage();
  assert.equal(storage.kind, 'memory');
  assert.equal(storage.getConfig(), null);

  const saved = storage.saveConfig({
    owner: '  SvinayaRulka ',
    repo: ' corp-kb ',
    branch: ' main ',
    token: '  test-token  ',
  });
  assert.deepEqual(saved, {
    owner: 'SvinayaRulka',
    repo: 'corp-kb',
    branch: 'main',
    token: 'test-token',
  });
  assert.deepEqual(storage.getConfig(), saved);

  localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify({ token: 't' }));
  assert.deepEqual(storage.getConfig(), {
    owner: 'SvinayaRulka',
    repo: 'corp-kb',
    branch: 'main',
    token: 't',
  });

  localStorage.setItem(CONFIG_STORAGE_KEY, '{broken json');
  assert.equal(storage.getConfig(), null);
  localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify({ token: '   ' }));
  assert.equal(storage.getConfig(), null);

  assert.throws(() => storage.saveConfig({ owner: 'x', repo: 'y', branch: 'main', token: ' ' }), /PAT/);
  storage.clearConfig();
  assert.equal(storage.getConfig(), null);

  const fallback = new KbStorage({ localStorage: null, indexedDB: null });
  fallback.saveConfig({ token: 'only-token' });
  assert.equal(fallback.getConfig().token, 'only-token');
});

test('storage: graph cache and note cache invalidation on generated_at/sha change', async () => {
  const { storage } = makeStorage();
  assert.equal(await storage.getCachedGraph(), null);

  const first = await storage.saveGraph(graphV1, 'sha-1');
  assert.equal(first.invalidated, false);
  const cached = await storage.getCachedGraph();
  assert.equal(cached.sha, 'sha-1');
  assert.deepEqual(cached.graph, graphV1);
  assert.ok(cached.savedAt);

  const note = await storage.cacheNote({
    id: 'a',
    path: 'notes/a.md',
    sha: 'note-sha-1',
    content: '# A\n\nТекст',
  });
  assert.equal(note.path, 'notes/a.md');
  assert.equal((await storage.listCachedNotes()).length, 1);
  assert.equal((await storage.getCachedNote('a')).content, '# A\n\nТекст');
  assert.equal((await storage.getCachedNote('notes/a.md')).sha, 'note-sha-1');
  assert.equal(await storage.getCachedNote('notes/missing.md'), null);
  assert.equal(storage.normalizeNotePath('a'), 'notes/a.md');
  assert.equal(storage.normalizeNotePath('a.md'), 'notes/a.md');
  assert.equal(storage.normalizeNotePath('notes/a.md'), 'notes/a.md');

  const same = await storage.saveGraph(graphV1, 'sha-1');
  assert.equal(same.invalidated, false);
  assert.equal((await storage.listCachedNotes()).length, 1);

  const generatedChanged = await storage.saveGraph(graphV2, 'sha-1');
  assert.equal(generatedChanged.invalidated, true);
  assert.deepEqual((await storage.getCachedGraph()).graph, graphV2);
  assert.equal((await storage.listCachedNotes()).length, 0);
  assert.equal(await storage.getCachedNote('notes/a.md'), null);

  await storage.cacheNote({ id: 'a', path: 'notes/a.md', sha: 'note-sha-2', content: 'A2' });
  const shaChanged = await storage.saveGraph(graphV2, 'sha-2');
  assert.equal(shaChanged.invalidated, true);
  assert.equal((await storage.listCachedNotes()).length, 0);

  await storage.cacheNote({ id: 'a', path: 'notes/a.md', sha: 'note-sha-3', content: 'A3' });
  await storage.removeCachedNote('a');
  assert.equal(await storage.getCachedNote('notes/a.md'), null);

  await storage.cacheNote({ id: 'b', path: 'notes/b.md', sha: 's', content: 'B' });
  await storage.cacheNote({ id: 'c', path: 'notes/c.md', sha: 's', content: 'C' });
  await storage.clearNotesCache();
  assert.deepEqual(await storage.listCachedNotes(), []);

  await assert.rejects(() => storage.saveGraph({ nodes: 'nope' }, 'sha-x'), /Некорректный graph\.json/);
  await assert.rejects(() => storage.cacheNote({ content: 'x' }), /Не указан путь/);

  assert.equal(graphCacheNeedsInvalidation(null, { graph: graphV1, sha: 'a' }), false);
  assert.equal(graphCacheNeedsInvalidation({ graph: graphV1, sha: 'a' }, { graph: graphV1, sha: 'a' }), false);
  assert.equal(graphCacheNeedsInvalidation({ graph: graphV1, sha: 'a' }, { graph: graphV2, sha: 'a' }), true);
  assert.equal(graphCacheNeedsInvalidation({ graph: graphV1, sha: 'a' }, { graph: graphV1, sha: 'b' }), true);
});

test('storage: deleteCachedNote removes only the target path and ignores empty path in MemoryBackend', async () => {
  const { storage } = makeStorage();
  await storage.cacheNote({ id: 'a', path: 'notes/a.md', sha: 'sa', content: 'A' });
  await storage.cacheNote({ id: 'b', path: 'notes/b.md', sha: 'sb', content: 'B' });

  await storage.deleteCachedNote('');
  await storage.deleteCachedNote('   ');
  await storage.deleteCachedNote(null);
  await storage.deleteCachedNote(undefined);
  assert.equal((await storage.listCachedNotes()).length, 2);
  assert.equal((await storage.getCachedNote('notes/a.md')).sha, 'sa');
  assert.equal((await storage.getCachedNote('notes/b.md')).sha, 'sb');

  await storage.deleteCachedNote('notes/missing.md');
  assert.equal((await storage.listCachedNotes()).length, 2);

  await storage.deleteCachedNote('a');
  assert.equal(await storage.getCachedNote('notes/a.md'), null);
  assert.equal(await storage.getCachedNote('a'), null);
  assert.equal((await storage.getCachedNote('notes/b.md')).sha, 'sb');
  assert.deepEqual((await storage.listCachedNotes()).map((note) => note.path), ['notes/b.md']);

  await storage.deleteCachedNote('notes/b.md');
  assert.deepEqual(await storage.listCachedNotes(), []);
});

test('storage: IdbBackend deleteCachedNote removes only the target path and ignores empty path', async () => {
  const indexedDB = createFakeIndexedDB();
  const storage = new KbStorage({ localStorage: createMemoryLocalStorage(), indexedDB });
  await storage.cacheNote({ id: 'a', path: 'notes/a.md', sha: 'sa', content: 'A' });
  await storage.cacheNote({ id: 'b', path: 'notes/b.md', sha: 'sb', content: 'B' });
  assert.equal(indexedDB.inspect(DB_NAME).stores.notes.size, 2);

  await storage.deleteCachedNote('');
  await storage.deleteCachedNote('   ');
  await storage.deleteCachedNote(null);
  await storage.deleteCachedNote(undefined);
  assert.equal(indexedDB.inspect(DB_NAME).stores.notes.size, 2);

  await storage.deleteCachedNote('notes/missing.md');
  assert.equal(indexedDB.inspect(DB_NAME).stores.notes.size, 2);

  await storage.deleteCachedNote('a');
  assert.equal(await storage.getCachedNote('notes/a.md'), null);
  assert.equal(await storage.getCachedNote('a'), null);
  assert.equal((await storage.getCachedNote('notes/b.md')).sha, 'sb');
  assert.equal(indexedDB.inspect(DB_NAME).stores.notes.size, 1);

  await storage.deleteCachedNote('notes/b.md');
  assert.deepEqual(await storage.listCachedNotes(), []);
  assert.equal(indexedDB.inspect(DB_NAME).stores.notes.size, 0);
});

test('storage: outbox enqueue/list/remove/update keeps FIFO ids', async () => {
  const { storage } = makeStorage();
  assert.equal(await storage.countOutbox(), 0);
  assert.deepEqual(await storage.listOutbox(), []);

  const first = await storage.enqueueOutbox({ filename: 'a.md', content: 'A' });
  const second = await storage.enqueueOutbox({ filename: 'b.md', content: 'B', createdAt: '2026-12-30T00:00:00Z' });
  assert.equal(first.id, 1);
  assert.equal(second.id, 2);
  assert.equal(first.attempts, 0);
  assert.equal(second.createdAt, '2026-12-30T00:00:00Z');
  assert.equal(await storage.countOutbox(), 2);
  assert.deepEqual((await storage.listOutbox()).map((item) => item.filename), ['a.md', 'b.md']);

  const updated = await storage.updateOutbox(1, { attempts: 2, lastError: 'boom' });
  assert.equal(updated.attempts, 2);
  assert.equal(updated.lastError, 'boom');
  assert.equal(await storage.updateOutbox(999, { attempts: 1 }), null);

  await storage.removeOutbox(1);
  assert.deepEqual((await storage.listOutbox()).map((item) => item.filename), ['b.md']);
  await assert.rejects(() => storage.enqueueOutbox({ filename: '', content: 'x' }), /Некорректная запись/);
  await assert.rejects(() => storage.enqueueOutbox({ filename: 'a.md' }), /Некорректная запись/);
});

test('storage: outbox flush sends FIFO and removes successful items', async () => {
  const { storage } = makeStorage();
  await storage.enqueueOutbox({ filename: 'a.md', content: 'A' });
  await storage.enqueueOutbox({ filename: 'b.md', content: 'B' });
  const sentNames = [];
  const result = await storage.flushOutbox(async (item) => {
    sentNames.push(item.filename);
  });
  assert.deepEqual(sentNames, ['a.md', 'b.md']);
  assert.equal(result.sent.length, 2);
  assert.equal(result.failed.length, 0);
  assert.deepEqual(result.remaining, []);
  assert.equal(await storage.countOutbox(), 0);
});

test('storage: outbox flush records non-network failure and continues', async () => {
  const { storage } = makeStorage();
  await storage.enqueueOutbox({ filename: 'x.md', content: 'X' });
  await storage.enqueueOutbox({ filename: 'y.md', content: 'Y' });
  await storage.enqueueOutbox({ filename: 'z.md', content: 'Z' });
  const result = await storage.flushOutbox(async (item) => {
    if (item.filename === 'x.md') {
      const error = new Error('validation failed');
      error.code = 'validation';
      throw error;
    }
  });
  assert.deepEqual(result.sent.map((item) => item.filename), ['y.md', 'z.md']);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].item.filename, 'x.md');
  assert.deepEqual(result.remaining.map((item) => item.filename), ['x.md']);
  const [remaining] = await storage.listOutbox();
  assert.equal(remaining.attempts, 1);
  assert.equal(remaining.lastError, 'validation failed');

  const resend = [];
  const retry = await storage.flushOutbox(async (item) => {
    resend.push(item.filename);
  });
  assert.deepEqual(resend, ['x.md']);
  assert.equal(retry.sent.length, 1);
  assert.deepEqual(retry.remaining, []);
  assert.equal(await storage.countOutbox(), 0);
});

test('storage: outbox flush breaks on network error and resends later', async () => {
  const { storage } = makeStorage();
  await storage.enqueueOutbox({ filename: 'm1.md', content: '1' });
  await storage.enqueueOutbox({ filename: 'm2.md', content: '2' });
  const attempted = [];
  const result = await storage.flushOutbox(async (item) => {
    attempted.push(item.filename);
    const error = new Error('Нет сети');
    error.isNetworkError = true;
    throw error;
  });
  assert.deepEqual(attempted, ['m1.md']);
  assert.equal(result.sent.length, 0);
  assert.equal(result.failed.length, 1);
  assert.equal(result.remaining.length, 2);
  const items = await storage.listOutbox();
  assert.equal(items[0].attempts, 1);
  assert.equal(items[0].lastError, 'Нет сети');
  assert.equal(items[1].attempts, 0);

  const order = [];
  const retry = await storage.flushOutbox(async (item) => {
    order.push(item.filename);
  });
  assert.deepEqual(order, ['m1.md', 'm2.md']);
  assert.equal(retry.remaining.length, 0);
  assert.equal(await storage.countOutbox(), 0);
});

test('storage: wipeAll clears config, corp_kb localStorage keys and all backend stores', async () => {
  const { storage, localStorage } = makeStorage({
    corp_kb_config_v1: JSON.stringify({
      owner: 'SvinayaRulka',
      repo: 'corp-kb',
      branch: 'main',
      token: 'test-token',
    }),
    corp_kb_theme_v1: 'dark',
    unrelated_key: 'keep me',
  });
  await storage.saveGraph(graphV1, 'sha-1');
  await storage.cacheNote({ id: 'a', path: 'notes/a.md', sha: 's', content: 'A' });
  await storage.enqueueOutbox({ filename: 'pending.md', content: 'P' });
  assert.equal(storage.getConfig().token, 'test-token');
  assert.equal(await storage.countOutbox(), 1);

  await storage.wipeAll();

  assert.equal(storage.getConfig(), null);
  assert.equal(localStorage.getItem(CONFIG_STORAGE_KEY), null);
  assert.equal(localStorage.getItem('corp_kb_theme_v1'), null);
  assert.equal(localStorage.getItem('unrelated_key'), 'keep me');
  assert.equal(await storage.getCachedGraph(), null);
  assert.deepEqual(await storage.listCachedNotes(), []);
  assert.deepEqual(await storage.listOutbox(), []);
  assert.equal(await storage.countOutbox(), 0);

  const next = await storage.enqueueOutbox({ filename: 'after-wipe.md', content: 'N' });
  assert.equal(next.id, 1);
});

test('storage: createStorage factory honors injected backend', async () => {
  const backend = {
    kind: 'custom',
    stores: new Map(),
    async get() { return undefined; },
    async getAll() { return []; },
    async put() {},
    async add() { return 1; },
    async delete() {},
    async clear() {},
    async clearAll() {},
  };
  const storage = createStorage({ backend, localStorage: createMemoryLocalStorage() });
  assert.ok(storage instanceof KbStorage);
  assert.equal(storage.kind, 'custom');
  assert.equal(await storage.countOutbox(), 0);
});

test('storage: IdbBackend opens db, creates stores with keyPaths and autoIncrement, reads/writes/deletes', async () => {
  const indexedDB = createFakeIndexedDB();
  const localStorage = createMemoryLocalStorage();
  const storage = new KbStorage({ localStorage, indexedDB });
  assert.equal(storage.kind, 'indexeddb');
  assert.equal(storage.backend.kind, 'indexeddb');
  assert.equal(storage.backend.dbPromise, null);

  assert.equal(await storage.countOutbox(), 0);
  const info = indexedDB.inspect(DB_NAME);
  assert.ok(info, 'database must be created');
  assert.equal(info.version, 1);
  assert.deepEqual(Object.keys(info.stores).sort(), ['meta', 'notes', 'outbox']);
  assert.equal(info.stores.meta.keyPath, 'key');
  assert.equal(info.stores.notes.keyPath, 'path');
  assert.equal(info.stores.outbox.keyPath, 'id');
  assert.equal(info.stores.outbox.autoIncrement, true);
  assert.equal(indexedDB.upgradeCount, 1);
  assert.equal(indexedDB.openCount, 1);

  const firstOpen = storage.backend.open();
  assert.equal(firstOpen, storage.backend.dbPromise);
  assert.equal(storage.backend.open(), firstOpen);
  assert.equal(indexedDB.openCount, 1);

  await storage.saveGraph(graphV1, 'sha-1');
  assert.equal((await storage.getCachedGraph()).sha, 'sha-1');
  await storage.cacheNote({ id: 'a', path: 'notes/a.md', sha: 'note-1', content: '# A' });
  assert.equal((await storage.getCachedNote('a')).sha, 'note-1');
  assert.equal((await storage.listCachedNotes()).length, 1);
  assert.equal(indexedDB.inspect(DB_NAME).stores.notes.size, 1);

  const backend = storage.backend;
  await backend.put('meta', { key: 'extra', value: 7 });
  assert.deepEqual(await backend.get('meta', 'extra'), { key: 'extra', value: 7 });
  await backend.delete('meta', 'extra');
  assert.equal(await backend.get('meta', 'extra'), undefined);
  await storage.removeCachedNote('a');
  assert.equal(await storage.getCachedNote('notes/a.md'), null);
  await backend.put('notes', { path: 'notes/b.md', id: 'b', sha: 's', content: 'B' });
  assert.equal((await backend.getAll('notes')).length, 1);
  await storage.clearNotesCache();
  assert.deepEqual(await storage.listCachedNotes(), []);
  assert.equal(indexedDB.upgradeCount, 1);
  assert.equal(indexedDB.openCount, 1);
});

test('storage: IdbBackend invalidates note cache on generated_at/sha change', async () => {
  const indexedDB = createFakeIndexedDB();
  const storage = new KbStorage({ localStorage: createMemoryLocalStorage(), indexedDB });
  const first = await storage.saveGraph(graphV1, 'sha-1');
  assert.equal(first.invalidated, false);
  await storage.cacheNote({ id: 'a', path: 'notes/a.md', sha: 'note-1', content: 'A' });
  const same = await storage.saveGraph(graphV1, 'sha-1');
  assert.equal(same.invalidated, false);
  assert.equal((await storage.listCachedNotes()).length, 1);

  const changedGenerated = await storage.saveGraph(graphV2, 'sha-1');
  assert.equal(changedGenerated.invalidated, true);
  assert.deepEqual(await storage.listCachedNotes(), []);
  assert.deepEqual((await storage.getCachedGraph()).graph, graphV2);
  assert.equal(indexedDB.inspect(DB_NAME).stores.notes.size, 0);

  await storage.cacheNote({ id: 'a', path: 'notes/a.md', sha: 'note-2', content: 'A2' });
  const changedSha = await storage.saveGraph(graphV2, 'sha-2');
  assert.equal(changedSha.invalidated, true);
  assert.equal((await storage.listCachedNotes()).length, 0);
});

test('storage: IdbBackend outbox keeps FIFO autoIncrement ids, updates and flushes', async () => {
  const indexedDB = createFakeIndexedDB();
  const storage = new KbStorage({ localStorage: createMemoryLocalStorage(), indexedDB });
  const first = await storage.enqueueOutbox({ filename: 'a.md', content: 'A' });
  const second = await storage.enqueueOutbox({ filename: 'b.md', content: 'B' });
  assert.equal(first.id, 1);
  assert.equal(second.id, 2);
  assert.equal(first.attempts, 0);
  assert.deepEqual((await storage.listOutbox()).map((item) => item.filename), ['a.md', 'b.md']);

  const updated = await storage.updateOutbox(1, { attempts: 1, lastError: 'fail' });
  assert.equal(updated.attempts, 1);
  assert.equal(updated.lastError, 'fail');
  assert.equal(await storage.updateOutbox(999, { attempts: 1 }), null);

  const sent = [];
  const result = await storage.flushOutbox(async (item) => {
    sent.push(item.filename);
  });
  assert.deepEqual(sent, ['a.md', 'b.md']);
  assert.equal(result.sent.length, 2);
  assert.equal(result.failed.length, 0);
  assert.deepEqual(await storage.listOutbox(), []);
  assert.equal(await storage.countOutbox(), 0);
  assert.equal(indexedDB.inspect(DB_NAME).stores.outbox.size, 0);
});

test('storage: IdbBackend wipeAll clears localStorage keys and all IndexedDB stores', async () => {
  const indexedDB = createFakeIndexedDB();
  const localStorage = createMemoryLocalStorage({
    corp_kb_config_v1: JSON.stringify({
      owner: 'SvinayaRulka',
      repo: 'corp-kb',
      branch: 'main',
      token: 'test-token',
    }),
    corp_kb_theme_v1: 'dark',
    unrelated_key: 'keep me',
  });
  const storage = new KbStorage({ localStorage, indexedDB });
  await storage.saveGraph(graphV1, 'sha-1');
  await storage.cacheNote({ id: 'a', path: 'notes/a.md', sha: 's', content: 'A' });
  await storage.enqueueOutbox({ filename: 'pending.md', content: 'P' });
  assert.equal(storage.getConfig().token, 'test-token');
  assert.equal(await storage.countOutbox(), 1);

  await storage.wipeAll();

  assert.equal(storage.getConfig(), null);
  assert.equal(localStorage.getItem(CONFIG_STORAGE_KEY), null);
  assert.equal(localStorage.getItem('corp_kb_theme_v1'), null);
  assert.equal(localStorage.getItem('unrelated_key'), 'keep me');
  assert.equal(await storage.getCachedGraph(), null);
  assert.deepEqual(await storage.listCachedNotes(), []);
  assert.deepEqual(await storage.listOutbox(), []);
  const info = indexedDB.inspect(DB_NAME);
  assert.equal(info.stores.meta.size, 0);
  assert.equal(info.stores.notes.size, 0);
  assert.equal(info.stores.outbox.size, 0);

  const next = await storage.enqueueOutbox({ filename: 'after-wipe.md', content: 'N' });
  assert.ok(next.id >= 1);
  assert.deepEqual((await storage.listOutbox()).map((item) => item.filename), ['after-wipe.md']);
});

test('storage: IdbBackend resets dbPromise after open error, blocked and throw', async () => {
  const indexedDB = createFakeIndexedDB();
  const storage = new KbStorage({ localStorage: createMemoryLocalStorage(), indexedDB });
  const backend = storage.backend;
  assert.equal(backend.dbPromise, null);

  indexedDB.failMode = 'error';
  await assert.rejects(backend.open(), /open failed/);
  assert.equal(backend.dbPromise, null);
  assert.equal(indexedDB.openCount, 1);

  indexedDB.failMode = 'blocked';
  await assert.rejects(backend.open(), /заблокирован/);
  assert.equal(backend.dbPromise, null);
  assert.equal(indexedDB.openCount, 2);

  indexedDB.failMode = 'throw';
  await assert.rejects(backend.open(), /open threw/);
  assert.equal(backend.dbPromise, null);
  assert.equal(indexedDB.openCount, 3);

  await storage.saveGraph(graphV1, 'sha-1');
  assert.ok(backend.dbPromise);
  assert.equal(indexedDB.openCount, 4);
  assert.equal(indexedDB.upgradeCount, 1);
  assert.equal((await storage.getCachedGraph()).sha, 'sha-1');
});

test('storage: IdbBackend closes connection and resets dbPromise on versionchange', async () => {
  const indexedDB = createFakeIndexedDB();
  const storage = new KbStorage({ localStorage: createMemoryLocalStorage(), indexedDB });
  await storage.saveGraph(graphV1, 'sha-1');
  const backend = storage.backend;
  const firstPromise = backend.dbPromise;
  const firstDb = indexedDB.lastDb;
  assert.ok(firstPromise);
  assert.equal(indexedDB.openCount, 1);
  assert.equal(firstDb.closed, false);

  firstDb.simulateVersionChange();
  assert.equal(firstDb.closed, true);
  assert.equal(backend.dbPromise, null);

  const cached = await storage.getCachedGraph();
  assert.equal(cached.sha, 'sha-1');
  assert.equal(indexedDB.openCount, 2);
  assert.equal(indexedDB.upgradeCount, 1);
  assert.ok(backend.dbPromise);
  assert.notEqual(backend.dbPromise, firstPromise);
  assert.equal(indexedDB.lastDb.closed, false);
});
