/**
 * ストレージ抽象化アダプタ窓口。
 * 将来ネイティブ殻（Capacitorファイルシステム等）へ移行する際は、
 * このモジュールが返す実装を差し替えることで engine/ と ui/ の変更を最小限に抑えます。
 */
import { STORES, SCHEMA_VERSION } from './db_schema.js';
import { openDatabase, idbClearAll, idbGetAll, idbPutMany } from './idb_adapter.js';
import * as folders from './repo_folders.js';
import * as notebooks from './repo_notebooks.js';
import * as pages from './repo_pages.js';
import * as strokes from './repo_strokes.js';
import * as assets from './repo_assets.js';
import * as journal from './repo_journal.js';
import * as settings from './repo_settings.js';

let activeAdapter = null;

function createIndexedDbAdapter() {
  return {
    kind: 'indexeddb',
    schemaVersion: SCHEMA_VERSION,
    async init() {
      await openDatabase();
      return { ok: true, kind: 'indexeddb', schemaVersion: SCHEMA_VERSION };
    },
    folders,
    notebooks,
    pages,
    strokes,
    assets,
    journal,
    settings,
    async dumpStore(storeName) {
      return idbGetAll(storeName);
    },
    async putStoreRecords(storeName, records) {
      return idbPutMany(storeName, records);
    },
    async wipeAllData() {
      await idbClearAll(Object.values(STORES));
    },
  };
}

export function getStorage() {
  if (!activeAdapter) {
    activeAdapter = createIndexedDbAdapter();
  }
  return activeAdapter;
}

export function setStorageAdapter(customAdapter) {
  activeAdapter = customAdapter;
}
