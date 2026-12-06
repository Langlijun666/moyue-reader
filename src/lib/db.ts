import type { BookMeta, BookRecord } from "../types";
import { formatFromFileName } from "./format";
import { parseBookFileName } from "./filename";
import { findLegacyVolumeGroups } from "./legacyVolumes";

const DB_NAME = "moyue-library";
const DB_VERSION = 4;
const STORE = "books";
const FONT_STORE = "fonts";
const BACKGROUND_STORE = "backgrounds";
const RESTORE_STORE = "restore";
const RESTORE_KEY = "pending";

export type RestoreSnapshot = Record<string, string | null>;

export interface FontRecord {
  id: string;
  name: string;
  data: ArrayBuffer;
  createdAt: number;
}

export interface BackgroundRecord {
  id: string;
  name: string;
  data: ArrayBuffer;
  type: string;
  createdAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    let blocked = false;
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("lastOpenedAt", "lastOpenedAt");
      }
      if (!db.objectStoreNames.contains(FONT_STORE)) {
        db.createObjectStore(FONT_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(BACKGROUND_STORE)) {
        db.createObjectStore(BACKGROUND_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(RESTORE_STORE)) {
        db.createObjectStore(RESTORE_STORE);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onblocked = () => {
      blocked = true;
      dbPromise = null;
      reject(new Error("无法升级书库，请关闭其他墨阅窗口后重试"));
    };
    request.onerror = () => {
      if (!blocked) dbPromise = null;
      reject(request.error ?? new Error("无法打开本地书库"));
    };
  });
  return dbPromise;
}

async function writeTransaction(
  stores: string | string[],
  write: (tx: IDBTransaction, abort: (error: unknown) => void) => void,
  signal?: AbortSignal,
): Promise<void> {
  const db = await openDb();
  signal?.throwIfAborted();
  const tx = db.transaction(stores, "readwrite", { durability: "strict" });
  const cancel = () => {
    try { tx.abort(); } catch { /* The transaction already committed. */ }
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      let failure: unknown;
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(failure ?? signal?.reason ?? tx.error ?? new Error("书库写入已取消"));
      const abort = (error: unknown) => {
        failure = error;
        cancel();
      };
      try {
        write(tx, abort);
      } catch (error) {
        abort(error);
      }
    });
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("书库操作失败"));
  });
}

export async function listBooks(): Promise<BookMeta[]> {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  const records = await requestToPromise(tx.objectStore(STORE).getAll() as IDBRequest<BookRecord[]>);
  const normalized = records.map(normalizeRecord);
  const legacyGroups = await findLegacyVolumeGroups(normalized);
  return normalized
    .filter((record) => !record.deletedAt)
    .map(({ data: _data, ...meta }) => ({ ...meta, ...legacyGroups.get(meta.id) }))
    .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt || b.addedAt - a.addedAt);
}

export async function listDeletedBooks(): Promise<BookMeta[]> {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  const records = await requestToPromise(tx.objectStore(STORE).getAll() as IDBRequest<BookRecord[]>);
  return records
    .map(normalizeRecord)
    .filter((record) => record.deletedAt)
    .map(({ data: _data, ...meta }) => meta)
    .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
}

export async function trashBook(id: string): Promise<void> {
  await updateBookMetadata(id, { deletedAt: Date.now() });
}

export async function restoreBook(id: string): Promise<void> {
  await updateBookMetadata(id, { deletedAt: undefined });
}

export async function purgeExpiredTrash(days = 30): Promise<void> {
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const deleted = await listDeletedBooks();
  for (const book of deleted) {
    if ((book.deletedAt ?? 0) < cutoff) await deleteBook(book.id);
  }
}

export async function getBook(id: string): Promise<BookRecord | undefined> {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  const record = await requestToPromise(tx.objectStore(STORE).get(id) as IDBRequest<BookRecord | undefined>);
  return record ? normalizeRecord(record) : undefined;
}

function normalizeRecord(record: BookRecord): BookRecord {
  const format = record.format ?? formatFromFileName(record.fileName);
  const normalized: BookRecord = { ...record, format };

  // Older TXT imports were stored with the whole filename as the title and
  // "未知作者". Recover title/author when the filename carries them.
  if (format === "txt" && (!record.author || record.author === "未知作者")) {
    const parsed = parseBookFileName(record.fileName);
    if (parsed.author) {
      normalized.author = parsed.author;
      if (!record.title || record.title === legacyTitle(record.fileName)) {
        normalized.title = parsed.title;
      }
    }
  }

  return normalized;
}

function legacyTitle(fileName: string): string {
  return fileName
    .replace(/\.(txt|epub)$/i, "")
    .replace(/[_-]+/g, " ")
    .trim();
}

export async function putBook(record: BookRecord): Promise<void> {
  await putBooks([record]);
}

export async function putBooks(records: BookRecord[]): Promise<void> {
  await writeTransaction(STORE, (tx) => {
    const books = tx.objectStore(STORE);
    for (const record of records) books.put(record);
  });
}

export async function updateBookMetadata(
  id: string, patch: Pick<Partial<BookMeta>, "cover" | "series" | "lastOpenedAt" | "deletedAt">,
): Promise<BookRecord | undefined> {
  let updated: BookRecord | undefined;
  await writeTransaction(STORE, (tx) => {
    const store = tx.objectStore(STORE);
    const request = store.get(id) as IDBRequest<BookRecord | undefined>;
    request.onsuccess = () => {
      const record = request.result;
      if (!record || (record.deletedAt && !("deletedAt" in patch))) return;
      updated = { ...normalizeRecord(record), ...patch };
      store.put(updated);
    };
  });
  return updated;
}

