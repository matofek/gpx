/* ==========================================================================
 * ŠTRBINA // GPX v2 — IndexedDB perzistencia posledného GPX a preferencií
 * ========================================================================== */

const DB_NAME = 'strbina-gpx-v2-db';
const DB_VERSION = 1;
const STORE_KV = 'kv';

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { resolve(null); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_KV)) req.result.createObjectStore(STORE_KV);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function kvGet(key) {
  try {
    const db = await openDb();
    if (!db) return null;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      const req = tx.objectStore(STORE_KV).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch (_err) { return null; }
}

async function kvSet(key, value) {
  try {
    const db = await openDb();
    if (!db) return false;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch (_err) { return false; }
}

async function kvDelete(key) {
  try {
    const db = await openDb();
    if (!db) return false;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch (_err) { return false; }
}

export async function saveStoredTracks(tracksPayload) {
  return kvSet('last_tracks_v2', { savedAt: Date.now(), tracks: tracksPayload });
}
export async function loadStoredTracks() {
  const rec = await kvGet('last_tracks_v2');
  return (rec && Array.isArray(rec.tracks) && rec.tracks.length > 0) ? rec.tracks : null;
}
export async function clearStoredTracks() { return kvDelete('last_tracks_v2'); }
export async function savePrefs(prefs) { return kvSet('prefs_v2', prefs); }
export async function loadPrefs() { return kvGet('prefs_v2'); }
