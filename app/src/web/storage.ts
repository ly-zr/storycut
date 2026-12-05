/**
 * Minimal key-value storage with named collections. The browser engine keeps everything
 * here: IndexedDB in the browser, an in-memory map in tests.
 */
export interface KeyValueStore {
  get<T>(collection: string, key: string): Promise<T | undefined>;
  put<T>(collection: string, key: string, value: T): Promise<void>;
  delete(collection: string, key: string): Promise<void>;
  /** All entries of a collection, optionally only keys starting with `prefix`. */
  entries<T>(collection: string, prefix?: string): Promise<[string, T][]>;
}

/** "settings": provider settings and API keys of the web version (see ADR 0003). */
export const COLLECTIONS = ["projects", "snapshots", "recent", "jobs", "settings"] as const;

export class MemoryStore implements KeyValueStore {
  private readonly data = new Map<string, Map<string, unknown>>();

  private collection(name: string): Map<string, unknown> {
    let map = this.data.get(name);
    if (!map) {
      map = new Map();
      this.data.set(name, map);
    }
    return map;
  }

  async get<T>(collection: string, key: string): Promise<T | undefined> {
    const value = this.collection(collection).get(key);
    return value === undefined ? undefined : (structuredClone(value) as T);
  }

  async put<T>(collection: string, key: string, value: T): Promise<void> {
    this.collection(collection).set(key, structuredClone(value));
  }

  async delete(collection: string, key: string): Promise<void> {
    this.collection(collection).delete(key);
  }

  async entries<T>(collection: string, prefix = ""): Promise<[string, T][]> {
    return [...this.collection(collection).entries()]
      .filter(([key]) => key.startsWith(prefix))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, value]) => [key, structuredClone(value) as T]);
  }
}

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

export class IndexedDbStore implements KeyValueStore {
  private constructor(private readonly db: IDBDatabase) {}

  static async open(name = "storycut", version = 2): Promise<IndexedDbStore> {
    if (typeof indexedDB === "undefined") throw new Error("this browser has no IndexedDB");
    const request = indexedDB.open(name, version);
    request.onupgradeneeded = () => {
      for (const collection of COLLECTIONS) {
        if (!request.result.objectStoreNames.contains(collection)) {
          request.result.createObjectStore(collection);
        }
      }
    };
    return new IndexedDbStore(await promisify(request));
  }

  private store(collection: string, mode: IDBTransactionMode): IDBObjectStore {
    return this.db.transaction(collection, mode).objectStore(collection);
  }

  async get<T>(collection: string, key: string): Promise<T | undefined> {
    return (await promisify(this.store(collection, "readonly").get(key))) as T | undefined;
  }

  async put<T>(collection: string, key: string, value: T): Promise<void> {
    const transaction = this.db.transaction(collection, "readwrite");
    transaction.objectStore(collection).put(value, key);
    // Resolve only when the write is committed, so a closing tab does not lose it.
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB write failed"));
      transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB write aborted"));
    });
  }

  async delete(collection: string, key: string): Promise<void> {
    await promisify(this.store(collection, "readwrite").delete(key));
  }

  async entries<T>(collection: string, prefix = ""): Promise<[string, T][]> {
    const store = this.store(collection, "readonly");
    const range = prefix ? IDBKeyRange.bound(prefix, prefix + "￿") : undefined;
    const [keys, values] = await Promise.all([
      promisify(store.getAllKeys(range)),
      promisify(store.getAll(range)),
    ]);
    return keys.map((key, i) => [String(key), values[i] as T]);
  }
}
