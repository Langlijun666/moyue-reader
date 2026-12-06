import type { BookMeta, StoreBookLink } from "../types";
import { loadBookDetail, STORE_ORIGIN } from "./onlineStore";
import { bookLinks, indexStoreBooks, storeKey, type StoreEntry } from "./storeCatalog";
import { searchWenku8 } from "./wenku8Store";

export type SerialEntry = Exclude<StoreEntry, { source: "gutenberg" }>;

function lookupEntry(source: StoreBookLink["source"], id: string, title: string, author: string): SerialEntry | undefined {
  if (!id || !title) return;
  if (source === "online" && /^\d+$/.test(id)) {
    return { source, id, title, author, url: `${STORE_ORIGIN}/${id}/`, key: `store-${id}`, status: "", category: "" };
  }
  if (source === "wenku8") return { source, id, title, author, epubUrl: "", summary: "" };
}

export function serialEntryForBook(book: BookMeta, link: StoreBookLink): SerialEntry | undefined {
  return lookupEntry(link.source, link.id, link.title || book.groupTitle || book.title, book.author);
}

export function serialRevision(entry: StoreEntry): string | undefined {
  if (entry.source === "wenku8") return entry.updated?.trim() || undefined;
  if (entry.source === "online" && entry.chapterCount && entry.chapterCount > 0 && entry.latest?.trim()) {
    return JSON.stringify([entry.chapterCount, entry.latest.trim()]);
  }
}

// A cached feed can temporarily serve an earlier date or a shorter directory.
export function compareSerialRevision(entry: SerialEntry, installed: string): number {
  const remote = serialRevision(entry);
  if (!remote || remote === installed) return 0;
  if (entry.source === "wenku8") {
    const downloadedAt = Date.parse(installed);
    const upstreamAt = Date.parse(remote);
    if (Number.isFinite(downloadedAt) && Number.isFinite(upstreamAt)) return Math.sign(upstreamAt - downloadedAt);
  } else {
    try {
      const baseline = JSON.parse(installed);
      if (Array.isArray(baseline) && typeof baseline[0] === "number" && entry.chapterCount) {
        return entry.chapterCount < baseline[0] ? -1 : 1;
      }
    } catch { /* A previous revision can use an opaque source marker. */ }
  }
  return 1;
}

export async function resolveSerialSource(seed: SerialEntry): Promise<SerialEntry> {
  if (seed.source === "online") {
    if (!/^\d+$/.test(seed.id)) throw new Error("书源编号无效");
    // Do not treat a cached chapter title as evidence from this check.
    const detail = await loadBookDetail(seed, true);
    if (!detail.chapterCount || !detail.latest) throw new Error("书源暂未返回这本书的目录");
    return { ...detail, source: "online" };
  }
  const result = await searchWenku8(seed.title);
  const match = result.books.find((book) => book.id === seed.id && book.epubUrl);
  if (!match) throw new Error("轻小说文库暂未找到相同编号的书目");
  return { ...match, source: "wenku8" };
}

// A revision is installed only when all parts of the local edition agree.
export function installedSerialRevisions(books: BookMeta[]): Map<string, string | undefined> {
  const shelf = indexStoreBooks(books);
  const result = new Map<string, string | undefined>();
  for (const book of books) {
    if (book.deletedAt) continue;
    for (const link of bookLinks(book)) {
      if (link.source !== "online" && link.source !== "wenku8") continue;
      const key = storeKey(link);
      const status = shelf.get(key);
      if (!status || status.imported !== status.total || !status.ids.includes(book.id) || link.total !== status.total) continue;
      const revision = link.revision;
      result.set(key, !result.has(key) || result.get(key) === revision ? revision : undefined);
    }
  }
  return result;
}

// Keep only the identity needed for a fresh lookup and the most recent
// observation. Covers, descriptions and temporary download URLs can be large.
export function serialPreference(entry: SerialEntry) {
  const { source, id, title, author } = entry;
  return source === "wenku8" ? { source, id, title, author, updated: entry.updated } :
    { source, id, title, author, latest: entry.latest, chapterCount: entry.chapterCount };
}

export function readSerialPreference(value: unknown): SerialEntry | undefined {
  if (!value || typeof value !== "object") return;
  const row = value as Record<string, unknown>;
  if ((row.source !== "online" && row.source !== "wenku8") ||
      typeof row.id !== "string" || typeof row.title !== "string" || typeof row.author !== "string") return;
  const entry = lookupEntry(row.source, row.id, row.title, row.author);
  if (entry?.source === "wenku8" && typeof row.updated === "string") entry.updated = row.updated;
  if (entry?.source === "online" && typeof row.latest === "string" &&
      typeof row.chapterCount === "number" && Number.isSafeInteger(row.chapterCount) && row.chapterCount > 0) {
    entry.latest = row.latest;
    entry.chapterCount = row.chapterCount;
  }
  return entry;
}
