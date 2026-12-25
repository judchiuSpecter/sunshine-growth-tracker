/* ============================================================
   Sunshine — IndexedDB layer
   Stores:
     grows      { id, plant, containerId, sownDate (ISO date), status, notes, statusChangedAt (ISO datetime), updatedAt (ISO datetime), deleted? }
     harvests   { id, plant, qty, unit, date (ISO date), updatedAt (ISO datetime), deleted? }
     meta       { key, value }   -- settings, dropbox tokens, sync state
   ============================================================ */

const DB_NAME = 'sunshine-db';
const DB_VERSION = 1;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('grows')) {
        const s = db.createObjectStore('grows', { keyPath: 'id' });
        s.createIndex('status', 'status');
        s.createIndex('sownDate', 'sownDate');
      }
      if (!db.objectStoreNames.contains('harvests')) {
        const s = db.createObjectStore('harvests', { keyPath: 'id' });
        s.createIndex('date', 'date');
        s.createIndex('plant', 'plant');
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let _dbPromise = null;
function getDB() {
  if (!_dbPromise) _dbPromise = openDB();
  return _dbPromise;
}

function tx(storeName, mode) {
  return getDB().then(db => db.transaction(storeName, mode).objectStore(storeName));
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const Store = {
  async all(storeName) {
    const store = await tx(storeName, 'readonly');
    return reqToPromise(store.getAll());
  },
  async get(storeName, id) {
    const store = await tx(storeName, 'readonly');
    return reqToPromise(store.get(id));
  },
  async put(storeName, obj) {
    const store = await tx(storeName, 'readwrite');
    return reqToPromise(store.put(obj));
  },
  async putMany(storeName, arr) {
    const db = await getDB();
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeName, 'readwrite');
      const s = t.objectStore(storeName);
      arr.forEach(obj => s.put(obj));
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  },
  async delete(storeName, id) {
    const store = await tx(storeName, 'readwrite');
    return reqToPromise(store.delete(id));
  },
  async count(storeName) {
    const store = await tx(storeName, 'readonly');
    return reqToPromise(store.count());
  },
};

const Meta = {
  async get(key, fallback) {
    const row = await Store.get('meta', key);
    return row ? row.value : fallback;
  },
  async set(key, value) {
    return Store.put('meta', { key, value });
  },
};

function uuid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

function nowISO() { return new Date().toISOString(); }
