import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { BookMeta, Progress } from "../types";
import { Icon } from "./Icons";
import { Modal } from "./Modal";

interface QuickOpenProps {
  books: BookMeta[];
  progressMap: Record<string, Progress>;
  onClose: () => void;
  onOpen: (book: BookMeta) => void;
}

export function isQuickOpenShortcut(event: globalThis.KeyboardEvent): boolean {
  return !event.defaultPrevented && !event.isComposing && (event.ctrlKey || event.metaKey) &&
    !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k";
}

export function QuickOpen({ books, progressMap, onClose, onOpen }: QuickOpenProps) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const selectedRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const ordered = useMemo(
    () => [...books].sort((a, b) =>
      (progressMap[b.id]?.updatedAt ?? 0) - (progressMap[a.id]?.updatedAt ?? 0) ||
      b.lastOpenedAt - a.lastOpenedAt),
    [books, progressMap],
  );
  const term = query.trim().toLowerCase();
  const results = term ? ordered.filter((book) =>
    book.title.toLowerCase().includes(term) ||
    book.author.toLowerCase().includes(term) ||
    book.groupTitle?.toLowerCase().includes(term),
  ) : ordered;
  const selectedIndex = Math.min(index, results.length - 1);
  const selected = results[selectedIndex];

  useEffect(() => {
    const previousFocus = document.activeElement;
    inputRef.current?.focus();
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, []);

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: "nearest" });
  }, [selected?.id, selectedIndex]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (isQuickOpenShortcut(event.nativeEvent)) {
      event.preventDefault();
      inputRef.current?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Tab") {
      event.preventDefault();
      if (event.target === inputRef.current) closeRef.current?.focus();
      else inputRef.current?.focus();
    } else if (event.target === inputRef.current && selected) {
      if (event.key === "Enter") {
        event.preventDefault();
        onOpen(selected);
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setIndex(Math.max(0, Math.min(selectedIndex + step, results.length - 1)));
      }
    }
  };

  return (
    <Modal open onClose={onClose} ariaLabel="快速打开" ariaModal className="quick-open">
      <div className="quick-open__body" onKeyDown={handleKeyDown}>
        <div className="quick-open__head">
          <label className="search-field">
            <Icon name="search" size={17} />
            <input
              ref={inputRef}
              role="combobox"
              aria-label="搜索本地书籍"
              aria-autocomplete="list"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={selected ? `${listId}-${selectedIndex}` : undefined}
              placeholder="搜索书名、作者或分卷"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setIndex(0);
              }}
            />
          </label>
          <button ref={closeRef} type="button" className="icon-button" onClick={onClose} aria-label="关闭快速打开">
            <Icon name="x" size={17} />
          </button>
        </div>
        <div id={listId} role="listbox" aria-label="本地书籍" className="quick-open__results">
          {results.map((book, i) => (
            <div
              key={book.id}
              id={`${listId}-${i}`}
              ref={i === selectedIndex ? selectedRef : undefined}
              role="option"
              aria-selected={i === selectedIndex}
              className="quick-open__result"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onOpen(book)}
            >
              <strong>{book.title}</strong>
              <span>{book.volumeIndex ? `第 ${book.volumeIndex} 卷 · ${book.author}` : book.author}</span>
            </div>
          ))}
        </div>
        {results.length === 0 ? (
          <p className="quick-open__empty" role="status">{term ? "没有找到匹配的书籍" : "书架还没有本地书籍"}</p>
        ) : null}
      </div>
    </Modal>
  );
}
