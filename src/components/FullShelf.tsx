import { useState } from "react";
import type { BookMeta, Progress } from "../types";
import type { Category } from "../lib/categories";
import { formatBytes, percentLabel } from "../lib/format";
import { BookCover } from "./BookCover";
import { Icon } from "./Icons";
import { IS_ANDROID } from "../lib/platform";

type ShelfBook = BookMeta & { progress?: Progress; members: BookMeta[]; pinned: boolean };

interface FullShelfProps {
  books: ShelfBook[];
  continueReading?: { book: BookMeta; progress: Progress };
  onContinue: (book: BookMeta) => void;
  onQuickOpen: () => void;
  onTogglePin: (members: BookMeta[], pinned: boolean) => void;
  query: string;
  onQueryChange: (value: string) => void;
  categories: Category[];
  assignments: Record<string, string[]>;
  categoryCounts: Record<string, number>;
  viewMode: "all" | "categories";
  selectedCategoryId: string;
  onViewModeChange: (mode: "all" | "categories") => void;
  onCategorySelect: (categoryId: string) => void;
  onManageCategories: () => void;
  onAssignCategories: (book: BookMeta) => void;
  onOpen: (book: BookMeta) => void;
  onDelete: (book: BookMeta) => void;
  onChangeCover: (book: BookMeta) => void;
  onImport: () => void;
  onSample: () => void;
  busy: boolean;
  onOpenMusic: () => void;
}

