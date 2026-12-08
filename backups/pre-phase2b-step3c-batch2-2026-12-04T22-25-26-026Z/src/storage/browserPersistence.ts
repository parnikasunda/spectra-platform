/**
 * SPECTRA Browser Persistent Vault (IndexedDB)
 *
 * Keeps registered references, visual/audio fingerprints, candidates, evidence,
 * and original uploaded video files durably saved in browser-local IndexedDB
 * (zero sign-in, zero external credentials) so refreshing or reopening SPECTRA
 * automatically rehydrates the backend even if the stateless preview container
 * restarted or reset its ephemeral filesystem.
 */

const DB_NAME = 'spectra_persistent_vault';
const DB_VERSION = 1;
const SNAPSHOTS_STORE = 'snapshots';
const MEDIA_BLOBS_STORE = 'media_blobs';
const LATEST_SNAPSHOT_KEY = 'latest';

export interface StoredSnapshotRecord {
  id: string;
  savedAt: string;
  explicitEmpty: boolean;
  referenceCount: number;
  sha256: string;
  snapshot: any;
}

export interface StoredMediaBlobRecord {
  referenceId: string;
  fileName: string;
  mimeType: string;
  size: number;
  savedAt: string;
  blob: Blob;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function isIndexedDbAvailable(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined' && window.indexedDB !== null;
  } catch {
    return false;
  }
}

function openVaultDb(): Promise<IDBDatabase | null> {
  if (!isIndexedDbAvailable()) {
    return Promise.resolve(null);
  }
  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const idb = request.result;
        if (!idb.objectStoreNames.contains(SNAPSHOTS_STORE)) {
          idb.createObjectStore(SNAPSHOTS_STORE, { keyPath: 'id' });
        }
        if (!idb.objectStoreNames.contains(MEDIA_BLOBS_STORE)) {
          idb.createObjectStore(MEDIA_BLOBS_STORE, { keyPath: 'referenceId' });
        }
      };

      request.onsuccess = () => {
        const idb = request.result;
        idb.onversionchange = () => {
          idb.close();
          dbPromise = null;
        };
        resolve(idb);
      };

      request.onerror = () => {
        console.warn('[BrowserPersistence] IndexedDB open failed:', request.error?.message || request.error);
        dbPromise = null;
        resolve(null);
      };

      request.onblocked = () => {
        console.warn('[BrowserPersistence] IndexedDB open blocked by another tab.');
        dbPromise = null;
        resolve(null);
      };
    } catch (err) {
      console.warn('[BrowserPersistence] IndexedDB unavailable:', err);
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

/**
 * Quietly asks the browser to exempt origin storage from automatic eviction.
 */
export async function requestPersistentStoragePermission(): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
      const alreadyPersisted =
        typeof navigator.storage.persisted === 'function' ? await navigator.storage.persisted() : false;
      if (alreadyPersisted) return true;
      return await navigator.storage.persist();
    }
  } catch {
    // Non-fatal in sandboxed iframes or unsupported browsers
  }
  return false;
}

export async function saveSnapshotToBrowser(
  snapshot: any,
  options?: { explicitEmpty?: boolean }
): Promise<boolean> {
  const idb = await openVaultDb();
  if (!idb || !snapshot || typeof snapshot !== 'object') return false;

  const referenceCount = Number(snapshot?.counts?.reference_items ?? snapshot?.tables?.reference_items?.length ?? 0);
  const record: StoredSnapshotRecord = {
    id: LATEST_SNAPSHOT_KEY,
    savedAt: new Date().toISOString(),
    explicitEmpty: Boolean(options?.explicitEmpty),
    referenceCount,
    sha256: String(snapshot.sha256 || ''),
    snapshot
  };

  return new Promise<boolean>((resolve) => {
    try {
      const tx = idb.transaction(SNAPSHOTS_STORE, 'readwrite');
      tx.objectStore(SNAPSHOTS_STORE).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => {
        console.warn('[BrowserPersistence] Failed to save snapshot:', tx.error?.message || tx.error);
        resolve(false);
      };
      tx.onabort = () => resolve(false);
    } catch (err) {
      console.warn('[BrowserPersistence] Snapshot write exception:', err);
      resolve(false);
    }
  });
}

export async function loadSnapshotFromBrowser(): Promise<StoredSnapshotRecord | null> {
  const idb = await openVaultDb();
  if (!idb) return null;

  return new Promise<StoredSnapshotRecord | null>((resolve) => {
    try {
      const tx = idb.transaction(SNAPSHOTS_STORE, 'readonly');
      const req = tx.objectStore(SNAPSHOTS_STORE).get(LATEST_SNAPSHOT_KEY);
      req.onsuccess = () => resolve((req.result as StoredSnapshotRecord | undefined) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveReferenceMediaBlob(referenceId: string, file: File | Blob, fileName?: string): Promise<boolean> {
  if (!referenceId || !file) return false;
  const idb = await openVaultDb();
  if (!idb) return false;

  const resolvedName = fileName || (typeof File !== 'undefined' && file instanceof File ? file.name : `${referenceId}.mp4`);
  const record: StoredMediaBlobRecord = {
    referenceId,
    fileName: resolvedName,
    mimeType: file.type || 'video/mp4',
    size: file.size,
    savedAt: new Date().toISOString(),
    blob: file
  };

  return new Promise<boolean>((resolve) => {
    try {
      const tx = idb.transaction(MEDIA_BLOBS_STORE, 'readwrite');
      tx.objectStore(MEDIA_BLOBS_STORE).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => {
        console.warn(`[BrowserPersistence] Failed to save media blob for ${referenceId}:`, tx.error?.message || tx.error);
        resolve(false);
      };
      tx.onabort = () => resolve(false);
    } catch (err) {
      console.warn(`[BrowserPersistence] Media blob write exception for ${referenceId}:`, err);
      resolve(false);
    }
  });
}

export async function loadReferenceMediaBlob(referenceId: string): Promise<StoredMediaBlobRecord | null> {
  if (!referenceId) return null;
  const idb = await openVaultDb();
  if (!idb) return null;

  return new Promise<StoredMediaBlobRecord | null>((resolve) => {
    try {
      const tx = idb.transaction(MEDIA_BLOBS_STORE, 'readonly');
      const req = tx.objectStore(MEDIA_BLOBS_STORE).get(referenceId);
      req.onsuccess = () => resolve((req.result as StoredMediaBlobRecord | undefined) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteReferenceMediaBlob(referenceId: string): Promise<boolean> {
  if (!referenceId) return false;
  const idb = await openVaultDb();
  if (!idb) return false;

  return new Promise<boolean>((resolve) => {
    try {
      const tx = idb.transaction(MEDIA_BLOBS_STORE, 'readwrite');
      tx.objectStore(MEDIA_BLOBS_STORE).delete(referenceId);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function clearBrowserVault(): Promise<boolean> {
  const idb = await openVaultDb();
  if (!idb) return false;

  return new Promise<boolean>((resolve) => {
    try {
      const tx = idb.transaction([SNAPSHOTS_STORE, MEDIA_BLOBS_STORE], 'readwrite');
      tx.objectStore(SNAPSHOTS_STORE).clear();
      tx.objectStore(MEDIA_BLOBS_STORE).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}
