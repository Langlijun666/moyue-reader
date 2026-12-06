import { useMemo } from "react";
import type { BookMeta, VolumeIdentity } from "../types";
import type { ShelfSerialControls } from "../components/FullShelf";
import { bookLinks, indexStoreBooks, storeKey, type StoreEntry } from "./storeCatalog";
import { resolveSerialSource, serialEntryForBook, type SerialEntry } from "./serialSources";
import { legacySerialCandidate } from "./serialLegacy";
import { useSerialFollows } from "./useSerialFollows";
import { useStoreDownloads } from "./useStoreDownloads";
import type { StoreImportProps } from "./storeDownloads";
import { IS_ONLINE_EDITION } from "../edition";

function useOnlineShelf(
  books: BookMeta[], onImport: StoreImportProps["onImport"],
  applyUpdate: (entry: SerialEntry, ids: string[], files: { file: File; identity?: VolumeIdentity }[], signal: AbortSignal,
    legacy?: { groupId?: string }) =>
    Promise<{ bookId: string; changed: boolean }>,
  notify: (text: string) => void,
) {
  const downloads = useStoreDownloads(onImport);
  const serial = useSerialFollows(books, true);
  const shelf = useMemo(() => indexStoreBooks(books), [books]);

  const acquire = (entry: StoreEntry, action: "link" | "update" = "update") => {
    if (entry.source === "gutenberg") return;
    const key = storeKey(entry);
    const installed = shelf.get(key);
    const legacy = action === "link" && !installed ? legacySerialCandidate(books, entry) : undefined;
    if (action === "link" && !legacy) {
      notify("当前书架没有可关联的旧版。");
      return;
    }
    const ids = legacy?.ids ?? installed?.ids;
    if (!ids || (!legacy && (!serial.follows[key] || installed?.imported !== installed?.total))) {
      notify("请先将这本书完整放进书架并开启追更。");
      return;
    }
    if (downloads.jobs.some((job) => job.entry.source === entry.source && job.phase === "active")) {
      notify("此书源还有下载任务，请稍后再试。");
      return;
    }
    void downloads.start(entry, {
      action,
      resolve: () => legacy ? resolveSerialSource(entry) : serial.resolveForUpdate(key),
      apply: async (remote, files, signal) => {
        const result = await applyUpdate(remote, ids, files, signal, legacy);
        if (legacy) {
          serial.followLinked(remote);
          notify(`《${entry.title}》的旧版已关联书源`);
        } else {
          serial.markApplied(remote);
          notify(result.changed ? `《${entry.title}》的新内容已加入原书` : `《${entry.title}》已与书源核对`);
        }
        return result;
      },
    });
  };

  const forEntry = (entry: StoreEntry): ShelfSerialControls | undefined => {
    const key = storeKey(entry);
    const installed = shelf.get(key);
    if (entry.source === "gutenberg" || !installed || installed.imported !== installed.total) return;
    const follow = serial.follows[key];
    const job = downloads.jobs.find((item) => item.serialAction && storeKey(item.entry) === key);
    return {
      following: Boolean(follow),
      checking: serial.checking.has(key),
      updating: job?.phase === "active",
      updateLabel: follow?.available ? "书源有更新" : follow?.unversioned ? "手动核对正文" :
        follow?.needsBaseline ? "核对本地版本" : undefined,
      error: serial.errors[key] || (follow && job?.phase === "failed" ? job.error : undefined),
      checkedAt: follow?.checkedAt,
      onToggle: () => {
        if (follow && job?.phase === "active") downloads.cancel(job.entry);
        if (job && job.phase !== "active") downloads.dismiss(job.entry);
        serial.toggle(entry);
      },
      onCheck: () => { void serial.check(key); },
      onUpdate: () => acquire(entry),
    };
  };

  const forShelf = (members: BookMeta[]) => {
    let first: ShelfSerialControls | undefined;
    for (const book of members) {
      for (const link of bookLinks(book)) {
        const entry = serialEntryForBook(book, link);
        if (!entry || !shelf.get(storeKey(entry))?.ids.includes(book.id)) continue;
        const controls = forEntry(entry);
        if (controls?.following) return controls;
        first ??= controls;
      }
    }
    return first;
  };
  const canLinkLegacy = (entry: StoreEntry) => !shelf.has(storeKey(entry)) && Boolean(legacySerialCandidate(books, entry));
  const sourceSearchTitle = (members: BookMeta[]) => {
    const book = members[0];
    if (!book || (book.format !== "epub" && book.format !== "txt")) return;
    const links = members.flatMap(bookLinks);
    const link = links.find((item) => item.source !== "gutenberg");
    if (links.length && !link) return;
    return (link?.title || book.groupTitle || book.title).trim().replace(/^《(.+)》$/u, "$1");
  };
  return { downloads, shelf, forEntry, forShelf, acquire, canLinkLegacy, sourceSearchTitle };
}

export type OnlineShelf = ReturnType<typeof useOnlineShelf>;
// The edition is fixed at build time. Local does not mount the store or the follow checker.
export const useEditionShelf = IS_ONLINE_EDITION ? useOnlineShelf : () => undefined;