export function FullShelf({
  books,
  continueReading,
  onContinue,
  onQuickOpen,
  onTogglePin,
  query,
  onQueryChange,
  categories,
  assignments,
  categoryCounts,
  viewMode,
  selectedCategoryId,
  onViewModeChange,
  onCategorySelect,
  onManageCategories,
  onAssignCategories,
  onOpen,
  onDelete,
  onChangeCover,
  onImport,
  onSample,
  busy,
  onOpenMusic,
}: FullShelfProps) {
  const normalized = query.trim().toLowerCase();
  const uncategorizedCount = books.filter((book) => !(assignments[book.id]?.length)).length;
  let baseBooks = books;
  if (viewMode === "categories") {
    if (selectedCategoryId === "uncategorized") {
      baseBooks = books.filter((book) => !(assignments[book.id]?.length));
    } else if (selectedCategoryId !== "all") {
      baseBooks = books.filter((book) => assignments[book.id]?.includes(selectedCategoryId));
    }
  }
  const filtered = normalized
    ? baseBooks.filter(
        (book) =>
          book.title.toLowerCase().includes(normalized) ||
          book.author.toLowerCase().includes(normalized) ||
          book.members.some((member) => member.title.toLowerCase().includes(normalized)),
      )
    : baseBooks;
  const [layout, setLayout] = useState<"grid" | "list">(() => {
    try {
      const saved = localStorage.getItem("moyue.shelfLayout.v1");
      if (saved === "grid" || saved === "list") return saved;
    } catch {
      // The layout preference is optional.
    }
    return IS_ANDROID ? "list" : "grid";
  });
  const toggleLayout = () => {
    setLayout((current) => {
      const next = current === "grid" ? "list" : "grid";
      try {
        localStorage.setItem("moyue.shelfLayout.v1", next);
      } catch {
        // The layout preference is optional.
      }
      return next;
    });
  };

  return (
    <section className="full-shelf">
      <header className="full-shelf__header">
        <div className="full-shelf__actions">
          <button className="button button--primary" onClick={onImport} disabled={busy}>
            <Icon name="plus" size={17} />
            导入书籍
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={onQuickOpen}
            disabled={busy}
            title="快速打开 (Ctrl+K)"
            aria-label="快速打开"
            aria-keyshortcuts="Control+K Meta+K"
          >
            <Icon name="search" size={18} />
          </button>
          <button
            className="icon-button desktop-only"
            onClick={onOpenMusic}
            title="音乐"
            aria-label="打开音乐"
          >
            <Icon name="music" size={18} />
          </button>
        </div>
        <button
          className="shelf-layout-toggle"
          type="button"
          onClick={toggleLayout}
          title={layout === "grid" ? "切换为列表模式" : "切换为网格模式"}
          aria-label={layout === "grid" ? "切换为列表模式" : "切换为网格模式"}
        >
          <Icon name={layout === "grid" ? "list" : "grid"} size={18} />
          <span>{layout === "grid" ? "列表" : "网格"}</span>
        </button>
      </header>

      {continueReading && !normalized && (viewMode === "all" || selectedCategoryId === "all") ? (
        <button
          type="button"
          className="shelf-continue"
          onClick={() => onContinue(continueReading.book)}
          disabled={busy}
        >
          <span aria-hidden="true">
            <BookCover
              title={continueReading.book.title}
              author={continueReading.book.author}
              cover={continueReading.book.cover}
              size="small"
            />
          </span>
          <span className="shelf-continue__details">
            <span className="shelf-continue__label">继续阅读</span>
            <strong>{continueReading.book.title}</strong>
            <span className="shelf-continue__chapter">{continueReading.progress.chapter}</span>
          </span>
          <span className="shelf-continue__progress">{percentLabel(continueReading.progress.percent)}</span>
        </button>
      ) : null}

      <div className="full-shelf__toolbar">
        <label className="search-field full-shelf__search">
          <Icon name="search" size={16} />
          <input
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="搜索书名或作者"
            aria-label="搜索书架"
          />
          {query ? (
            <button
              type="button"
              className="search-field__clear"
              onClick={() => onQueryChange("")}
              aria-label="清空搜索"
            >
              <Icon name="x" size={13} />
            </button>
          ) : null}
        </label>
        <div className="library-view-tabs">
          <button
            className={viewMode === "all" ? "library-view-tab--active" : ""}
            onClick={() => onViewModeChange("all")}
          >
            全部
          </button>
          <button
            className={viewMode === "categories" ? "library-view-tab--active" : ""}
            onClick={() => onViewModeChange("categories")}
          >
            分类
          </button>
        </div>
        <button
          className="library-manage-button"
          onClick={onManageCategories}
          title="管理分类"
          aria-label="管理分类"
        >
          <Icon name="folder" size={15} />
        </button>
      </div>

      {viewMode === "categories" ? (
        <div className="category-chips full-shelf__chips">
          <button
            className={`category-chip ${selectedCategoryId === "all" ? "category-chip--active" : ""}`}
            onClick={() => onCategorySelect("all")}
          >
            全部 <span>{books.length}</span>
          </button>
          {categories.map((category) => (
            <button
              key={category.id}
              className={`category-chip ${selectedCategoryId === category.id ? "category-chip--active" : ""}`}
              onClick={() => onCategorySelect(category.id)}
            >
              {category.name} <span>{categoryCounts[category.id] ?? 0}</span>
            </button>
          ))}
          <button
            className={`category-chip ${selectedCategoryId === "uncategorized" ? "category-chip--active" : ""}`}
            onClick={() => onCategorySelect("uncategorized")}
          >
            未分类 <span>{uncategorizedCount}</span>
          </button>
        </div>
      ) : null}

      {filtered.length === 0 ? (
        <div className="full-shelf__empty">
          <Icon name="books" size={40} />
          <h2>
            {books.length === 0
              ? "书架还是空的"
              : viewMode === "categories" && selectedCategoryId !== "all"
                ? "这个分类还没有书"
                : "没有找到这本书"}
          </h2>
          <p>
            {books.length === 0
              ? "导入一本 EPUB 或 TXT，开始安静地读一会儿。"
              : "换个关键词，或者切换到「全部」看看。"}
          </p>
          {books.length === 0 ? (
            <div className="full-shelf__empty-actions">
              <button className="button button--primary" onClick={onImport} disabled={busy}>
                <Icon name="plus" size={17} />
                导入书籍
              </button>
              <button className="button button--ghost" onClick={onSample} disabled={busy}>
                读示例书
              </button>
            </div>
          ) : null}
        </div>
      ) : layout === "grid" ? (
        <div className="full-shelf__grid">
          {filtered.map((book) => {
            const percent = book.progress?.percent ?? 0;
            return (
              <article
                key={book.members.length > 1 ? `group:${book.groupId}` : book.id}
                className="shelf-tile"
                role="button"
                tabIndex={0}
                onClick={() => onOpen(book)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onOpen(book);
                  }
                }}
              >
                <div className="shelf-tile__cover">
                  <BookCover title={book.title} author={book.author} cover={book.cover} size="large" />
                  <ShelfPinButton book={book} className="shelf-tile__action shelf-tile__pin" onTogglePin={onTogglePin} />
                  {book.members.length === 1 ? <div className="shelf-tile__actions">
                    <button
                      type="button"
                      className="shelf-tile__action"
                      title="加入分类"
                      aria-label={`把《${book.title}》加入分类`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onAssignCategories(book);
                      }}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      <Icon name="tag" size={14} />
                    </button>
                    <button
                      type="button"
                      className="shelf-tile__action"
                      title="更换封面"
                      aria-label={`为《${book.title}》更换封面`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onChangeCover(book);
                      }}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      <Icon name="image" size={14} />
                    </button>
                    <button
                      type="button"
                      className="shelf-tile__action shelf-tile__action--danger"
                      title="从书架移除"
                      aria-label={`移除《${book.title}》`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onDelete(book);
                      }}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </div> : null}
                </div>
                <div className="shelf-tile__info">
                  <h3>{book.title}</h3>
                  <p>{book.author}</p>
                  <div className="shelf-tile__meta">
                    {(book.volumeCount ?? 0) > 1 ? (
                      <span className="shelf-tile__volume-count">共 {book.volumeCount} 卷</span>
                    ) : null}
                    <span>{book.progress ? percentLabel(percent) : formatBytes(book.size)}</span>
                    <span>
                      {book.format === "txt" ? "TXT" : book.format === "pdf" ? "PDF" : "EPUB"} · {book.progress ? "已读" : "未读"}
                    </span>
                  </div>
                  <div className="shelf-tile__track" aria-hidden="true">
                    <span style={{ width: `${Math.round(percent * 100)}%` }} />
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="shelf-list">
          {filtered.map((book) => {
            const percent = book.progress?.percent ?? 0;
            const formatLabel =
              book.format === "txt" ? "TXT" : book.format === "pdf" ? "PDF" : "EPUB";
            return (
              <article
                key={book.members.length > 1 ? `group:${book.groupId}` : book.id}
                className="shelf-row"
                role="button"
                tabIndex={0}
                onClick={() => onOpen(book)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onOpen(book);
                  }
                }}
              >
                <div className="shelf-row__cover">
                  <BookCover title={book.title} author={book.author} cover={book.cover} size="small" />
                </div>
                <div className="shelf-row__info">
                  <h3>{book.title}</h3>
                  <p>
                    {book.author}
                    {book.progress ? ` · 已读 ${percentLabel(percent)}` : " · 未读"}
                  </p>
                  <p className="shelf-row__chapter">
                    {book.progress?.chapter || "还没有开始读"}
                  </p>
                  <div className="shelf-row__meta">
                    {(book.volumeCount ?? 0) > 1 ? (
                      <span className="shelf-row__volume-count">共 {book.volumeCount} 卷</span>
                    ) : null}
                    <span>{formatLabel} · {book.progress ? "已读" : "未读"}</span>
                    <span>{formatBytes(book.size)}</span>
                  </div>
                </div>
                <div className="shelf-row__actions">
                  <ShelfPinButton book={book} className="shelf-row__action" onTogglePin={onTogglePin} />
                  {book.members.length === 1 ? (
                    <>
                      <button
                        type="button"
                        className="shelf-row__action"
                        title="加入分类"
                        aria-label={`把《${book.title}》加入分类`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onAssignCategories(book);
                        }}
                        onKeyDown={(event) => event.stopPropagation()}
                      >
                        <Icon name="tag" size={15} />
                      </button>
                      <button
                        type="button"
                        className="shelf-row__action"
                        title="更换封面"
                        aria-label={`为《${book.title}》更换封面`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onChangeCover(book);
                        }}
                        onKeyDown={(event) => event.stopPropagation()}
                      >
                        <Icon name="image" size={15} />
                      </button>
                      <button
                        type="button"
                        className="shelf-row__action shelf-row__action--danger"
                        title="从书架移除"
                        aria-label={`移除《${book.title}》`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onDelete(book);
                        }}
                        onKeyDown={(event) => event.stopPropagation()}
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    </>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

function ShelfPinButton({
  book,
  className,
  onTogglePin,
}: {
  book: ShelfBook;
  className: string;
  onTogglePin: FullShelfProps["onTogglePin"];
}) {
  return (
    <button
      type="button"
      className={`${className} shelf-pin`}
      title={book.pinned ? "取消置顶" : "置顶常读"}
      aria-label={`置顶《${book.title}》`}
      aria-pressed={book.pinned}
      onClick={(event) => {
        event.stopPropagation();
        onTogglePin(book.members, book.pinned);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") event.stopPropagation();
      }}
    >
      <Icon name="pin" size={15} />
    </button>
  );
}
