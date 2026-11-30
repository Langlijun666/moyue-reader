import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePanelPresence } from "../lib/motion";
import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { BookMeta, Progress } from "../types";
import { Icon } from "./Icons";
import { ReaderNavigation } from "./ReaderNavigation";
import { formatBytes } from "../lib/format";
import { openPdf } from "../lib/pdf";

interface PdfReaderProps {
  meta: BookMeta;
  data: ArrayBuffer;
  initialProgress?: Progress;
  onBack: () => void;
  onProgress: (progress: Progress) => void;
}

interface PdfTocItem {
  title: string;
  page: number;
  level: number;
}

interface PdfSearchResult {
  page: number;
  snippet: string;
}

interface HighlightBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

const SPREAD_KEY = "moyue.pdf.spread.v1";

function pageFromProgress(progress?: Progress): number {
  const match = progress?.cfi.match(/^pdf:(\d+)$/);
  return Math.max(1, Number(match?.[1] ?? 1));
}

async function resolveOutline(
  doc: PDFDocumentProxy,
  items: Array<{ title: string; dest?: unknown; items?: unknown[] }> | null,
  level = 0,
): Promise<PdfTocItem[]> {
  if (!items) return [];
  const result: PdfTocItem[] = [];
  for (const item of items) {
    let page: number | null = null;
    try {
      let destination = item.dest;
      if (typeof destination === "string") destination = await doc.getDestination(destination);
      if (Array.isArray(destination) && destination[0]) {
        page = (await doc.getPageIndex(destination[0] as Parameters<PDFDocumentProxy["getPageIndex"]>[0])) + 1;
      }
    } catch {
      // Ignore outline entries with a broken destination.
    }
    if (page) result.push({ title: item.title, page, level });
    result.push(
      ...(await resolveOutline(
        doc,
        (item.items as Array<{ title: string; dest?: unknown; items?: unknown[] }>) ?? [],
        level + 1,
      )),
    );
  }
  return result;
}

