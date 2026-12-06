import { useCallback, useRef, useState } from "react";
import type { StoreSource } from "../types";
import {
  searchStoreSource, STORE_SOURCES, storeCover, storeKey, storeShelfLabel, storeSourceLabel,
  type StoreEntry, type StoreShelfStatus,
} from "../lib/storeCatalog";
import { Icon } from "./Icons";

interface StoreEntriesProps {
  onSelect: (entry: StoreEntry) => void;
  shelf: Map<string, StoreShelfStatus>;
}

export function StoreEntries({ entries, onSelect, shelf }: StoreEntriesProps & { entries: StoreEntry[] }) {
  return (
    <ul className="store-entry-list">
      {entries.map((entry) => {
        const key = storeKey(entry);
        const cover = storeCover(entry);
        const status = storeShelfLabel(shelf.get(key));
        return (
          <li key={key}>
            <button type="button" className="store-entry-list__row" onClick={() => onSelect(entry)}>
              {cover
                ? <img src={cover} alt="" loading="lazy" referrerPolicy="no-referrer" />
                : <span className="store-entry-list__cover"><Icon name="book" size={17} /></span>}
              <span className="store-entry-list__text">
                <strong>{entry.title}</strong>
                <small>{entry.author || "作者未知"} · {storeSourceLabel(entry.source)}</small>
              </span>
              {status ? <span className="store-entry-list__status">{status}</span> : null}
              <Icon name="right" size={15} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

type SearchResult =
  | { state: "loading" }
  | { state: "done"; entries: StoreEntry[] }
  | { state: "failed" };

type SearchResults = Partial<Record<StoreSource, SearchResult>>;

export function useStoreSearch() {
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<SearchResults>({});
  const request = useRef(0);

  const search = useCallback(async (source: StoreSource, keyword: string, generation: number) => {
    let result: SearchResult;
    try {
      const books = await searchStoreSource(source, keyword);
      result = { state: "done", entries: [...new Map(books.map((entry) => [storeKey(entry), entry])).values()] };
    } catch {
      result = { state: "failed" };
    }
    if (request.current === generation) setResults((previous) => ({ ...previous, [source]: result }));
  }, []);

  const submit = useCallback((keyword: string) => {
    const generation = ++request.current;
    setTerm(keyword);
    setResults({});
    for (const { id } of STORE_SOURCES) void search(id, keyword, generation);
  }, [search]);

  const retry = (source: StoreSource) => {
    setResults((previous) => ({ ...previous, [source]: { state: "loading" } }));
    void search(source, term, request.current);
  };

  return { term, results, submit, retry };
}

export function StoreSearchResults({ term, results, onRetry, onSelect, shelf }: StoreEntriesProps & {
  term: string;
  results: SearchResults;
  onRetry: (source: StoreSource) => void;
}) {
  return (
    <div className="store-catalog">
      <h2>“{term}”的搜索结果</h2>
      {STORE_SOURCES.map(({ id, label }) => {
        const result = results[id];
        return (
          <section key={id} className="store-search-group" aria-label={label}>
            <h3>{label}</h3>
            {id === "online" ? <p>此来源需要完整书名。</p> : null}
            {!result || result.state === "loading" ? <p role="status">正在搜索…</p> : null}
            {result?.state === "failed" ? (
              <div className="store-search-group__error" role="status">
                <span>此来源暂时无法搜索。</span>
                <button className="text-button" onClick={() => onRetry(id)}>重试此来源</button>
              </div>
            ) : null}
            {result?.state === "done" && (result.entries.length
              ? <StoreEntries entries={result.entries} onSelect={onSelect} shelf={shelf} />
              : <p>没有找到匹配的书。</p>)}
          </section>
        );
      })}
    </div>
  );
}
