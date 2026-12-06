import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "./Icons";
import { prefersReducedMotion } from "../lib/motion";
import {
  WENKU8_FEEDS,
  loadWenku8Feed,
  searchWenku8,
  type Wenku8Book,
  type Wenku8FeedResult,
} from "../lib/wenku8Store";
import type { StoreEntry } from "../lib/storeCatalog";

const SKELETON_COUNT = 10;

function errorMessage(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.trim()) return error;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

export function Wenku8Store({ onSelect }: { onSelect: (book: StoreEntry) => void }) {
  const [feed, setFeed] = useState<string>(WENKU8_FEEDS[0].id);
  const [page, setPage] = useState(1);
  const [books, setBooks] = useState<Wenku8Book[]>([]);
  const [feedTitle, setFeedTitle] = useState("最近更新");
  const [hasNext, setHasNext] = useState(false);
  const [mode, setMode] = useState<"feed" | "search">("feed");
  const [term, setTerm] = useState("");
  const [appliedTerm, setAppliedTerm] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const loadedKey = useRef<string | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const applyResult = useCallback((result: Wenku8FeedResult) => {
    setBooks(result.books);
    setHasNext(result.hasNext);
    setPage(result.page);
  }, []);

  const loadFeed = useCallback(
    async (feedId: string, targetPage: number) => {
      const request = requestRef.current + 1;
      requestRef.current = request;
      const key = `feed:${feedId}:${targetPage}`;
      const definition = WENKU8_FEEDS.find((item) => item.id === feedId) ?? WENKU8_FEEDS[0];
      setMode("feed");
      setFeed(feedId);
      setFeedTitle(definition.label);
      setPage(targetPage);
      setLoading(true);
      setError(null);
      if (loadedKey.current !== key) {
        loadedKey.current = null;
        setBooks([]);
      }
      try {
        const result = await loadWenku8Feed(definition.path, targetPage);
        if (requestRef.current !== request) return;
        loadedKey.current = `feed:${feedId}:${result.page}`;
        applyResult(result);
      } catch (loadError) {
        if (requestRef.current !== request) return;
        setError(errorMessage(loadError, "轻小说目录加载失败，请稍后再试"));
      } finally {
        if (requestRef.current === request) setLoading(false);
      }
    },
    [applyResult],
  );

  const runSearch = useCallback(async (value: string) => {
    const keyword = value.trim();
    if (!keyword) return;
    const request = requestRef.current + 1;
    requestRef.current = request;
    const key = `search:${keyword}`;
    setMode("search");
    setAppliedTerm(keyword);
    setFeedTitle(`“${keyword}”的搜索结果`);
    setLoading(true);
    setError(null);
    if (loadedKey.current !== key) {
      loadedKey.current = null;
      setBooks([]);
    }
    try {
      const result = await searchWenku8(keyword);
      if (requestRef.current !== request) return;
      loadedKey.current = key;
      applyResult(result);
    } catch (searchError) {
      if (requestRef.current !== request) return;
      setError(errorMessage(searchError, "搜索轻小说失败，请稍后再试"));
    } finally {
      if (requestRef.current === request) setLoading(false);
    }
  }, [applyResult]);

  useEffect(() => {
    void loadFeed(WENKU8_FEEDS[0].id, 1);
    return () => { requestRef.current += 1; };
  }, [loadFeed]);

  const changePage = (target: number) => {
    if (loading || target < 1 || target === page || (target > page && !hasNext)) return;
    void loadFeed(feed, target);
    gridRef.current?.scrollIntoView({ behavior: prefersReducedMotion() ? "instant" : "smooth", block: "start" });
  };

  return (
    <div className="book-store wenku8-store">
      <div className="store-source-search">
        <form
          className="online-store__search"
          onSubmit={(event) => {
            event.preventDefault();
            void runSearch(term);
          }}
        >
          <input
            value={term}
            placeholder="仅搜轻小说文库 · 书名或作者"
            aria-label="搜索轻小说文库"
            onChange={(event) => setTerm(event.target.value)}
          />
          <button className="button button--ghost" type="submit" disabled={loading || !term.trim()} aria-label="搜索轻小说文库">
            <Icon name="search" size={16} />
            {mode === "search" && loading ? "正在搜索…" : "搜索"}
          </button>
        </form>
        <p>
          书目和 EPUB 由 Wenku8 OPDS 提供，部分书目可能无法下载。
        </p>
      </div>

      <div className="store-cats" role="tablist" aria-label="轻小说榜单">
        {WENKU8_FEEDS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={mode === "feed" && feed === item.id}
            className={mode === "feed" && feed === item.id ? "is-active" : ""}
            onClick={() => {
              if (mode === "feed" && feed === item.id) return;
              setTerm("");
              void loadFeed(item.id, 1);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="store-bar">
        <div className="store-bar__title">
          <h3>{feedTitle}</h3>
          <span role="status">
            {loading
              ? books.length ? "正在刷新…" : "正在加载…"
              : mode === "search"
                ? `找到 ${books.length} 本`
                : `第 ${page} 页`}
          </span>
          <button type="button" className="icon-button" aria-label="刷新轻小说文库" title="刷新当前列表"
            disabled={loading} onClick={() => mode === "search" ? void runSearch(appliedTerm) : void loadFeed(feed, page)}>
            <Icon name="refresh" size={15} />
          </button>
        </div>
        {mode === "feed" ? (
          <div className="store-pager">
            <button
              type="button"
              className="icon-button"
              aria-label="上一页"
              disabled={loading || page <= 1}
              onClick={() => changePage(page - 1)}
            >
              <Icon name="left" size={16} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="下一页"
              disabled={loading || !hasNext}
              onClick={() => changePage(page + 1)}
            >
              <Icon name="right" size={16} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="text-button store-bar__back"
            onClick={() => {
              setTerm("");
              void loadFeed(feed, 1);
            }}
          >
            返回榜单
          </button>
        )}
      </div>

      {error ? (
        <div className="store-error">
          <p>{error}</p>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              if (mode === "search") void runSearch(appliedTerm);
              else void loadFeed(feed, page);
            }}
          >
            重新加载
          </button>
        </div>
      ) : null}

      <div className="online-store__grid" ref={gridRef} aria-busy={loading}>
        {loading && books.length === 0
          ? Array.from({ length: SKELETON_COUNT }, (_, index) => (
              <div
                className="online-book-card store-card store-card--skeleton"
                key={`skeleton-${index}`}
                aria-hidden="true"
              >
                <div className="online-book-card__cover" />
                <div className="online-book-card__body">
                  <span className="store-skeleton__line" />
                  <span className="store-skeleton__line store-skeleton__line--short" />
                </div>
              </div>
            ))
          : null}

        {books.map((book) => (
          <article
            key={book.id}
            className="online-book-card store-card"
            role="button"
            tabIndex={0}
            aria-label={`${book.title}${book.author ? `，${book.author}` : ""}`}
            onClick={() => onSelect({ ...book, source: "wenku8" })}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelect({ ...book, source: "wenku8" });
              }
            }}
          >
            <div className="online-book-card__cover store-card__cover">
              {book.coverUrl ? (
                <img src={book.coverUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
              ) : (
                <span className="store-card__fallback">{book.title}</span>
              )}
            </div>
            <div className="online-book-card__body">
              <strong title={book.title}>{book.title}</strong>
              <small>{book.author || "作者未知"}</small>
            </div>
          </article>
        ))}
      </div>

      {!loading && books.length === 0 && !error ? (
        <p className="online-store__empty">
          {mode === "search" ? "没有找到这本轻小说，换个书名或作者试试。" : "这个榜单暂时没有书。"}
        </p>
      ) : null}

      {mode === "feed" && !loading && !error && books.length > 0 ? (
        <div className="store-pager store-pager--bottom">
          <button
            type="button"
            className="button button--ghost"
            disabled={page <= 1}
            onClick={() => changePage(page - 1)}
          >
            <Icon name="left" size={14} />
            上一页
          </button>
          <span className="store-pager__label">第 {page} 页</span>
          <button
            type="button"
            className="button button--ghost"
            disabled={!hasNext}
            onClick={() => changePage(page + 1)}
          >
            下一页
            <Icon name="right" size={14} />
          </button>
        </div>
      ) : null}

    </div>
  );
}
