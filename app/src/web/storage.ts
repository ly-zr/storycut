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
  /** Keys of a collection without loading the values (media files are large). */
  keys(collection: string, prefix?: string): Promise<string[]>;
}

/**
 * "settings": provider settings and API keys of the web version (see ADR 0003).
 * "media": project media files (Blobs) under "<project id>/<path>", the web twin of the
 * project folder. "cache": answers of media sources, kept for a day. "presets": series
 * presets (ADR 0059) under "<id>" and the files they carry under "<id>/<path>".
 */
export const COLLECTIONS = ["projects", "snapshots", "recent", "jobs", "settings", "media", "cache", "presets"] as const;

/** Blobs are immutable, so they are shared instead of cloned (not every runtime clones them). */
const clone = <T>(value: T): T => (typeof Blob !== "undefined" && value instanceof Blob ? value : structuredClone(value));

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
    return value === undefined ? undefined : (clone(value) as T);
  }

  async put<T>(collection: string, key: string, value: T): Promise<void> {
    this.collection(collection).set(key, clone(value));
  }

  async delete(collection: string, key: string): Promise<void> {
    this.collection(collection).delete(key);
  }

  async entries<T>(collection: string, prefix = ""): Promise<[string, T][]> {
    return [...this.collection(collection).entries()]
      .filter(([key]) => key.startsWith(prefix))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, value]) => [key, clone(value) as T]);
  }

  async keys(collection: string, prefix = ""): Promise<string[]> {
    return [...this.collection(collection).keys()].filter((key) => key.startsWith(prefix)).sort();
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

  static async open(name = "storycut", version = 4): Promise<IndexedDbStore> {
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

  async keys(collection: string, prefix = ""): Promise<string[]> {
    const range = prefix ? IDBKeyRange.bound(prefix, prefix + "￿") : undefined;
    const keys = await promisify(this.store(collection, "readonly").getAllKeys(range));
    return keys.map(String);
  }
}
