import type { BookMeta } from "../types";
import type { StoreEntry } from "./storeCatalog";

function normalizedTitle(title: string) {
  return title.normalize("NFKC").trim().replace(/^《(.+)》$/u, "$1").trim().replace(/\s+/gu, " ").toLowerCase();
}

export interface LegacySerialCandidate {
  ids: string[];
  groupId?: string;
  title: string;
}

// Title matching proposes a candidate to the reader. Identity is established
// only after the subsequent content verification and successful transaction.
export function legacySerialCandidate(books: BookMeta[], entry: StoreEntry): LegacySerialCandidate | undefined {
  if (entry.source === "gutenberg") return;
  const title = normalizedTitle(entry.title);
  if (!title) return;
  const format = entry.source === "online" ? "txt" : "epub";
  const matches = books.filter((book) => !book.deletedAt && book.format === format &&
    normalizedTitle((book.groupId && book.groupTitle) || book.title) === title);
  const first = matches[0];
  if (!first || matches.some((book) => book.storeLinks?.length)) return;

  if (!first.groupId) return matches.length === 1 ? { ids: [first.id], title: first.title } : undefined;
  const groupId = first.groupId;
  if (matches.some((book) => book.groupId !== groupId) ||
      books.filter((book) => !book.deletedAt && book.groupId === groupId).length !== matches.length ||
      (format === "txt" && matches.length > 1)) return;
  matches.sort((a, b) => (a.volumeIndex ?? 0) - (b.volumeIndex ?? 0));
  if (matches.some((book, index) => book.volumeIndex !== index + 1)) return;
  return { ids: matches.map((book) => book.id), groupId, title: first.groupTitle || first.title };
}
