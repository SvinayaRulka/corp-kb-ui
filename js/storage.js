export const DB_NAME = 'corp-kb-ui-db';
export const DB_VERSION = 1;
export const STORES = Object.freeze(['meta', 'notes', 'outbox']);
export const CONFIG_STORAGE_KEY = 'corp_kb_config_v1';
export const GRAPH_META_KEY = 'graph';
export const DEFAULT_CONFIG = Object.freeze({
  owner: 'SvinayaRulka',
  repo: 'corp-kb',
  branch: 'main',
});

const STORE_KEY_PATHS = {
  meta: 'key',
  notes: 'path',
  outbox: 'id',
};

function clone(value) {
  if (value === undefined) return undefined;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // fall through to JSON clone
    }
  }
  return JSON.parse(JSON.stringify(value));
}

export function createMemoryLocalStorage(initial = {}) {
  const data = new Map(Object.entries(initial).map(([key, value]) => [String(key), String(value)]));
  return {
    getItem(key) {
      const name = String(key);
      return data.has(name) ? data.get(name) : null;
    },
    setItem(key, value) {
      data.set(String(key), String(value));
    },
    removeItem(key) {
      data.delete(String(key));
    },
    clear() {
      data.clear();
    },
    key(index) {
      return [...data.keys()][index] ?? null;
    },
    get length() {
      return data.size;
    },
  };
}

function resolveLocalStorage() {
  try {
    if (typeof globalThis.localStorage !== 'undefined') return globalThis.localStorage;
  } catch {
    // ignore unavailable localStorage
  }
  return null;
}

function resolveIndexedDB() {
  try {
    if (typeof globalThis.indexedDB !== 'undefined') return globalThis.indexedDB;
  } catch {
    // ignore unavailable indexedDB
  }
  return null;
}

class MemoryBackend {
  constructor() {
    this.kind = 'memory';
    this.stores = new Map(STORES.map((store) => [store, new Map()]));
    this.autoIds = new Map(STORES.map((store) => [store, 1]));
  }

  getStore(store) {
    const map = this.stores.get(store);
    if (!map) throw new Error(`Неизвестное хранилище: ${store}`);
    return map;
  }

  async get(store, key) {
    const map = this.getStore(store);
    if (!map.has(key)) return undefined;
    return clone(map.get(key));
  }

  async getAll(store) {
    return [...this.getStore(store).values()].map((value) => clone(value));
  }

  async put(store, value) {
    const keyPath = STORE_KEY_PATHS[store];
    if (!keyPath || value?.[keyPath] === undefined || value?.[keyPath] === null) {
      throw new Error(`Некорректный ключ записи для хранилища ${store}`);
    }
    const record = clone(value);
    this.getStore(store).set(record[keyPath], record);
    return record[keyPath];
  }

  async add(store, value) {
    const map = this.getStore(store);
    const record = clone(value);
    if (store === 'outbox') {
      const nextId = this.autoIds.get(store);
      if (record.id === undefined || record.id === null) record.id = nextId;
      this.autoIds.set(store, Math.max(nextId, Number(record.id) || 0) + 1);
    }
    const keyPath = STORE_KEY_PATHS[store];
    if (!record[keyPath] && record[keyPath] !== 0) {
      throw new Error(`Некорректный ключ записи для хранилища ${store}`);
    }
    map.set(record[keyPath], record);
    return record[keyPath];
  }

  async delete(store, key) {
    this.getStore(store).delete(key);
  }

  async clear(store) {
    this.getStore(store).clear();
  }

  async clearAll() {
    for (const store of STORES) {
      this.getStore(store).clear();
      this.autoIds.set(store, 1);
    }
  }
}

class IdbBackend {
  constructor(indexedDBFactory, dbName) {
    this.kind = 'indexeddb';
    this.indexedDB = indexedDBFactory;
    this.dbName = dbName;
    this.dbPromise = null;
  }

