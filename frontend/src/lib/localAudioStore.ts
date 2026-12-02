/**
 * Privacy-First On-Device Audio Replay Store (IndexedDB).
 *
 * Recordings captured during mock interviews and extempore drills stay strictly
 * inside the user's browser IndexedDB for self-audit playback. They are NEVER
 * uploaded to our servers, NEVER stored remotely, and NEVER used for AI training.
 */

export const LOCAL_PRIVACY_NOTE =
  "On-Device Privacy: Your webcam video and audio recordings stay strictly in your browser for local replay — they are never uploaded to our servers, never stored remotely, and never used for AI training.";

const DB_NAME = "ArticulyLocalReplayDB";
const DB_VERSION = 1;
const STORE_NAME = "turn_recordings";

interface StoredClip {
  key: string;
  interviewId: string;
  turnNumber: number;
  blob: Blob;
  mimeType: string;
  createdAt: number;
}

function openReplayDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !("indexedDB" in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "key" });
          store.createIndex("interviewId", "interviewId", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveLocalTurnAudio(
  interviewId: string,
  turnNumber: number,
  blob: Blob
): Promise<boolean> {
  if (!interviewId || !blob || blob.size === 0) return false;
  const db = await openReplayDb();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const record: StoredClip = {
        key: `${interviewId}:${turnNumber}`,
        interviewId,
        turnNumber,
        blob,
        mimeType: blob.type || "audio/webm",
        createdAt: Date.now(),
      };
      store.put(record);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function listLocalTurnAudios(
  interviewId: string
): Promise<Record<number, Blob>> {
  const result: Record<number, Blob> = {};
  if (!interviewId) return result;
  const db = await openReplayDb();
  if (!db) return result;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const index = store.index("interviewId");
      const req = index.getAll(IDBKeyRange.only(interviewId));
      req.onsuccess = () => {
        const rows = (req.result || []) as StoredClip[];
        for (const row of rows) {
          if (row.blob) {
            result[row.turnNumber] = row.blob;
          }
        }
        db.close();
        resolve(result);
      };
      req.onerror = () => {
        db.close();
        resolve(result);
      };
    } catch {
      db.close();
      resolve(result);
    }
  });
}

export async function clearInterviewLocalAudios(
  interviewId: string
): Promise<void> {
  if (!interviewId) return;
  const db = await openReplayDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const index = store.index("interviewId");
      const req = index.getAllKeys(IDBKeyRange.only(interviewId));
      req.onsuccess = () => {
        const keys = req.result || [];
        for (const k of keys) {
          store.delete(k);
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
