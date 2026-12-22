import { DEFAULT_SETTINGS, STORES } from './db_schema.js';
import { idbGet, idbGetAll, idbPut } from './idb_adapter.js';

export async function loadSettings() {
  const rows = await idbGetAll(STORES.SETTINGS);
  const merged = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    if (row && typeof row.key === 'string') {
      merged[row.key] = row.value;
    }
  }
  return merged;
}

export async function getSetting(key, fallback = null) {
  const row = await idbGet(STORES.SETTINGS, key);
  return row ? row.value : (fallback !== null ? fallback : DEFAULT_SETTINGS[key]);
}

export async function setSetting(key, value) {
  await idbPut(STORES.SETTINGS, { key, value, updatedAt: Date.now() });
  return value;
}

export async function patchSettings(patch) {
  const entries = Object.entries(patch || {});
  for (const [key, value] of entries) {
    await setSetting(key, value);
  }
  return loadSettings();
}