  open() {
    if (this.dbPromise) return this.dbPromise;
    let request;
    try {
      request = this.indexedDB.open(this.dbName, DB_VERSION);
    } catch (error) {
      return Promise.reject(error);
    }
    const attempt = new Promise((resolve, reject) => {
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('notes')) {
          db.createObjectStore('notes', { keyPath: 'path' });
        }
        if (!db.objectStoreNames.contains('outbox')) {
          db.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // ignore close errors
          }
          if (this.dbPromise === attempt) this.dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error || new Error('Не удалось открыть IndexedDB'));
      request.onblocked = () => reject(new Error('IndexedDB заблокирован другим табом'));
    });
    this.dbPromise = attempt;
    attempt.catch(() => {
      if (this.dbPromise === attempt) this.dbPromise = null;
    });
    return attempt;
  }

  async run(store, mode, operation) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      let request;
      let result;
      try {
        const transaction = db.transaction(store, mode);
        const objectStore = transaction.objectStore(store);
        request = operation(objectStore);
        if (request) {
          request.onsuccess = () => {
            result = request.result;
          };
        }
        transaction.oncomplete = () => resolve(result);
        transaction.onerror = () => reject(transaction.error || request?.error || new Error('Ошибка IndexedDB'));
        transaction.onabort = () => reject(transaction.error || new Error('Транзакция IndexedDB отменена'));
      } catch (error) {
        reject(error);
      }
    });
  }

  get(store, key) {
    return this.run(store, 'readonly', (objectStore) => objectStore.get(key));
  }

  getAll(store) {
    return this.run(store, 'readonly', (objectStore) => objectStore.getAll());
  }

  put(store, value) {
    return this.run(store, 'readwrite', (objectStore) => objectStore.put(value));
  }

  add(store, value) {
    return this.run(store, 'readwrite', (objectStore) => objectStore.add(value));
  }

  delete(store, key) {
    return this.run(store, 'readwrite', (objectStore) => objectStore.delete(key));
  }

  clear(store) {
    return this.run(store, 'readwrite', (objectStore) => objectStore.clear());
  }

  async clearAll() {
    for (const store of STORES) {
      await this.clear(store);
    }
  }
}

export function graphCacheNeedsInvalidation(previous, next) {
  if (!previous || !previous.graph || !next || !next.graph) return false;
  const previousSha = String(previous.sha || '');
  const nextSha = String(next.sha || '');
  const previousGenerated = previous.graph.generated_at ?? null;
  const nextGenerated = next.graph.generated_at ?? null;
  return previousSha !== nextSha || previousGenerated !== nextGenerated;
}

export class KbStorage {
  constructor(options = {}) {
    this.dbName = options.dbName || DB_NAME;
    this.localStorage = options.localStorage !== undefined ? options.localStorage : resolveLocalStorage();
    this.localFallback = createMemoryLocalStorage();
    if (options.backend) {
      this.backend = options.backend;
    } else {
      const idb = options.indexedDB !== undefined ? options.indexedDB : resolveIndexedDB();
      this.backend = idb ? new IdbBackend(idb, this.dbName) : new MemoryBackend();
    }
    this.kind = this.backend.kind || 'custom';
  }

  getLocalStorage() {
    return this.localStorage || this.localFallback;
  }

  getConfig() {
    const raw = this.getLocalStorage().getItem(CONFIG_STORAGE_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      const token = typeof parsed.token === 'string' ? parsed.token.trim() : '';
      if (!token) return null;
      return {
        owner: typeof parsed.owner === 'string' && parsed.owner.trim() ? parsed.owner.trim() : DEFAULT_CONFIG.owner,
        repo: typeof parsed.repo === 'string' && parsed.repo.trim() ? parsed.repo.trim() : DEFAULT_CONFIG.repo,
        branch: typeof parsed.branch === 'string' && parsed.branch.trim() ? parsed.branch.trim() : DEFAULT_CONFIG.branch,
        token,
      };
    } catch {
      return null;
    }
  }

  saveConfig(config) {
    const token = typeof config?.token === 'string' ? config.token.trim() : '';
    if (!token) throw new Error('PAT не может быть пустым');
    const normalized = {
      owner: typeof config?.owner === 'string' && config.owner.trim() ? config.owner.trim() : DEFAULT_CONFIG.owner,
      repo: typeof config?.repo === 'string' && config.repo.trim() ? config.repo.trim() : DEFAULT_CONFIG.repo,
      branch: typeof config?.branch === 'string' && config.branch.trim() ? config.branch.trim() : DEFAULT_CONFIG.branch,
      token,
    };
    this.getLocalStorage().setItem(CONFIG_STORAGE_KEY, JSON.stringify(normalized));
    return normalized;
  }

  clearConfig() {
    this.getLocalStorage().removeItem(CONFIG_STORAGE_KEY);
  }

  async getCachedGraph() {
    const record = await this.backend.get('meta', GRAPH_META_KEY);
    if (!record || !record.graph) return null;
    return {
      graph: record.graph,
      sha: record.sha || '',
      savedAt: record.savedAt || null,
    };
  }

