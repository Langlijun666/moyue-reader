import type { BookMeta, StoreBookLink, StoreSource } from "../types";
import { searchGutenberg, type GutenbergBook } from "./gutenbergStore";
import { searchStore, type StoreBook } from "./onlineStore";
import { searchWenku8, type Wenku8Book } from "./wenku8Store";

export const STORE_SOURCES: { id: StoreSource; label: string }[] = [
  { id: "online", label: "线上书城" },
  { id: "gutenberg", label: "公版书" },
  { id: "wenku8", label: "轻小说文库" },
];

export type StoreEntry =
  | (StoreBook & { source: "online" })
  | (GutenbergBook & { source: "gutenberg" })
  | (Wenku8Book & { source: "wenku8" });

export interface StoreShelfStatus {
  ids: string[];
  imported: number;
  total: number;
}

const WISHLIST_KEY = "moyue.storeWishlist.v1";

export function storeKey({ source, id }: Pick<StoreEntry, "source" | "id">): string {
  return `${source}:${id}`;
}

export function storeCover(entry: StoreEntry): string | undefined {
  return entry.source === "wenku8" ? entry.coverUrl : entry.cover;
}

export function storeSourceLabel(source: StoreSource): string {
  return STORE_SOURCES.find((item) => item.id === source)?.label ?? source;
}

export function storeShelfLabel(status?: StoreShelfStatus): string | undefined {
  if (!status) return;
  return status.imported === status.total ? "已在书架" : `已入库 ${status.imported}/${status.total} 卷`;
}

function validSource(value: unknown): value is StoreSource {
  return STORE_SOURCES.some((item) => item.id === value);
}

function isStoreEntry(value: unknown): value is StoreEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  if (!validSource(entry.source) || typeof entry.id !== "string" || !entry.id ||
      typeof entry.title !== "string" || typeof entry.author !== "string") return false;
  if (entry.source === "online") return typeof entry.url === "string";
  return typeof (entry.source === "wenku8" ? entry.epubUrl : entry.epub) === "string";
}

export function loadStoreWishlist(): StoreEntry[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(WISHLIST_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isStoreEntry) : [];
  } catch {
    return [];
  }
}

export function saveStoreWishlist(entries: StoreEntry[]): void {
  localStorage.setItem(WISHLIST_KEY, JSON.stringify(entries));
}

export async function searchStoreSource(source: StoreSource, query: string): Promise<StoreEntry[]> {
  if (source === "online") return (await searchStore(query)).map((book) => ({ ...book, source }));
  if (source === "gutenberg") return (await searchGutenberg(query)).map((book) => ({ ...book, source }));
  return (await searchWenku8(query)).books.map((book) => ({ ...book, source }));
}

export function bookLinks(book: BookMeta): StoreBookLink[] {
  return Array.isArray(book.storeLinks) ? book.storeLinks.filter((link) =>
    link && validSource(link.source) && typeof link.id === "string" && link.id &&
    (link.group === undefined || typeof link.group === "string") &&
    (link.title === undefined || typeof link.title === "string") &&
    (link.revision === undefined || typeof link.revision === "string") &&
    Number.isSafeInteger(link.part) && Number.isSafeInteger(link.total) && link.part > 0 && link.part <= link.total,
  ) : [];
}

export function linkStoreBook<T extends BookMeta>(book: T, link?: StoreBookLink): T {
  if (!link) return book;
  const links = bookLinks(book);
  const index = links.findIndex((existing) =>
    storeKey(existing) === storeKey(link) && existing.group === link.group &&
    existing.part === link.part && existing.total === link.total);
  if (index >= 0) {
    const existing = links[index];
    const title = link.title || existing.title;
    const revision = link.revision ?? existing.revision;
    if (existing.title === title && existing.revision === revision) return book;
    return { ...book, storeLinks: links.map((item, i) => i === index ? { ...item, title, revision } : item) };
  }
  return { ...book, storeLinks: [...links, link] };
}

export function indexStoreBooks(books: BookMeta[]): Map<string, StoreShelfStatus> {
  const groups = new Map<string, Map<string, { ids: Set<string>; parts: Set<number>; total: number }>>();
  for (const book of books) {
    if (book.deletedAt) continue;
    for (const link of bookLinks(book)) {
      const key = storeKey(link);
      let editions = groups.get(key);
      if (!editions) groups.set(key, editions = new Map());
      const editionKey = JSON.stringify([link.group, link.total]);
      let edition = editions.get(editionKey);
      if (!edition) editions.set(editionKey, edition = { ids: new Set(), parts: new Set(), total: link.total });
      edition.ids.add(book.id);
      edition.parts.add(link.part);
    }
  }
  const result = new Map<string, StoreShelfStatus>();
  for (const [key, editions] of groups) {
    for (const edition of editions.values()) {
      const current = result.get(key);
      if (!current || edition.parts.size / edition.total > current.imported / current.total) {
        result.set(key, { ids: [...edition.ids], imported: edition.parts.size, total: edition.total });
      }
    }
  }
  return result;
}
