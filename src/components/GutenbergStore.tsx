import { useCallback, useEffect, useRef, useState } from "react";
import { searchGutenberg, type GutenbergBook } from "../lib/gutenbergStore";
import type { StoreEntry } from "../lib/storeCatalog";
import { Icon } from "./Icons";

interface GutenbergStoreProps {
  onSelect: (book: StoreEntry) => void;
  onRead: (book: StoreEntry) => void;
  readLabel: (book: StoreEntry) => string;
}

export function GutenbergStore({ onSelect, onRead, readLabel }: GutenbergStoreProps) {
  const [query, setQuery] = useState("");
  const [books, setBooks] = useState<GutenbergBook[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const activeTerm = useRef("adventure");
  const loadedTerm = useRef<string | null>(null);

  const search = useCallback(async (value: string) => {
    const term = value.trim() || "adventure";
    const searchId = ++request.current;
    activeTerm.current = term;
    setBusy(true);
    setError(null);
    if (loadedTerm.current !== term) {
      loadedTerm.current = null;
      setBooks([]);
    }
    try {
      const results = await searchGutenberg(term);
      if (searchId === request.current) {
        loadedTerm.current = term;
        setBooks(results);
      }
    } catch (searchError) {
      if (searchId === request.current) {
        setError(searchError instanceof Error ? searchError.message : String(searchError));
      }
    } finally {
      if (searchId === request.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    void search("adventure");
    return () => { request.current += 1; };
  }, [search]);

  return (
    <>
      <div className="store-source-search">
        <form className="online-store__search" onSubmit={(event) => {
          event.preventDefault();
          void search(query);
        }}>
          <input
            aria-label="搜索公版书"
            value={query}
            placeholder="仅搜公版书 · 书名或作者"
            onChange={(event) => setQuery(event.target.value)}
          />
          <button className="button button--ghost" type="submit" disabled={busy || !query.trim()} aria-label="搜索公版书">
            {busy ? "正在找书…" : "搜索"}
          </button>
          <button type="button" className="icon-button" aria-label="刷新公版书城" title="刷新当前列表"
            disabled={busy} onClick={() => void search(activeTerm.current)}>
            <Icon name="refresh" size={15} />
          </button>
        </form>
        <p role="status">{busy ? (books.length ? "正在刷新…" : "正在加载公版书…") : "Project Gutenberg 公版书，下载后可离线阅读。"}</p>
      </div>
      {error ? (
        <div className="store-error" role="status">
          <p>{error}</p>
          <button type="button" className="text-button" onClick={() => void search(activeTerm.current)}>重试加载</button>
        </div>
      ) : null}
      <div className="online-store__grid" aria-busy={busy}>
        {books.map((book) => {
          const entry = { ...book, source: "gutenberg" } as const;
          return (
            <article className="online-book-card" key={book.id}>
              <div className="online-book-card__cover">
                {book.cover ? <img src={book.cover} alt="" loading="lazy" /> : <span>墨阅</span>}
              </div>
              <div className="online-book-card__body">
                <strong><button className="text-button" onClick={() => onSelect(entry)}>{book.title}</button></strong>
                <small>{book.author}</small>
                <button className="text-button" onClick={() => onRead(entry)}>{readLabel(entry)}</button>
              </div>
            </article>
          );
        })}
      </div>
      {!busy && !books.length && !error ? <p className="online-store__empty">没有找到相关公版书。</p> : null}
    </>
  );
}