  async saveGraph(graph, sha) {
    if (!graph || typeof graph !== 'object' || !Array.isArray(graph.nodes)) {
      throw new Error('Некорректный graph.json');
    }
    const previous = await this.backend.get('meta', GRAPH_META_KEY);
    let invalidated = false;
    if (previous && graphCacheNeedsInvalidation(previous, { graph, sha })) {
      await this.backend.clear('notes');
      invalidated = true;
    }
    const record = {
      key: GRAPH_META_KEY,
      graph,
      sha: sha || '',
      savedAt: new Date().toISOString(),
    };
    await this.backend.put('meta', record);
    return { invalidated };
  }

  normalizeNotePath(idOrPath) {
    const value = String(idOrPath ?? '').trim();
    if (!value) throw new Error('Не указан путь или id заметки');
    if (value.includes('/')) return value.replace(/^\/+/, '');
    return `notes/${value.replace(/\.md$/i, '')}.md`;
  }

  async getCachedNote(idOrPath) {
    const path = this.normalizeNotePath(idOrPath);
    const record = await this.backend.get('notes', path);
    return record || null;
  }

  async cacheNote(note) {
    const path = this.normalizeNotePath(note?.path || note?.id);
    const id = note?.id || path.replace(/^notes\//, '').replace(/\.md$/i, '');
    const record = {
      path,
      id,
      sha: String(note?.sha || ''),
      content: String(note?.content ?? ''),
      cachedAt: new Date().toISOString(),
    };
    await this.backend.put('notes', record);
    return record;
  }

  async removeCachedNote(idOrPath) {
    await this.backend.delete('notes', this.normalizeNotePath(idOrPath));
  }

  async deleteCachedNote(path) {
    const value = String(path ?? '').trim();
    if (!value) return;
    await this.backend.delete('notes', this.normalizeNotePath(value));
  }

  async clearNotesCache() {
    await this.backend.clear('notes');
  }

  async listCachedNotes() {
    return this.backend.getAll('notes');
  }

  async enqueueOutbox(item) {
    if (!item || typeof item.filename !== 'string' || !item.filename || typeof item.content !== 'string') {
      throw new Error('Некорректная запись офлайн-очереди');
    }
    const record = {
      filename: item.filename,
      content: item.content,
      createdAt: item.createdAt || new Date().toISOString(),
      attempts: 0,
      lastError: null,
    };
    const id = await this.backend.add('outbox', record);
    return { ...record, id };
  }

  async listOutbox() {
    const items = await this.backend.getAll('outbox');
    return items.sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0));
  }

  async countOutbox() {
    const items = await this.backend.getAll('outbox');
    return items.length;
  }

  async removeOutbox(id) {
    await this.backend.delete('outbox', id);
  }

  async updateOutbox(id, patch) {
    const existing = await this.backend.get('outbox', id);
    if (!existing) return null;
    const updated = { ...existing, ...patch, id };
    await this.backend.put('outbox', updated);
    return updated;
  }

  async flushOutbox(sendFn) {
    if (typeof sendFn !== 'function') throw new Error('sendFn должен быть функцией');
    const items = await this.listOutbox();
    const sent = [];
    const failed = [];
    for (const item of items) {
      try {
        await sendFn(item);
        await this.removeOutbox(item.id);
        sent.push(item);
      } catch (error) {
        failed.push({ item, error });
        await this.updateOutbox(item.id, {
          attempts: (Number(item.attempts) || 0) + 1,
          lastError: error?.message ? String(error.message) : 'Ошибка отправки',
        });
        const isNetworkError = Boolean(error && (error.isNetworkError || error.code === 'network'));
        if (isNetworkError) break;
      }
    }
    const remaining = await this.listOutbox();
    return { sent, failed, remaining };
  }

  async wipeAll() {
    const storage = this.getLocalStorage();
    try {
      storage.removeItem(CONFIG_STORAGE_KEY);
      if (typeof storage.key === 'function' && typeof storage.length === 'number') {
        const keys = [];
        for (let index = 0; index < storage.length; index += 1) {
          const key = storage.key(index);
          if (typeof key === 'string' && key.startsWith('corp_kb_')) keys.push(key);
        }
        for (const key of keys) storage.removeItem(key);
      }
    } catch {
      // ignore localStorage cleanup errors
    }
    await this.backend.clearAll();
  }
}

export function createStorage(options = {}) {
  return new KbStorage(options);
}
