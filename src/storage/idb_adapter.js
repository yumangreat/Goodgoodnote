import { DB_NAME, SCHEMA_VERSION, runMigrations } from './db_schema.js';

let dbInstance = null;

export function openDatabase() {
  if (dbInstance) return Promise.resolve(dbInstance);
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('この環境では IndexedDB が利用できません。'));
      return;
    }
    const req = indexedDB.open(DB_NAME, SCHEMA_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      runMigrations(db, event.oldVersion, event.newVersion || SCHEMA_VERSION);
    };
    req.onblocked = () => {
      reject(new Error('別のタブが古いデータベースを保持しています。他タブを閉じて再読み込みしてください。'));
    };
    req.onsuccess = () => {
      dbInstance = req.result;
      dbInstance.onversionchange = () => {
        dbInstance.close();
        dbInstance = null;
      };
      resolve(dbInstance);
    };
    req.onerror = () => reject(req.error || new Error('IndexedDB の起動に失敗しました。'));
  });
}

export function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction error'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

export async function idbGet(storeName, key) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readonly');
  const val = await reqToPromise(tx.objectStore(storeName).get(key));
  await txDone(tx);
  return val ?? null;
}

export async function idbGetAll(storeName) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readonly');
  const list = await reqToPromise(tx.objectStore(storeName).getAll());
  await txDone(tx);
  return list || [];
}

export async function idbGetAllByIndex(storeName, indexName, query) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readonly');
  const index = tx.objectStore(storeName).index(indexName);
  const list = await reqToPromise(index.getAll(query));
  await txDone(tx);
  return list || [];
}

export async function idbPut(storeName, record) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readwrite');
  const key = await reqToPromise(tx.objectStore(storeName).put(record));
  await txDone(tx);
  return key;
}

export async function idbPutMany(storeName, records) {
  if (!records || records.length === 0) return;
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readwrite');
  const store = tx.objectStore(storeName);
  for (const r of records) {
    store.put(r);
  }
  await txDone(tx);
}

export async function idbDelete(storeName, key) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readwrite');
  await reqToPromise(tx.objectStore(storeName).delete(key));
  await txDone(tx);
}

export async function idbDeleteMany(storeName, keys) {
  if (!keys || keys.length === 0) return;
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readwrite');
  const store = tx.objectStore(storeName);
  for (const k of keys) {
    store.delete(k);
  }
  await txDone(tx);
}

export async function idbClear(storeName) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, 'readwrite');
  await reqToPromise(tx.objectStore(storeName).clear());
  await txDone(tx);
}

export async function idbClearAll(storeNames) {
  const db = await openDatabase();
  const tx = db.transaction(storeNames, 'readwrite');
  for (const name of storeNames) {
    tx.objectStore(name).clear();
  }
  await txDone(tx);
}
