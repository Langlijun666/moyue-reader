import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "../lib/motion";
import type { BookMeta, Progress } from "../types";
import type { Category } from "../lib/categories";
import { percentLabel } from "../lib/format";
import { BookCover } from "./BookCover";
import { Icon } from "./Icons";
import { IS_ANDROID } from "../lib/platform";

type ShelfBook = BookMeta & { progress?: Progress; members: BookMeta[]; pinned: boolean };

export interface ShelfSerialControls {
  following: boolean;
  checking?: boolean;
  updating?: boolean;
  checkedAt?: number;
  updateLabel?: string;
  error?: string;
  onToggle: () => void;
  onCheck: () => void;
  onUpdate: () => void;
}

interface FullShelfProps {
  books: ShelfBook[];
  serialFor?: (members: BookMeta[]) => ShelfSerialControls | undefined;
  sourceSearchFor?: (members: BookMeta[]) => (() => void) | undefined;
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
}

export function FullShelf({
  books,
  serialFor,
  sourceSearchFor,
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
  const card = layout === "grid" ? "shelf-tile" : "shelf-row";
  const shelf = useRef<HTMLDivElement>(null);
  const beforePin = useRef<Map<HTMLElement, DOMRect> | null>(null);
  const pinAnimations = useRef(new Map<HTMLElement, Animation>());

  useLayoutEffect(() => {
    const positions = beforePin.current;
    beforePin.current = null;
    if (!positions || prefersReducedMotion()) return;
    for (const [element, before] of positions) {
      if (!shelf.current?.contains(element)) continue;
      pinAnimations.current.get(element)?.cancel();
      const after = element.getBoundingClientRect();
      const dx = before.left - after.left;
      const dy = before.top - after.top;
      if (Math.hypot(dx, dy) < 1 || after.bottom <= 0 || after.top >= window.innerHeight) continue;
      const limit = (delta: number) => Math.max(-64, Math.min(64, delta));
      const animation = element.animate(
        [{ transform: `translate(${limit(dx)}px, ${limit(dy)}px)` }, { transform: "none" }],
        { duration: 180, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" },
      );
      pinAnimations.current.set(element, animation);
      const forget = () => {
        if (pinAnimations.current.get(element) === animation) pinAnimations.current.delete(element);
      };
      animation.onfinish = forget;
      animation.oncancel = forget;
    }
  });

  const togglePin = (members: BookMeta[], pinned: boolean) => {
    if (!IS_ANDROID && !prefersReducedMotion() && shelf.current) {
      const positions = new Map<HTMLElement, DOMRect>();
      for (const card of shelf.current.querySelectorAll<HTMLElement>(":scope > article")) {
        const bounds = card.getBoundingClientRect();
        if (bounds.bottom > 0 && bounds.top < window.innerHeight) positions.set(card, bounds);
      }
      beforePin.current = positions;
    }
    onTogglePin(members, pinned);
  };

  return (
    <section className="full-shelf">
      <div className="full-shelf__content">
        <header className="full-shelf__header">
          <h1>书架</h1>
          {books.length ? (
            <div className="full-shelf__actions">
              <button
                type="button"
                className="button button--ghost full-shelf__quick"
                onClick={onQuickOpen}
                disabled={busy}
                title="快速打开 (Ctrl+K)"
                aria-keyshortcuts="Control+K Meta+K"
              >
                <Icon name="book" size={16} />
                <span>快速打开</span>
                <kbd aria-hidden="true">Ctrl+K</kbd>
              </button>
              <button type="button" className="button button--primary" onClick={onImport} disabled={busy}>
                <Icon name="plus" size={17} />
                导入书籍
              </button>
            </div>
          ) : null}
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

        {books.length ? (
          <div className="full-shelf__toolbar">
            <div className="search-field full-shelf__search">
              <Icon name="search" size={16} />
              <input
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
                placeholder="筛选书架 · 书名或作者"
                aria-label="筛选书架"
              />
              {query ? (
                <button
                  type="button"
                  className="search-field__clear"
                  onClick={() => onQueryChange("")}
                  aria-label="清空筛选"
                >
                  <Icon name="x" size={13} />
                </button>
            ) : null}
          </div>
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
            type="button"
            className="library-manage-button"
            onClick={onManageCategories}
            title="管理分类"
            aria-label="管理分类"
          >
            <Icon name="folder" size={15} />
          </button>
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
        </div>
        ) : null}

        {books.length > 0 && viewMode === "categories" ? (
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
                ? "将 EPUB、TXT、PDF、MOBI 或 AZW3 文件拖到这里，或点击导入。"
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
        ) : (
          <div ref={shelf} className={layout === "grid" ? "full-shelf__grid" : "shelf-list"}>
            {filtered.map((book) => {
              const volumeCount = (book.volumeCount ?? 0) > 1 ? `共 ${book.volumeCount} 卷` : undefined;
              const progress = book.progress;
              const format = book.format === "txt" ? "TXT" : book.format === "pdf" ? "PDF" : "EPUB";
              const serial = serialFor?.(book.members);
              return (
                <article key={book.members.length > 1 ? `group:${book.groupId}` : book.id} className={card}>
                  <div className={`${card}__cover`} aria-hidden="true">
                    <BookCover title={book.title} author={book.author} cover={book.cover} size={layout === "grid" ? "large" : "small"} />
                  </div>
                  <div className={`${card}__info`}>
                    <h3>
                      <button
                        type="button"
                        className="shelf-book-open"
                        aria-label={volumeCount ? `${book.title}，${volumeCount}` : undefined}
                        title={book.title}
                        onClick={() => onOpen(book)}
                      >
                        {book.title}
                      </button>
                    </h3>
                    <p>{book.author}</p>
                    {layout === "list" && progress?.chapter ? (
                      <p className="shelf-row__chapter">{progress.chapter}</p>
                    ) : null}
                    <div className={`${card}__meta`}>
                      {volumeCount ? <span className="shelf-book-volumes">{volumeCount}</span> : null}
                      <span>{format}</span>
                      <span className={progress ? "shelf-book-progress" : undefined}>
                        {progress ? `已读 ${percentLabel(progress.percent)}` : "未读"}
                      </span>
                      {serial?.following ? <ShelfSerialStatus serial={serial} title={book.title} /> : null}
                    </div>
                    {serial?.error ? <p className="shelf-serial-error" role="status">{serial.error}</p> : null}
                    {layout === "grid" && progress ? (
                      <div className="shelf-tile__track" aria-hidden="true">
                        <span style={{ width: percentLabel(progress.percent) }} />
                      </div>
                    ) : null}
                  </div>
                  <ShelfBookActions
                    book={book}
                    serial={serial}
                    onFindSource={serial ? undefined : sourceSearchFor?.(book.members)}
                    onTogglePin={togglePin}
                    onAssignCategories={onAssignCategories}
                    onChangeCover={onChangeCover}
                    onDelete={onDelete}
                  />
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

function ShelfSerialStatus({ serial, title }: { serial: ShelfSerialControls; title: string }) {
  const { checking, updating, checkedAt, updateLabel, error } = serial;
  const busy = checking || updating;
  let label = checkedAt ? "已是最新" : "追更中";
  if (updateLabel) label = updateLabel;
  if (error) label = updateLabel ? "重试更新" : "重试检查";
  if (checking) label = "正在检查…";
  if (updating) label = "正在更新…";
  const action = updateLabel ? `更新《${title}》` : `检查《${title}》的更新`;
  return (
    <button
      type="button"
      className={updateLabel ? "shelf-serial-status has-update" : "shelf-serial-status"}
      aria-label={action}
      aria-description={error || label}
      aria-busy={!!busy}
      disabled={busy}
      title={checkedAt ? `${action}（上次检查 ${new Date(checkedAt).toLocaleString()}）` : action}
      onClick={updateLabel ? serial.onUpdate : serial.onCheck}
    >
      <Icon name={updateLabel ? "download" : "refresh"} size={12} />
      <span>{label}</span>
    </button>
  );
}

type ShelfBookActionsProps = Pick<FullShelfProps, "onTogglePin" | "onAssignCategories" | "onChangeCover" | "onDelete"> & {
  book: ShelfBook;
  serial?: ShelfSerialControls;
  onFindSource?: () => void;
};

function ShelfBookActions({ book, serial, onFindSource, onTogglePin, onAssignCategories, onChangeCover, onDelete }: ShelfBookActionsProps) {
  const [menu, setMenu] = useState<"above" | "below" | null>(null);
  const disclosure = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const single = book.members.length === 1;

  useEffect(() => {
    if (!menu) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !disclosure.current?.contains(event.target)) setMenu(null);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [menu]);

  const closeMenu = () => {
    trigger.current?.focus();
    setMenu(null);
  };

  return (
    <div className={menu ? "shelf-book-actions is-open" : "shelf-book-actions"}>
      <button
        type="button"
        className="shelf-book-action shelf-pin"
        title={book.pinned ? "取消置顶" : "置顶常读"}
        aria-label={`置顶《${book.title}》`}
        aria-pressed={book.pinned}
        onClick={() => onTogglePin(book.members, book.pinned)}
      >
        <Icon name="pin" size={15} />
      </button>
      {single || serial || onFindSource ? (
        <div
          className="shelf-more"
          ref={disclosure}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setMenu(null);
          }}
          onKeyDown={(event) => {
            if (menu && event.key === "Escape") {
              event.stopPropagation();
              closeMenu();
            }
          }}
        >
          <button
            ref={trigger}
            type="button"
            className="shelf-book-action"
            aria-label={`《${book.title}》的更多操作`}
            aria-expanded={!!menu}
            aria-controls={menu ? menuId : undefined}
            title="更多操作"
            onClick={(event) => {
              const bounds = event.currentTarget.getBoundingClientRect();
              const availableBelow = window.innerHeight - bounds.bottom;
              const actions = (single ? 3 : 0) + (serial?.following ? 2 : serial || onFindSource ? 1 : 0);
              const fitsBetterAbove = availableBelow < 16 + actions * 34 && bounds.top > availableBelow;
              setMenu(menu ? null : fitsBetterAbove ? "above" : "below");
            }}
          >
            <Icon name="more" size={16} />
          </button>
          {menu ? (
            <div id={menuId} className={`shelf-book-menu shelf-book-menu--${menu}`}>
              {serial ? (
                <>
                  <button type="button" aria-pressed={serial.following}
                    onClick={() => { closeMenu(); serial.onToggle(); }}>
                    <Icon name="bookmark" size={15} />{serial.following ? "取消追更" : "开启追更"}
                  </button>
                  {serial.following ? (
                    <button type="button" disabled={serial.checking || serial.updating}
                      onClick={() => { closeMenu(); serial.onCheck(); }}>
                      <Icon name="refresh" size={15} />检查更新
                    </button>
                  ) : null}
                </>
              ) : null}
              {single ? (
                <>
                  <button type="button" onClick={() => { closeMenu(); onAssignCategories(book); }}>
                    <Icon name="tag" size={15} />加入分类
                  </button>
                  <button type="button" onClick={() => { closeMenu(); onChangeCover(book); }}>
                    <Icon name="image" size={15} />更换封面
                  </button>
                </>
              ) : null}
              {onFindSource ? (
                <button type="button" onClick={() => { closeMenu(); onFindSource(); }}>
                  <Icon name="search" size={15} />去书城找书源
                </button>
              ) : null}
              {single ? (
                <button type="button" className="shelf-book-menu__remove" onClick={() => { closeMenu(); onDelete(book); }}>
                  <Icon name="trash" size={15} />从书架移除
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
