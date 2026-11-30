(function () {
  const app = (window.EmbryoApp = window.EmbryoApp || {});
  const repositories = (app.repositories = app.repositories || {});

  const DEFAULT_DB_NAME = "embryosardegna_local_state";
  const DEFAULT_STORE_NAME = "documents";
  const DEFAULT_STATE_KEY = "app_state";
  const FALLBACK_STORAGE_PREFIX = "embryosardegna.localPersistence.";

  function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function LocalStateStore(options) {
    const settings = options || {};

    this.dbName = settings.dbName || DEFAULT_DB_NAME;
    this.storeName = settings.storeName || DEFAULT_STORE_NAME;
    this.stateKey = settings.stateKey || DEFAULT_STATE_KEY;
    this.fallbackStorageKey = `${FALLBACK_STORAGE_PREFIX}${this.dbName}.${this.stateKey}`;
    this.openPromise = null;
    this.lastWriteAt = 0;
  }

  LocalStateStore.prototype.hasIndexedDb = function () {
    return typeof indexedDB !== "undefined" && indexedDB !== null;
  };

  LocalStateStore.prototype.open = function () {
    const self = this;

    if (!self.hasIndexedDb()) {
      return Promise.resolve(null);
    }

    if (!self.openPromise) {
      self.openPromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(self.dbName, 1);

        request.onupgradeneeded = function () {
          const db = request.result;

          if (!db.objectStoreNames.contains(self.storeName)) {
            db.createObjectStore(self.storeName);
          }
        };

        request.onsuccess = function () {
          resolve(request.result);
        };

        request.onerror = function () {
          reject(request.error || new Error("IndexedDB open failed"));
        };
      }).catch(() => null);
    }

    return self.openPromise;
  };

  LocalStateStore.prototype.load = async function () {
    const db = await this.open();
    const indexedState = db ? await new Promise((resolve, reject) => {
      const transaction = db.transaction(this.storeName, "readonly");
      const store = transaction.objectStore(this.storeName);
      const request = store.get(this.stateKey);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    }).catch(() => null) : null;

    // A working IndexedDB can return an older copy after an offline fallback save.
    const fallbackState = this.loadFromFallbackStorage();
    const indexedWriteAt = (indexedState && indexedState.localWriteAt) || 0;
    const fallbackWriteAt = (fallbackState && fallbackState.localWriteAt) || 0;
    this.lastWriteAt = Math.max(this.lastWriteAt, indexedWriteAt, fallbackWriteAt);
    const latest = !indexedState || fallbackWriteAt > indexedWriteAt ? fallbackState : indexedState;
    return latest ? deepClone(latest) : null;
  };

  LocalStateStore.prototype.save = async function (state, { required = false } = {}) {
    const payload = deepClone(state);
    this.lastWriteAt = Math.max(Date.now(), this.lastWriteAt + 1);
    const checkpoint = { ...payload, localWriteAt: this.lastWriteAt };
    const db = await this.open();

    let indexedError = null;
    if (db) {
      try {
        await new Promise((resolve, reject) => {
          const transaction = db.transaction(this.storeName, "readwrite");
          const store = transaction.objectStore(this.storeName);
          store.put(checkpoint, this.stateKey);
          transaction.oncomplete = resolve;
          transaction.onabort = () => reject(transaction.error || new Error("IndexedDB save failed"));
        });
        // A normal mirror must not outrank newer unversioned writes from an older app.
        this.saveToFallbackStorage(payload);
        return checkpoint;
      } catch (error) {
        indexedError = error;
      }
    }

    if (!this.saveToFallbackStorage(checkpoint, { verify: required }) && (required || indexedError)) {
      throw indexedError || new Error("Salvataggio locale non disponibile.");
    }
    return checkpoint;
  };

  LocalStateStore.prototype.loadFromFallbackStorage = function () {
    try {
      const raw = app.platform.storage.getItem(this.fallbackStorageKey);
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      return null;
    }
  };

  LocalStateStore.prototype.saveToFallbackStorage = function (state, { verify = false } = {}) {
    if (verify && app.platform.storage.persistent === false) {
      return false;
    }

    try {
      const serialized = JSON.stringify(state);
      app.platform.storage.setItem(this.fallbackStorageKey, serialized);
      return !verify || app.platform.storage.getItem(this.fallbackStorageKey) === serialized;
    } catch (error) {
      return false;
    }
  };

  repositories.LocalStateStore = LocalStateStore;
})();