export function PdfReader({ meta, data, initialProgress, onBack, onProgress }: PdfReaderProps) {
  const firstCanvas = useRef<HTMLCanvasElement>(null);
  const secondCanvas = useRef<HTMLCanvasElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [loaded, setLoaded] = useState<{ data: ArrayBuffer; doc: PDFDocumentProxy } | null>(null);
  const doc = loaded?.data === data ? loaded.doc : null;
  const [page, setPage] = useState(() => pageFromProgress(initialProgress));
  const [pageCount, setPageCount] = useState(0);
  const [scale, setScale] = useState(1.2);
  const [spread, setSpread] = useState(() => {
    try {
      return localStorage.getItem(SPREAD_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toc, setToc] = useState<PdfTocItem[]>([]);
  const [tocOpen, setTocOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchProgress, setSearchProgress] = useState(0);
  const [searchResults, setSearchResults] = useState<PdfSearchResult[]>([]);
  const [painted, setPainted] = useState<{ doc: PDFDocumentProxy; boxes: HighlightBox[][] } | null>(null);
  const [rendering, setRendering] = useState(false);
  const [highlightQuery, setHighlightQuery] = useState("");
  const searchRunRef = useRef(0);
  const searchCacheRef = useRef<Map<string, PdfSearchResult[]>>(new Map());
  const tocPanel = usePanelPresence(tocOpen);
  const searchPanel = usePanelPresence(searchOpen);
  const shown = painted?.doc === doc ? painted : null;

  useLayoutEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setPageCount(0);
    setToc([]);
    setSearching(false);
    setSearchResults([]);
    setPainted(null);
    setError(null);
    const task = openPdf(data);
    void task.promise
      .then((doc) => {
        if (cancelled) return;
        setLoaded({ data, doc });
        setPageCount(doc.numPages);
        setPage((value) => Math.min(Math.max(1, value), doc.numPages));
        setLoading(false);
        void doc
          .getOutline()
          .then((outline) =>
            resolveOutline(
              doc,
              outline as Array<{ title: string; dest?: unknown; items?: unknown[] }> | null,
            ),
          )
          .then((items) => {
            if (!cancelled) setToc(items);
          })
          .catch(() => undefined);
      })
      .catch(() => {
        if (!cancelled) {
          setError("无法打开这个 PDF");
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
      searchRunRef.current += 1;
      searchCacheRef.current.clear();
      void task.destroy().catch(console.warn);
    };
  }, [data]);

  useLayoutEffect(() => {
    if (!doc || loading) return;
    setError(null);
    setRendering(true);
    let active = true;
    let pending: { cancel: () => void } | undefined;
    const canvases = [firstCanvas.current, secondCanvas.current];
    const visible = spread ? [page, page + 1].filter((value) => value <= pageCount) : [page];
    const renderPages = async () => {
      try {
        const frames: { canvas: HTMLCanvasElement; width: number; height: number; boxes: HighlightBox[] }[] = [];
        for (const pageNumber of visible) {
          const rendered = await doc.getPage(pageNumber);
          if (!active) return;
          const viewport = rendered.getViewport({ scale });
          const ratio = window.devicePixelRatio || 1;
          const canvas = document.createElement("canvas");
          canvas.width = Math.floor(viewport.width * ratio);
          canvas.height = Math.floor(viewport.height * ratio);
          const context = canvas.getContext("2d");
          if (!context) throw new Error("PDF canvas unavailable");
          context.setTransform(ratio, 0, 0, ratio, 0, 0);
          const task = rendered.render({ canvasContext: context, canvas, viewport });
          pending = task;
          await task.promise;
          pending = undefined;
          if (!active) return;
          const boxes: HighlightBox[] = [];
          const query = highlightQuery.trim().toLowerCase();
          if (query) {
            const content = await rendered.getTextContent();
            if (!active) return;
            for (const raw of content.items) {
              const item = raw as { str?: string; transform?: number[]; width?: number; height?: number };
              if (!item.str || !item.str.toLowerCase().includes(query)) continue;
              const transform = pdfjs.Util.transform(
                viewport.transform,
                (item.transform ?? [1, 0, 0, 1, 0, 0]) as [number, number, number, number, number, number],
              );
              const height = Math.max(8, Math.hypot(transform[2], transform[3]) || 12);
              boxes.push({
                left: transform[4],
                top: transform[5] - height,
                width: Math.max(8, (item.width ?? 0) * scale),
                height,
              });
            }
          }
          frames.push({ canvas, width: viewport.width, height: viewport.height, boxes });
        }
        // Commit the page and its highlights together after every visible page has finished drawing.
        for (const [index, frame] of frames.entries()) {
          const target = canvases[index];
          const context = target?.getContext("2d");
          if (!target || !context) return;
          target.width = frame.canvas.width;
          target.height = frame.canvas.height;
          target.style.width = `${frame.width}px`;
          target.style.height = `${frame.height}px`;
          context.drawImage(frame.canvas, 0, 0);
        }
        if (frames.length < 2 && canvases[1]) canvases[1].width = canvases[1].height = 0;
        setPainted({ doc, boxes: frames.map((frame) => frame.boxes) });
        const lastPage = Math.min(pageCount, page + (spread ? 1 : 0));
        onProgress({
          cfi: `pdf:${page}`,
          percent: pageCount > 0 ? page / pageCount : 0,
          chapter: spread && lastPage > page ? `第 ${page}–${lastPage} 页` : `第 ${page} 页`,
          updatedAt: Date.now(),
        });
      } catch (renderError) {
        if (active && (renderError as { name?: string })?.name !== "RenderingCancelledException") {
          setError("这一页渲染失败");
        }
      } finally {
        if (active) setRendering(false);
      }
    };
    void renderPages();
    return () => {
      active = false;
      pending?.cancel();
    };
  }, [doc, highlightQuery, loading, onProgress, page, pageCount, scale, spread]);

  useEffect(() => {
    try {
      localStorage.setItem(SPREAD_KEY, spread ? "1" : "0");
    } catch {
      // Preference persistence is optional.
    }
  }, [spread]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setTocOpen(false);
        if (searchOpen) searchInput.current?.focus();
        else setSearchOpen(true);
        return;
      }
      if (event.key === "Escape" && (tocOpen || searchOpen)) {
        event.preventDefault();
        setTocOpen(false);
        setSearchOpen(false);
        return;
      }
      if (tocOpen || searchOpen) return;
      const target = event.target as HTMLElement | null;
      if (target?.tagName === "INPUT" || target?.tagName === "TEXTAREA") return;
      if (event.key === " " && target?.closest?.("button, a")) return;
      const step = spread ? 2 : 1;
      if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        setPage((value) => Math.max(1, value - step));
      } else if (event.key === "ArrowRight" || event.key === "PageDown" || event.key === " ") {
        event.preventDefault();
        setPage((value) => Math.min(pageCount || 1, value + step));
      } else if (event.key === "Home") {
        event.preventDefault();
        setPage(1);
      } else if (event.key === "End") {
        event.preventDefault();
        setPage(pageCount || 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pageCount, searchOpen, spread, tocOpen]);

  const go = (delta: number) => {
    const step = spread ? 2 : 1;
    setPage((value) => Math.min(pageCount || 1, Math.max(1, value + delta * step)));
  };

  const searchPdf = async () => {
    const query = searchQuery.trim();
    if (!doc || !query || searching) return;
    const cached = searchCacheRef.current.get(query.toLowerCase());
    if (cached) {
      setSearchResults(cached);
      setHighlightQuery(query);
      if (cached.length > 0) setPage(cached[0].page);
      return;
    }
    const run = ++searchRunRef.current;
    setSearching(true);
    setSearchProgress(0);
    setSearchResults([]);
    setHighlightQuery(query);
    const results: PdfSearchResult[] = [];
    try {
      for (let current = 1; current <= pageCount; current += 1) {
        if (run !== searchRunRef.current) return;
        const pdfPage = await doc.getPage(current);
        const content = await pdfPage.getTextContent();
        const text = content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ")
          .replace(/\s+/g, " ");
        const lower = text.toLowerCase();
        let from = 0;
        const needle = query.toLowerCase();
        while (results.length < 200) {
          const index = lower.indexOf(needle, from);
          if (index < 0) break;
          results.push({
            page: current,
            snippet: text.slice(Math.max(0, index - 28), index + query.length + 48).trim(),
          });
          from = index + Math.max(1, query.length);
        }
        if (run !== searchRunRef.current) return;
        setSearchProgress(current / Math.max(1, pageCount));
        if (results.length >= 200) break;
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }
      if (run !== searchRunRef.current) return;
      searchCacheRef.current.set(query.toLowerCase(), results);
      setSearchResults(results);
      if (results.length > 0) {
        setPage(results[0].page);
      }
    } catch {
      if (run === searchRunRef.current) setError("PDF 搜索失败");
    } finally {
      if (run === searchRunRef.current) setSearching(false);
    }
  };

  const cancelSearch = () => {
    searchRunRef.current += 1;
    setSearching(false);
  };

  return (
    <section className="pdf-reader">
      <header className="pdf-reader__head">
        <ReaderNavigation
          onBack={onBack}
          tocOpen={tocOpen}
          tocDisabled={toc.length === 0}
          onToc={() => {
            setSearchOpen(false);
            setTocOpen((value) => !value);
          }}
          searchOpen={searchOpen}
          onSearch={() => {
            setTocOpen(false);
            setSearchOpen((value) => !value);
          }}
        />
        <div className="pdf-reader__title">
          <strong>{meta.title}</strong>
          <small>
            PDF · {formatBytes(meta.size)} · {pageCount > 0 ? `${page}/${pageCount} 页` : "正在载入"}
          </small>
        </div>
        <div className="pdf-reader__tools">
          <button
            className="pdf-reader__spread-button"
            onClick={() => setSpread((value) => !value)}
            title="切换单页 / 双页"
          >
            {spread ? "双页" : "单页"}
          </button>
          <button className="icon-button" onClick={() => setScale((value) => Math.max(0.6, value - 0.15))} aria-label="缩小">
            −
          </button>
          <span>{Math.round(scale * 100)}%</span>
          <button className="icon-button" onClick={() => setScale((value) => Math.min(3, value + 0.15))} aria-label="放大">
            +
          </button>
        </div>
      </header>

      {searchPanel.mounted ? (
        <aside className="pdf-reader__toc pdf-reader__search" aria-label="PDF 全文搜索" data-closing={searchPanel.closing} inert={searchPanel.closing}>
          <div className="pdf-reader__toc-head">
            <strong>全文搜索</strong>
            <button className="icon-button" onClick={() => setSearchOpen(false)} aria-label="关闭搜索">
              <Icon name="x" size={15} />
            </button>
          </div>
          <div className="pdf-reader__search-row">
            <input
              ref={searchInput}
              value={searchQuery}
              aria-label="搜索 PDF 内容"
              placeholder="输入关键词"
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void searchPdf();
              }}
            />
            <button
              type="button"
              className="text-button"
              disabled={!doc || (!searching && !searchQuery.trim())}
              onClick={searching ? cancelSearch : () => void searchPdf()}
            >
              {searching ? "停止" : "搜索"}
            </button>
          </div>
          {searching ? (
            <div className="tts-progress pdf-reader__search-progress" aria-hidden="true">
              <span style={{ width: `${Math.round(searchProgress * 100)}%` }} />
            </div>
          ) : null}
          {searchResults.map((item, index) => (
            <button
              key={`${item.page}-${index}`}
              className="pdf-reader__search-result"
              onClick={() => {
                setPage(item.page);
                setSearchOpen(false);
              }}
            >
              <small>第 {item.page} 页</small>
              <span>{item.snippet}</span>
            </button>
          ))}
          {!searching && searchResults.length === 0 && highlightQuery && searchQuery.trim() === highlightQuery ? (
            <p className="pdf-reader__search-empty">没有找到匹配内容</p>
          ) : null}
          {!searching && searchResults.length > 0 ? (
            <p className="pdf-reader__search-empty">共 {searchResults.length} 条结果</p>
          ) : null}
        </aside>
      ) : null}

      {tocPanel.mounted ? (
        <aside className="pdf-reader__toc" data-closing={tocPanel.closing} inert={tocPanel.closing}>
          <div className="pdf-reader__toc-head">
            <strong>目录</strong>
            <button className="icon-button" onClick={() => setTocOpen(false)} aria-label="关闭目录">
              <Icon name="x" size={15} />
            </button>
          </div>
          {toc.map((item, index) => (
            <button
              key={`${item.page}-${item.title}-${index}`}
              className={`pdf-reader__toc-item ${item.level > 0 ? "pdf-reader__toc-item--sub" : ""}`}
              onClick={() => {
                setPage(item.page);
                setTocOpen(false);
              }}
            >
              <span>{item.title}</span>
              <small>{item.page}</small>
            </button>
          ))}
        </aside>
      ) : null}

      <div className={`pdf-reader__viewport ${(shown?.boxes.length ?? 0) > 1 ? "pdf-reader__viewport--spread" : ""}`}>
        {!error && (loading || rendering) ? (
          <div className="pdf-reader__hint pdf-reader__hint--pending" role="status">{loading ? "正在打开 PDF…" : "正在绘制页面…"}</div>
        ) : null}
        {error ? <div className="pdf-reader__hint pdf-reader__hint--error">{error}</div> : null}
        <div className="pdf-reader__pages" aria-busy={loading || rendering}>
          {(spread || shown?.boxes[1] ? [firstCanvas, secondCanvas] : [firstCanvas]).map((canvas, pageIndex) => (
            <div className="pdf-reader__page" hidden={!shown?.boxes[pageIndex]} key={pageIndex}>
              <canvas ref={canvas} className="pdf-reader__canvas" />
              {shown?.boxes[pageIndex]?.map((box, index) => (
                <span
                  key={index}
                  className="pdf-reader__highlight"
                  style={{
                    left: box.left,
                    top: box.top,
                    width: box.width,
                    height: box.height,
                  }}
                />
              ))}
            </div>
          ))}
        </div>
      </div>

      <footer className="pdf-reader__footer">
        <button className="page-button" onClick={() => go(-1)} disabled={page <= 1}>
          <Icon name="left" size={17} />
          <span>上一页</span>
        </button>
        <label className="pdf-reader__page-number">
          <input
            type="number"
            min={1}
            max={pageCount || 1}
            value={page}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (Number.isFinite(value)) setPage(Math.min(pageCount || 1, Math.max(1, value)));
            }}
          />
          <span>/ {pageCount || "—"}</span>
        </label>
        <button className="page-button" onClick={() => go(1)} disabled={pageCount === 0 || page >= pageCount}>
          <span>下一页</span>
          <Icon name="right" size={17} />
        </button>
      </footer>
    </section>
  );
}
