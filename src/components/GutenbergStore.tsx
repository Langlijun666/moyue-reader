import { useCallback, useEffect, useRef, useState } from "react";
import { searchGutenberg, type GutenbergBook } from "../lib/gutenbergStore";
import type { StoreEntry } from "../lib/storeCatalog";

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

  const search = useCallback(async (value: string) => {
    const term = value.trim() || "adventure";
    const searchId = ++request.current;
    setQuery(term);
    setBusy(true);
    setError(null);
    try {
      const results = await searchGutenberg(term);
      if (searchId === request.current) setBooks(results);
    } catch (searchError) {
      if (searchId === request.current) {
        setBooks([]);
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
      <div className="online-store__hero">
        <span className="eyebrow">PUBLIC DOMAIN</span>
        <h2>从公版书里，<br />挑一本开始。</h2>
        <form className="online-store__search" onSubmit={(event) => {
          event.preventDefault();
          void search(query);
        }}>
          <input
            aria-label="搜索公版书"
            value={query}
            placeholder="搜索作者、书名，例如 Alice、Shakespeare"
            onChange={(event) => setQuery(event.target.value)}
          />
          <button className="button button--primary" disabled={busy}>{busy ? "正在找书…" : "搜索"}</button>
        </form>
        <p>来源：Project Gutenberg · 公版书免费阅读，请保留来源信息。</p>
      </div>
      {error ? (
        <div className="store-error" role="status">
          <p>{error}</p>
          <button type="button" className="text-button" onClick={() => void search(query)}>重试加载</button>
        </div>
      ) : null}
      <div className="online-store__grid">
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
