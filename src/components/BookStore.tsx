import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "./Icons";
import { prefersReducedMotion } from "../lib/motion";
import type { StoreEntry } from "../lib/storeCatalog";
import {
  STORE_CATEGORIES,
  loadCategory,
  searchStore,
  type StoreBook,
} from "../lib/onlineStore";

function errorMessage(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.trim()) return error;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

const SKELETON_COUNT = 10;

export function BookStore({ onSelect }: { onSelect: (book: StoreEntry) => void }) {
  const [category, setCategory] = useState<string>(STORE_CATEGORIES[0].id);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [totalPages, setTotalPages] = useState(1);
  const [books, setBooks] = useState<StoreBook[]>([]);
  const [mode, setMode] = useState<"shelf" | "search">("shelf");
  const [term, setTerm] = useState("");
  const [appliedTerm, setAppliedTerm] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const loadedKey = useRef<string | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  // Escape restores the input and blurs it; the blur must not commit the value
  // that was typed before the restore.
  const skipPageCommitRef = useRef(false);

  useEffect(() => {
    setPageInput(String(page));
  }, [page]);

  const loadShelf = useCallback(async (categoryId: string, targetPage: number) => {
    const request = requestRef.current + 1;
    requestRef.current = request;
    const key = `category:${categoryId}:${targetPage}`;
    setMode("shelf");
    setPage(targetPage);
    setLoading(true);
    setError(null);
    if (loadedKey.current !== key) {
      loadedKey.current = null;
      setBooks([]);
    }
    try {
      const shelf = await loadCategory(categoryId, targetPage);
      if (requestRef.current !== request) return;
      loadedKey.current = `category:${categoryId}:${shelf.page}`;
      setBooks(shelf.books);
      setPage(shelf.page);
      setTotalPages(shelf.totalPages);
    } catch (loadError) {
      if (requestRef.current !== request) return;
      setError(errorMessage(loadError, "书城加载失败，请检查网络后重试"));
    } finally {
      if (requestRef.current === request) setLoading(false);
    }
  }, []);

  const runSearch = useCallback(async (value: string) => {
    const keyword = value.trim();
    if (!keyword) return;
    const request = requestRef.current + 1;
    requestRef.current = request;
    const key = `search:${keyword}`;
    setMode("search");
    setAppliedTerm(keyword);
    setLoading(true);
    setError(null);
    if (loadedKey.current !== key) {
      loadedKey.current = null;
      setBooks([]);
    }
    try {
      const results = await searchStore(keyword);
      if (requestRef.current !== request) return;
      loadedKey.current = key;
      setBooks(results);
    } catch (searchError) {
      if (requestRef.current !== request) return;
      setError(errorMessage(searchError, "搜索失败，请稍后再试"));
    } finally {
      if (requestRef.current === request) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadShelf(STORE_CATEGORIES[0].id, 1);
    return () => { requestRef.current += 1; };
  }, [loadShelf]);

  const changePage = (targetPage: number) => {
    if (loading || targetPage < 1 || targetPage > totalPages || targetPage === page) return;
    void loadShelf(category, targetPage);
    gridRef.current?.scrollIntoView({ behavior: prefersReducedMotion() ? "instant" : "smooth", block: "start" });
  };

  const resolvePageInput = (): number | null => {
    const trimmed = pageInput.trim();
    if (!trimmed) return null;
    const value = Number(trimmed);
    if (!Number.isFinite(value)) return null;
    return Math.min(totalPages, Math.max(1, Math.round(value)));
  };

  const commitPageInput = () => {
    const target = resolvePageInput();
    if (target === null) {
      setPageInput(String(page));
      return;
    }
    setPageInput(String(target));
    changePage(target);
  };

  // Pager buttons start from whatever is typed in the page box, so "下一页"
  // while "5" is typed goes to 6 in a single request.
  const stepPage = (delta: number) => {
    const base = resolvePageInput() ?? page;
    setPageInput(String(base));
    changePage(base + delta);
  };

  const categoryName =
    STORE_CATEGORIES.find((item) => item.id === category)?.name ?? "全部";
  const title = mode === "search" ? `“${appliedTerm}”的搜索结果` : `${categoryName} · 最新`;

  return (
    <div className="book-store">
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
            placeholder="仅搜线上书城 · 需完整书名"
            aria-label="搜索线上书城"
            onChange={(event) => setTerm(event.target.value)}
          />
          <button className="button button--ghost" type="submit" disabled={loading || !term.trim()} aria-label="搜索线上书城">
            <Icon name="search" size={16} />
            {mode === "search" && loading ? "正在搜索…" : "搜索"}
          </button>
        </form>
        <p>
          第三方书源，下载为 TXT 后保存到本地书架。
        </p>
      </div>

      <div className="store-cats" role="tablist" aria-label="小说分类">
        {STORE_CATEGORIES.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={mode === "shelf" && category === item.id}
            className={mode === "shelf" && category === item.id ? "is-active" : ""}
            onClick={() => {
              if (category === item.id && mode === "shelf") return;
              setCategory(item.id);
              void loadShelf(item.id, 1);
            }}
          >
            {item.name}
          </button>
        ))}
      </div>

      <div className="store-bar">
        <div className="store-bar__title">
          <h3>{title}</h3>
          <span role="status">
            {loading
              ? books.length ? "正在刷新…" : "正在加载…"
              : mode === "search"
                ? `找到 ${books.length} 本`
                : `第 ${page} / ${totalPages} 页`}
          </span>
          <button type="button" className="icon-button" aria-label="刷新线上书城" title="刷新当前列表"
            disabled={loading} onClick={() => mode === "search" ? void runSearch(appliedTerm) : void loadShelf(category, page)}>
            <Icon name="refresh" size={15} />
          </button>
        </div>
        {mode === "shelf" ? (
          <div className="store-pager">
            <button
              type="button"
              className="icon-button"
              aria-label="上一页"
              data-pager-step="prev"
              disabled={loading || page <= 1}
              onClick={() => stepPage(-1)}
            >
              <Icon name="left" size={16} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="下一页"
              data-pager-step="next"
              disabled={loading || page >= totalPages}
              onClick={() => stepPage(1)}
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
              void loadShelf(category, 1);
            }}
          >
            返回分类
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
              else void loadShelf(category, page);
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
            key={book.key}
            className="online-book-card store-card"
            role="button"
            tabIndex={0}
            aria-label={`${book.title}${book.author ? `，${book.author}` : ""}`}
            onClick={() => onSelect({ ...book, source: "online" })}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelect({ ...book, source: "online" });
              }
            }}
          >
            <div
              className={`online-book-card__cover store-card__cover${
                book.cover ? "" : " is-fallback"
              }`}
            >
              {book.cover ? (
                <img src={book.cover} alt="" loading="lazy" />
              ) : (
                <span className="store-card__fallback">{book.title}</span>
              )}
              {book.status ? (
                <em
                  className={`store-card__status${book.status === "已完结" ? " is-done" : ""}`}
                >
                  {book.status}
                </em>
              ) : null}
            </div>
            <div className="online-book-card__body">
              <strong title={book.title}>{book.title}</strong>
              <small>
                {book.author}
                {book.category ? ` · ${book.category.replace(/小说$/, "")}` : ""}
              </small>
            </div>
          </article>
        ))}
      </div>

      {!loading && books.length === 0 && !error ? (
        <p className="online-store__empty">
          {mode === "search" ? "没有找到这本书，站点只支持完整书名搜索。" : "这个分类暂时没有书。"}
        </p>
      ) : null}

      {mode === "shelf" && !loading && !error && books.length > 0 ? (
        <div className="store-pager store-pager--bottom">
          <button
            type="button"
            className="button button--ghost"
            data-pager-step="prev"
            disabled={page <= 1}
            onClick={() => stepPage(-1)}
          >
            <Icon name="left" size={14} />
            上一页
          </button>
          <span className="store-pager__label">
            第
            <input
              type="text"
              inputMode="numeric"
              enterKeyHint="go"
              className="store-pager__input"
              aria-label="输入页码跳转"
              value={pageInput}
              onChange={(event) => setPageInput(event.target.value.replace(/\D/g, ""))}
              onFocus={() => {
                skipPageCommitRef.current = false;
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitPageInput();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  skipPageCommitRef.current = true;
                  setPageInput(String(page));
                  event.currentTarget.blur();
                }
              }}
              onBlur={(event) => {
                if (skipPageCommitRef.current) {
                  skipPageCommitRef.current = false;
                  return;
                }
                const next = event.relatedTarget;
                if (next instanceof Element && next.closest("[data-pager-step]")) {
                  // The pager button below fires the only request, starting
                  // from the typed page; committing here as well would make
                  // two loadShelf calls race for the same click.
                  return;
                }
                commitPageInput();
              }}
            />
            / {totalPages} 页
          </span>
          <button
            type="button"
            className="button button--ghost"
            data-pager-step="next"
            disabled={page >= totalPages}
            onClick={() => stepPage(1)}
          >
            下一页
            <Icon name="right" size={14} />
          </button>
          {page > 1 ? (
            <button
              type="button"
              className="button button--ghost"
              data-pager-step="first"
              onClick={() => changePage(1)}
            >
              <Icon name="left" size={14} />
              返回第一页
            </button>
          ) : null}
        </div>
      ) : null}

    </div>
  );
}