export interface BookUpdate {
  before?: BookRecord;
  after: BookRecord;
}

// A long download can overlap a restore, a deletion or another update. Verify
// the exact edition that was compared before changing any volume of the set.
export async function commitBookUpdates(updates: BookUpdate[], signal: AbortSignal): Promise<void> {
  await writeTransaction(STORE, (tx, abort) => {
    const store = tx.objectStore(STORE);
    let index = 0;
    // Request the next volume in the previous success callback so the same
    // transaction stays active without cloning every large file at once.
    const next = () => {
      if (index === updates.length) return;
      const { before, after } = updates[index++];
      if (!before) {
        store.add(after).onsuccess = next;
        return;
      }
      const request = store.get(after.id) as IDBRequest<BookRecord | undefined>;
      request.onsuccess = () => {
        const current = request.result && normalizeRecord(request.result);
        if (current) {
          const { data, ...meta } = current;
          const { data: expected, ...oldMeta } = before;
          const expectedMeta = JSON.stringify(oldMeta);
          if (JSON.stringify(meta) === expectedMeta && equalBytes(data, expected)) {
            const { data: updated, ...newMeta } = after;
            if (updated === expected && JSON.stringify(newMeta) === expectedMeta) next();
            else store.put(after).onsuccess = next;
            return;
          }
        }
        abort(new Error("下载期间书架记录已改变，请重新检查更新。"));
      };
    };
    next();
  }, signal);
}

export function equalBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a === b) return true;
  if (a.byteLength !== b.byteLength) return false;
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

export async function deleteBook(id: string): Promise<void> {
  await writeTransaction(STORE, (tx) => tx.objectStore(STORE).delete(id));
}

export async function putFont(record: FontRecord): Promise<void> {
  await writeTransaction(FONT_STORE, (tx) => tx.objectStore(FONT_STORE).put(record));
}

export async function listFonts(): Promise<FontRecord[]> {
  const db = await openDb();
  const tx = db.transaction(FONT_STORE, "readonly");
  return requestToPromise(
    tx.objectStore(FONT_STORE).getAll() as IDBRequest<FontRecord[]>,
  );
}

export async function getFont(id: string): Promise<FontRecord | undefined> {
  const db = await openDb();
  const tx = db.transaction(FONT_STORE, "readonly");
  return requestToPromise(
    tx.objectStore(FONT_STORE).get(id) as IDBRequest<FontRecord | undefined>,
  );
}

export async function deleteFont(id: string): Promise<void> {
  await writeTransaction(FONT_STORE, (tx) => tx.objectStore(FONT_STORE).delete(id));
}

export async function putBackground(record: BackgroundRecord): Promise<void> {
  await writeTransaction(BACKGROUND_STORE, (tx) => tx.objectStore(BACKGROUND_STORE).put(record));
}

export async function listBackgrounds(): Promise<BackgroundRecord[]> {
  const db = await openDb();
  const tx = db.transaction(BACKGROUND_STORE, "readonly");
  return requestToPromise(
    tx.objectStore(BACKGROUND_STORE).getAll() as IDBRequest<BackgroundRecord[]>,
  );
}

export async function getBackground(id: string): Promise<BackgroundRecord | undefined> {
  const db = await openDb();
  const tx = db.transaction(BACKGROUND_STORE, "readonly");
  return requestToPromise(
    tx.objectStore(BACKGROUND_STORE).get(id) as IDBRequest<
      BackgroundRecord | undefined
    >,
  );
}

export async function deleteBackground(id: string): Promise<void> {
  await writeTransaction(BACKGROUND_STORE, (tx) => tx.objectStore(BACKGROUND_STORE).delete(id));
}

export async function getPendingRestore(): Promise<RestoreSnapshot | undefined> {
  const db = await openDb();
  const tx = db.transaction(RESTORE_STORE, "readonly");
  return requestToPromise(tx.objectStore(RESTORE_STORE).get(RESTORE_KEY) as IDBRequest<RestoreSnapshot | undefined>);
}

export async function beginRestore(snapshot: RestoreSnapshot): Promise<void> {
  await writeTransaction(RESTORE_STORE, (tx) => tx.objectStore(RESTORE_STORE).add(snapshot, RESTORE_KEY));
}

export async function clearPendingRestore(): Promise<void> {
  await writeTransaction(RESTORE_STORE, (tx) => tx.objectStore(RESTORE_STORE).delete(RESTORE_KEY));
}

export async function commitRestore(
  records: BookRecord[],
  fonts: FontRecord[],
  backgrounds: BackgroundRecord[],
): Promise<void> {
  await writeTransaction([STORE, FONT_STORE, BACKGROUND_STORE, RESTORE_STORE], (tx) => {
    for (const record of records) tx.objectStore(STORE).put(record);
    for (const font of fonts) tx.objectStore(FONT_STORE).put(font);
    for (const background of backgrounds) tx.objectStore(BACKGROUND_STORE).put(background);
    tx.objectStore(RESTORE_STORE).delete(RESTORE_KEY);
  });
}
