import { useEffect, useMemo, useRef, useState } from "react";
import type { BookMeta, StoreSource } from "../types";
import {
  indexStoreBooks, loadStoreWishlist, saveStoreWishlist, STORE_SOURCES, storeKey, type StoreEntry,
} from "../lib/storeCatalog";
import type { StoreImportProps } from "../lib/storeDownloads";
import { useStoreDownloads, type StoreDownloadJob } from "../lib/useStoreDownloads";
import { Icon } from "./Icons";
import { GutenbergStore } from "./GutenbergStore";
import { BookStore } from "./BookStore";
import { Wenku8Store } from "./Wenku8Store";
import { StoreBookDetail } from "./StoreBookDetail";
import { StoreEntries, StoreSearch } from "./StoreCatalogViews";
import { StoreDownloadPanel, StoreJobStatus } from "./StoreDownloadPanel";

interface OnlineLibraryProps {
  open: boolean;
  downloadsOpen: boolean;
  books: BookMeta[];
  onClose: () => void;
  onCloseDownloads: () => void;
  onImport: StoreImportProps["onImport"];
  onOpenBooks: (ids: string[]) => void;
}

type StoreView = StoreSource | "search" | "wishlist";

const VIEWS: { id: StoreView; label: string }[] = [
  ...STORE_SOURCES,
  { id: "search", label: "跨书源搜索" },
  { id: "wishlist", label: "想读" },
];

export function OnlineLibrary({
  open, downloadsOpen, books, onClose, onCloseDownloads, onImport, onOpenBooks,
}: OnlineLibraryProps) {
  const [view, setView] = useState<StoreView>("online");
  const [visited, setVisited] = useState<StoreView[]>([]);
  const [detail, setDetail] = useState<StoreEntry | null>(null);
  const [wishlist, setWishlist] = useState(loadStoreWishlist);
  const [wishlistError, setWishlistError] = useState(false);
  const shelf = useMemo(() => indexStoreBooks(books), [books]);
  const { jobs, start, cancel, dismiss } = useStoreDownloads(onImport);

  // A completed background job must not pull the reader away from another view.
  const context = useRef({ open, view, detail, downloadsOpen, revision: 0 });
  const previous = context.current;
  if (open !== previous.open || view !== previous.view || detail !== previous.detail || downloadsOpen !== previous.downloadsOpen) {
    context.current = { open, view, detail, downloadsOpen, revision: previous.revision + 1 };
  }

  useEffect(() => {
    if (open) setVisited((previous) => previous.includes(view) ? previous : [...previous, view]);
  }, [open, view]);

  useEffect(() => {
    if (!downloadsOpen && !(open && detail)) return;
    const closeOverlay = (event: Event) => {
      event.preventDefault();
      if (downloadsOpen) onCloseDownloads();
      else setDetail(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeOverlay(event);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("moyue:android-back", closeOverlay);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("moyue:android-back", closeOverlay);
    };
  }, [open, detail, downloadsOpen, onCloseDownloads]);

  const isBusy = (source: StoreSource) => jobs.some((job) => job.entry.source === source && job.phase === "active");
  const download = async (entry: StoreEntry, openAfter: boolean) => {
    const { revision } = context.current;
    const bookId = await start(entry);
    if (bookId && openAfter && context.current.open && !context.current.downloadsOpen && revision === context.current.revision) {
      onOpenBooks([bookId]);
    }
  };

  const retry = (job: StoreDownloadJob) => { void download(job.entry, false); };
  const onCancel = (job: StoreDownloadJob) => cancel(job.entry);
  const onDismiss = (job: StoreDownloadJob) => dismiss(job.entry);
  const select = (entry: StoreEntry) => {
    setWishlistError(false);
    setDetail(entry);
  };
  const read = (entry: StoreEntry) => {
    const installed = shelf.get(storeKey(entry));
    if (installed) onOpenBooks(installed.ids);
    else if (isBusy(entry.source)) select(entry);
    else void download(entry, true);
  };
  const toggleSaved = (entry: StoreEntry) => {
    const key = storeKey(entry);
    const existing = wishlist.some((book) => storeKey(book) === key);
    const next = existing ? wishlist.filter((book) => storeKey(book) !== key) : [entry, ...wishlist];
    try {
      saveStoreWishlist(next);
      setWishlist(next);
      setWishlistError(false);
    } catch {
      setWishlistError(true);
    }
  };

  const detailShelf = detail ? shelf.get(storeKey(detail)) : undefined;
  const job = detail && jobs.find((item) => storeKey(item.entry) === storeKey(detail) &&
    (item.phase !== "done" || (detailShelf && detailShelf.imported === detailShelf.total)));
  const gutenbergJob = jobs.find((item) => item.entry.source === "gutenberg");

  return (
    <>
      <section className="online-store" role="dialog" aria-label="书城" hidden={!open} style={open ? undefined : { display: "none" }}>
        <header className="online-store__head">
          <div className="store-source" role="tablist" aria-label="书城来源">
            {VIEWS.map((item) => (
              <button key={item.id} type="button" role="tab" aria-selected={view === item.id}
                className={view === item.id ? "is-active" : ""}
                onClick={() => {
                  setDetail(null);
                  setView(item.id);
                }}>
                {item.label}
              </button>
            ))}
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="返回书架">
            <Icon name="x" size={18} />
          </button>
        </header>

        {visited.map((id) => (
          <div key={id} hidden={view !== id} style={{ display: view === id ? "contents" : "none" }}>
            {id === "online" ? <BookStore onSelect={select} /> : null}
            {id === "wenku8" ? <Wenku8Store onSelect={select} /> : null}
            {id === "gutenberg" ? (
              <>
                {gutenbergJob && !detail ? (
                  <div className="store-gutenberg-job">
                    <StoreJobStatus job={gutenbergJob} onCancel={onCancel} onRetry={retry} onDismiss={onDismiss}
                      canRetry={!isBusy("gutenberg")} />
                  </div>
                ) : null}
                <GutenbergStore onSelect={select} onRead={read} readLabel={(entry) =>
                  shelf.has(storeKey(entry)) ? "打开阅读 →" : "下载 EPUB →"} />
              </>
            ) : null}
            {id === "search" ? <StoreSearch onSelect={select} shelf={shelf} /> : null}
            {id === "wishlist" ? (
              <div className="store-catalog">
                <h2>想读</h2>
                {wishlist.length
                  ? <StoreEntries entries={wishlist} onSelect={select} shelf={shelf} />
                  : <p className="store-catalog__empty">还没有收藏。打开一本书的详情，点击「加入想读」。</p>}
              </div>
            ) : null}
          </div>
        ))}

        {open && detail ? (
          <StoreBookDetail
            key={storeKey(detail)}
            book={detail}
            shelf={detailShelf}
            saved={wishlist.some((entry) => storeKey(entry) === storeKey(detail))}
            busy={isBusy(detail.source)}
            job={job ?? undefined}
            wishlistError={wishlistError}
            onClose={() => setDetail(null)}
            onToggleSaved={toggleSaved}
            onRead={() => read(detail)}
            onDownload={(entry, openAfter) => void download(entry, openAfter)}
            onCancel={onCancel}
            onRetry={retry}
            onDismiss={onDismiss}
          />
        ) : null}
      </section>
      <StoreDownloadPanel open={downloadsOpen} onClose={onCloseDownloads} jobs={jobs}
        onCancel={onCancel} onRetry={retry} onDismiss={onDismiss} />
    </>
  );
}
