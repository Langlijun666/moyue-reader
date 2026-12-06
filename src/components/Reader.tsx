import { useCallback, useEffect, useRef, useState } from "react";
import { EpubCFI } from "epubjs";
import type { BookMeta, Progress, ReaderSettings, SearchResult, TocEntry } from "../types";
import { percentLabel } from "../lib/format";
import { recordReading } from "../lib/stats";
import { readerPalette, themePreset } from "../lib/themes";
import { deleteFont, getFont, putFont } from "../lib/db";
import {
  deleteBackground,
  getBackground,
  putBackground,
} from "../lib/db";
import { closeEpub, openEpub } from "../lib/epub";
import { decodeTxt, txtToEpub, TXT_LAYOUT } from "../lib/txt";
import { createTxtAnchorResolver } from "../lib/txtAnchors";
import {
  loadBookmarks,
  newBookmarkId,
  saveBookmarks,
  type Bookmark,
} from "../lib/bookmarks";
import {
  highlightFill,
  loadHighlights,
  newHighlightId,
  saveHighlights,
  type Highlight,
  type HighlightColor,
} from "../lib/highlights";
import { Icon } from "./Icons";
import { SelectionToolbar } from "./SelectionToolbar";
import { SettingsPanel } from "./SettingsPanel";
import { TocPanel } from "./TocPanel";
import { IS_ANDROID } from "../lib/platform";
import { createPageWheelGesture, wheelPixels } from "../lib/pageWheel";
import { prefersReducedMotion, usePanelPresence } from "../lib/motion";
import { animateArrival, capturePageCurl, type PageDirection, type PageMotion } from "../lib/pageMotion";
import { TtsPlayer, type TtsChapter } from "./TtsPlayer";
import { ReaderToolsPanel } from "./ReaderToolsPanel";
import { ReaderAction, ReaderNavigation } from "./ReaderNavigation";

interface SelectionDraft {
  cfi: string;
  text: string;
  chapter: string;
  percent: number;
  left: number;
  top: number;
}

type ToolsTab = "search" | "bookmarks" | "highlights";
type PageTurn = { queued: PageDirection[]; fast: boolean };

interface ReaderProps {
  meta: BookMeta;
  data: ArrayBuffer;
  settings: ReaderSettings;
  initialProgress?: Progress;
  onBack: () => void;
  onProgress: (progress: Progress) => void;
  onSettingsChange: (patch: Partial<ReaderSettings>) => void;
  onChangeCover: () => void;
  onOpenMusic: () => void;
  onToggleTheme: () => void;
  onQuickOpenShortcut: (event: KeyboardEvent) => boolean;
}

interface RawNavItem {
  id?: string;
  href?: string;
  label?: string;
  subitems?: RawNavItem[];
}

interface SearchIndexSection {
  index: number;
  href: string;
  chapter: string;
  text: string;
}

function hexToRgba(hex: string, alpha: number): string {
  const value = hex.replace("#", "");
  const normalized =
    value.length === 3
      ? value
          .split("")
          .map((part) => part + part)
          .join("")
      : value;
  const number = Number.parseInt(normalized, 16);
  if (!Number.isFinite(number)) return `rgba(49, 43, 36, ${alpha})`;
  const red = (number >> 16) & 255;
  const green = (number >> 8) & 255;
  const blue = number & 255;
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

export function Reader({
  meta,
  data,
  settings,
  initialProgress,
  onBack,
  onProgress,
  onSettingsChange,
  onChangeCover,
  onOpenMusic,
  onToggleTheme,
  onQuickOpenShortcut,
}: ReaderProps) {
  const viewerRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const bookRef = useRef<any>(null);
  const renditionRef = useRef<any>(null);
  const tocRef = useRef<TocEntry[]>([]);
  const flatTocRef = useRef<TocEntry[]>([]);
  const percentRef = useRef(initialProgress?.percent ?? 0);
  const settingsRef = useRef(settings);
  const onProgressRef = useRef(onProgress);
  const currentCfiRef = useRef(initialProgress?.cfi);
  const preferredPagedCfi = useRef<string | undefined>(undefined);
  const initializedTxtAnchors = useRef(false);
  const currentHrefRef = useRef("");
  const goToNextChapterRef = useRef<() => Promise<void>>(async () => {});
  const goToPrevChapterRef = useRef<() => Promise<void>>(async () => {});
  const flushReadingLocation = useRef<() => void>(() => {});
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [currentHref, setCurrentHref] = useState("");
  const [currentLabel, setCurrentLabel] = useState(initialProgress?.chapter || "正文");
  const [chapterNumber, setChapterNumber] = useState<number | null>(null);
  const [locationsTotal, setLocationsTotal] = useState(0);
  const [clock, setClock] = useState(() => new Date());
  const [battery, setBattery] = useState<{ level: number; charging: boolean } | null>(null);
  const [hasNextChapter, setHasNextChapter] = useState(false);
  const [hasPrevChapter, setHasPrevChapter] = useState(false);
  const [percent, setPercent] = useState(initialProgress?.percent ?? 0);
  const [ready, setReady] = useState(false);
  const [locationsReady, setLocationsReady] = useState(false);
  const locationsReadyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [tocOpen, setTocOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [ttsOpen, setTtsOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [toolsTab, setToolsTab] = useState<ToolsTab>("search");
  const [anchorWarning, setAnchorWarning] = useState("");
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [selection, setSelection] = useState<SelectionDraft | null>(null);
  const highlightsRef = useRef<Highlight[]>([]);
  const applyHighlightsRef = useRef<() => void>(() => {});
  const openHighlightRef = useRef<(id: string) => void>(() => {});
  const currentLabelRef = useRef(initialProgress?.chapter || "正文");
  const readingActivityRef = useRef(0);
  const customFontUrlRef = useRef<string | null>(null);
  const [backgroundUrl, setBackgroundUrl] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchDone, setSearchDone] = useState(0);
  const [searchTotal, setSearchTotal] = useState(0);
  const [searchHasRun, setSearchHasRun] = useState(false);
  const [searchTotalHits, setSearchTotalHits] = useState(0);
  const searchIndexRef = useRef<SearchIndexSection[] | null>(null);
  const searchRunRef = useRef(0);
  const [chromeHidden, setChromeHidden] = useState(IS_ANDROID);
  const [showTapHint, setShowTapHint] = useState(IS_ANDROID);
  const chromeHiddenRef = useRef(chromeHidden);
  const motionRef = useRef<PageMotion | undefined>(undefined);
  const lastTurnInput = useRef(-Infinity);
  const pageTurnRef = useRef<PageTurn | null>(null);
  const turnPageRef = useRef<(direction: "prev" | "next") => void>(() => {});
  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  const panelOpenRef = useRef(false);
  const tocPanel = usePanelPresence(tocOpen);
  const settingsPanel = usePanelPresence(settingsOpen);
  const toolsPanel = usePanelPresence(toolsOpen);
  const suppressClickUntilRef = useRef(0);
  const stopPageMotion = useCallback(() => {
    const motion = motionRef.current;
    motionRef.current = undefined;
    motion?.cancel();
    return Boolean(motion);
  }, []);
  const interruptPageTurns = useCallback(() => {
    pageTurnRef.current = null;
    lastTurnInput.current = -Infinity;
    stopPageMotion();
  }, [stopPageMotion]);
  const trackMotion = useCallback((motion: PageMotion) => {
    motionRef.current = motion;
    void motion.finished.then(() => {
      if (motionRef.current === motion) motionRef.current = undefined;
    });
  }, []);
  useEffect(() => {
    chromeHiddenRef.current = chromeHidden;
  }, [chromeHidden]);

  useEffect(() => {
    if (!IS_ANDROID) return;
    const tick = () => setClock(new Date());
    tick();
    const timer = window.setInterval(tick, 30_000);
    let manager:
      | {
          level: number;
          charging: boolean;
          addEventListener: (type: string, listener: () => void) => void;
          removeEventListener: (type: string, listener: () => void) => void;
        }
      | null = null;
    let disposed = false;
    const sync = () => {
      if (!disposed && manager) {
        setBattery({ level: manager.level, charging: manager.charging });
      }
    };
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<NonNullable<typeof manager>>;
    };
    nav.getBattery
      ?.()
      .then((value) => {
        if (disposed) return;
        manager = value;
        sync();
        value.addEventListener("levelchange", sync);
        value.addEventListener("chargingchange", sync);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      if (manager) {
        manager.removeEventListener("levelchange", sync);
        manager.removeEventListener("chargingchange", sync);
      }
    };
  }, []);

  const collapseChrome = useCallback(() => {
    if (IS_ANDROID && !chromeHiddenRef.current) setChromeHidden(true);
  }, []);

  const isScrollMode = settings.readingMode === "scroll";
  const effectiveColumns = IS_ANDROID ? 1 : settings.columns;
  const themeLabel =
    settings.theme === "custom" ? "自定义" : themePreset(settings.theme).label;
  const themeIcon =
    settings.theme === "custom"
      ? "spark"
      : themePreset(settings.theme).dark
        ? "moon"
        : "sun";

  // The scroll manager only knows the section, not the paragraph the reader is
  // looking at. Turn the visible text position into a CFI for bookmarks and for
  // restoring the exact spot after switching reading modes.
  const currentScrollCfi = useCallback((): string => {
    const rendition = renditionRef.current;
    const viewer = viewerRef.current;
    if (!rendition || !viewer) return "";
    const scroller = viewer.querySelector<HTMLElement>(".epub-container");
    const scrollerRect = scroller?.getBoundingClientRect();
    if (!scroller || !scrollerRect) return "";
    const rawContents = rendition.getContents?.() ?? [];
    for (const content of Array.isArray(rawContents) ? rawContents : [rawContents]) {
      const doc = content?.document as Document | undefined;
      const frame = doc?.defaultView?.frameElement as HTMLIFrameElement | null;
      const frameRect = frame?.getBoundingClientRect();
      if (!frameRect || frameRect.bottom <= scrollerRect.top || frameRect.top >= scrollerRect.bottom) {
        continue;
      }
      const { text, nodes } = collectTextNodes(doc);
      if (!text.trim()) continue;
      const position = getVisibleTextPosition(doc, nodes, 14);
      if (!position) continue;
      try {
        const range = doc!.createRange();
        range.setStart(position.node, position.offset);
        range.setEnd(position.node, position.offset);
        const cfi =
          content?.cfiFromRange?.(range) ?? content?.section?.cfiFromRange?.(range);
        if (cfi) return cfi;
      } catch {
        // Try the next visible section.
      }
    }
    return "";
  }, []);

  const alignScrollToCfi = useCallback((cfi: string) => {
    const scroller = viewerRef.current?.querySelector<HTMLElement>(".epub-container");
    if (!scroller) return;
    try {
      const range: Range | undefined = renditionRef.current?.getRange(cfi);
      const frame = range?.startContainer.ownerDocument?.defaultView?.frameElement;
      if (!range || !frame) return;
      let anchor = range.getBoundingClientRect();
      if (!anchor.height) {
        const node = range.startContainer;
        const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
        if (element) anchor = element.getBoundingClientRect();
      }
      if (!anchor.height) return;
      const offset = frame.getBoundingClientRect().top + anchor.top -
        scroller.getBoundingClientRect().top;
      if (Math.abs(offset) > 4) scroller.scrollTop += offset;
    } catch {
      // A CFI can outlive a section that has been removed from the viewport.
    }
  }, []);

  const jumpToCfi = useCallback(
    async (cfi: string) => {
      collapseChrome();
      const rendition = renditionRef.current;
      if (!rendition) return;
      try {
        if (!isScrollMode) preferredPagedCfi.current = cfi;
        await rendition.display(cfi);
        if (isScrollMode && renditionRef.current === rendition) alignScrollToCfi(cfi);
      } catch {
        // An obsolete anchor must not interrupt the current reading session.
      }
    },
    [alignScrollToCfi, collapseChrome, isScrollMode],
  );

  const returnToShelf = () => {
    flushReadingLocation.current();
    onBack();
  };

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // Columns and vertical layout are desktop-only features; never let a saved
  // desktop value leak into the phone reader.
  useEffect(() => {
    if (!IS_ANDROID) return;
    if (settings.columns !== 1 || settings.vertical) {
      onSettingsChange({ columns: 1, vertical: false });
    }
  }, [settings.columns, settings.vertical, onSettingsChange]);

  useEffect(() => {
    if (!IS_ANDROID) return;
    const timer = window.setTimeout(() => setShowTapHint(false), 6000);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    let disposed = false;
    let objectUrl: string | null = null;
    const loadBackground = async () => {
      if (!settings.backgroundImageId) {
        setBackgroundUrl(null);
        return;
      }
      try {
        const record = await getBackground(settings.backgroundImageId);
        if (!record || disposed) return;
        objectUrl = URL.createObjectURL(
          new Blob([record.data], { type: record.type || "image/jpeg" }),
        );
        setBackgroundUrl(objectUrl);
      } catch {
        // A missing background should not prevent reading.
      }
    };
    void loadBackground();
    return () => {
      disposed = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [settings.backgroundImageId]);

  useEffect(() => {
    let disposed = false;
    let objectUrl: string | null = null;
    const loadFont = async () => {
      if (!settings.customFontId) {
        if (customFontUrlRef.current) {
          URL.revokeObjectURL(customFontUrlRef.current);
          customFontUrlRef.current = null;
        }
        const rendition = renditionRef.current;
        if (rendition) applyReaderTheme(rendition, settingsRef.current, null);
        return;
      }
      try {
        const record = await getFont(settings.customFontId);
        if (!record || disposed) return;
        objectUrl = URL.createObjectURL(
          new Blob([record.data], { type: "font/ttf" }),
        );
        customFontUrlRef.current = objectUrl;
        const rendition = renditionRef.current;
        if (!rendition) return;
        applyReaderTheme(rendition, settingsRef.current, objectUrl);
        const contents = rendition.getContents?.() ?? [];
        for (const content of Array.isArray(contents) ? contents : [contents]) {
          injectCustomFont(content?.document, objectUrl);
        }
      } catch {
        // A broken font should not prevent reading.
      }
    };
    void loadFont();
    return () => {
      disposed = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        if (customFontUrlRef.current === objectUrl) customFontUrlRef.current = null;
      }
    };
  }, [settings.customFontId]);

  useEffect(() => {
    let pending = 0;
    let lastTick = Date.now();
    let disposed = false;
    readingActivityRef.current = Date.now();
    const markActive = () => {
      readingActivityRef.current = Date.now();
    };
    const events = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"];
    for (const event of events) {
      window.addEventListener(event, markActive, { passive: true });
    }
    const flush = () => {
      if (pending >= 1) {
        recordReading(meta.id, meta.title, Math.round(pending), 0);
        pending = 0;
      }
    };
    const timer = window.setInterval(() => {
      if (disposed) return;
      const now = Date.now();
      const delta = (now - lastTick) / 1000;
      lastTick = now;
      const active =
        document.visibilityState === "visible" &&
        now - readingActivityRef.current < 10 * 60_000;
      if (active) pending += Math.max(0, Math.min(delta, 30));
      if (pending >= 20) flush();
    }, 15_000);
    const onVisibility = () => {
      if (document.visibilityState !== "visible") flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("beforeunload", flush);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      for (const event of events) {
        window.removeEventListener(event, markActive);
      }
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [collapseChrome, meta.id, meta.title]);

  useEffect(() => {
    onProgressRef.current = onProgress;
  }, [onProgress]);

  useEffect(() => {
    tocRef.current = toc;
    flatTocRef.current = flattenToc(toc);
  }, [toc]);

  useEffect(() => {
    panelOpenRef.current = tocOpen || settingsOpen || ttsOpen || toolsOpen || moreOpen;
    if (panelOpenRef.current) {
      interruptPageTurns();
    }
  }, [tocOpen, settingsOpen, ttsOpen, toolsOpen, moreOpen, interruptPageTurns]);

  useEffect(() => {
    if (!IS_ANDROID) return;
    const handler = (event: Event) => {
      if (selection) {
        setSelection(null);
        event.preventDefault();
        return;
      }
      if (toolsOpen) {
        setToolsOpen(false);
        event.preventDefault();
        return;
      }
      if (settingsOpen) {
        setSettingsOpen(false);
        event.preventDefault();
        return;
      }
      if (tocOpen) {
        setTocOpen(false);
        event.preventDefault();
        return;
      }
      if (ttsOpen) {
        setTtsOpen(false);
        event.preventDefault();
      }
    };
    window.addEventListener("moyue:android-back", handler);
    return () => window.removeEventListener("moyue:android-back", handler);
  }, [selection, toolsOpen, settingsOpen, tocOpen, ttsOpen]);

  useEffect(() => {
    currentLabelRef.current = currentLabel;
  }, [currentLabel]);

  useEffect(() => {
    highlightsRef.current = highlights;
    applyHighlightsRef.current?.();
  }, [highlights]);

  useEffect(() => {
    setBookmarks(loadBookmarks(meta.id));
    const savedHighlights = loadHighlights(meta.id);
    highlightsRef.current = savedHighlights;
    setHighlights(savedHighlights);
    setSelection(null);
    searchIndexRef.current = null;
    setSearchResults([]);
    setSearchHasRun(false);
    setSearchTotalHits(0);
    setSearchQuery("");
    setToolsOpen(false);
  }, [meta.id]);

  useEffect(() => {
    let disposed = false;
    const viewer = viewerRef.current;
    if (!viewer) return;

    setReady(false);
    setError(null);
    setLocationsReady(false);
    locationsReadyRef.current = false;
    setLocationsTotal(0);
    setChapterNumber(null);
    setToc([]);
    tocRef.current = [];
    interruptPageTurns();

    // epub.js mutates its input while unpacking; keep the stored copy clean.
    // TXT books are converted to a small in-memory EPUB so the same reader,
    // TOC, themes and progress tracking can be reused.
    let book: any = null;
    let removeViewerWheel: (() => void) | null = null;
    let removeScrollListener: (() => void) | null = null;
    let resizeTimer = 0;
    let resizeHandler: (() => void) | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let scrollTimer = 0;
    let saveVisibleLocation: (() => void) | undefined;
    const opening = new AbortController();

    const boot = async () => {
      try {
        const txt = meta.format === "txt" ? decodeTxt(data) : undefined;
        const source = txt === undefined ? data : await txtToEpub(txt, meta.title, meta.author, meta.id);
        if (disposed) return;

        book = await openEpub(source, opening.signal);
        if (disposed) {
          closeEpub(book);
          return;
        }
        bookRef.current = book;
        if (txt !== undefined && !initializedTxtAnchors.current) {
          const savedBookmarks = loadBookmarks(meta.id);
          const savedHighlights = loadHighlights(meta.id);
          const legacy = [initialProgress, ...savedBookmarks, ...savedHighlights]
            .some((anchor) => anchor && anchor.txtLayout !== TXT_LAYOUT);
          if (legacy) {
            const restoreAnchor = createTxtAnchorResolver(txt, meta.title);
            if (initialProgress) currentCfiRef.current = restoreAnchor(initialProgress, true)?.cfi;
            setBookmarks(savedBookmarks.map((bookmark) => {
              if (bookmark.txtLayout === TXT_LAYOUT) return bookmark;
              const location = restoreAnchor(bookmark, true);
              return location ? { ...bookmark, ...location, href: undefined, offset: undefined } : bookmark;
            }));
            const migrated = savedHighlights.map((highlight) => {
              const location = restoreAnchor(highlight);
              return location ? { ...highlight, ...location } : highlight;
            });
            highlightsRef.current = migrated;
            setHighlights(migrated);
          }
          initializedTxtAnchors.current = true;
        }

        let layoutWidth = viewer.clientWidth || 900;
        let layoutHeight = viewer.clientHeight || 640;
        const rendition = book.renderTo(viewer, {
          width: layoutWidth,
          height: layoutHeight,
          flow: isScrollMode ? "scrolled-continuous" : "paginated",
          ...(isScrollMode ? { manager: "continuous" } : {}),
          spread: effectiveColumns === 2 && !isScrollMode ? "always" : "none",
          allowScriptedContent: false,
        });
        renditionRef.current = rendition;
        applyReaderTheme(rendition, settingsRef.current, customFontUrlRef.current);

        const wheelDocs = new WeakSet<Document>();
        const pageWheel = createPageWheelGesture();
        let lastAndroidWheel = -Infinity;
        let scrollFraction = 0;
        const onWheel = (event: WheelEvent) => {
          if (panelOpenRef.current || event.ctrlKey || event.metaKey) return;
          if (settingsRef.current.readingMode === "scroll") {
            const scroller = viewer.querySelector<HTMLElement>(".epub-container") ?? viewer;
            const pageHeight = IS_ANDROID ? 100 : scroller.clientHeight;
            const delta = wheelPixels(event.deltaY, event.deltaMode, pageHeight);
            if (!delta || (IS_ANDROID && Math.abs(delta) < 18)) return;
            event.preventDefault();
            if (IS_ANDROID) {
              scroller.scrollTop += delta;
            } else {
              const pixels = scrollFraction + delta;
              const whole = Math.trunc(pixels);
              scrollFraction = pixels - whole;
              if (whole) scroller.scrollTop += whole;
            }
            return;
          }

          if (IS_ANDROID) {
            const delta = wheelPixels(event.deltaY, event.deltaMode, 100);
            if (Math.abs(delta) < 18) return;
            event.preventDefault();
            const now = performance.now();
            if (now - lastAndroidWheel < 520) return;
            lastAndroidWheel = now;
            turnPageRef.current(delta > 0 ? "next" : "prev");
            return;
          }

          if (!event.deltaX && !event.deltaY) return;
          event.preventDefault();
          const direction = pageWheel(event, performance.now());
          if (direction) turnPageRef.current(direction);
        };

        rendition.hooks.content.register((contents: any) => {
          const document = contents?.document as Document | undefined;
          if (!document || wheelDocs.has(document)) return;
          wheelDocs.add(document);
          injectCustomFont(document, customFontUrlRef.current);
          document.addEventListener("wheel", onWheel, { passive: false });
          document.addEventListener(
            "pointerdown",
            () => {
              readingActivityRef.current = Date.now();
            },
            { passive: true },
          );
          document.addEventListener(
            "wheel",
            () => {
              readingActivityRef.current = Date.now();
            },
            { passive: true },
          );
          if (IS_ANDROID) {
            const isInteractive = (target: EventTarget | null) =>
              target instanceof Element &&
              Boolean(target.closest("a, button, input, textarea, select"));
            const handleTap = (clientX: number, target: EventTarget | null): boolean => {
              if (isInteractive(target)) return false;
              const selection = document.getSelection();
              if (selection && selection.toString().trim()) return false;
              // The toolbar is a menu, not a reading layout. Any tap while it
              // is open simply dismisses it, without turning a page.
              if (!chromeHiddenRef.current) {
                setChromeHidden(true);
                setShowTapHint(false);
                return true;
              }
              if (settingsRef.current.readingMode !== "scroll") {
                const frame = document.defaultView?.frameElement as HTMLElement | null;
                const frameRect = frame?.getBoundingClientRect();
                const viewport = frame?.closest(".reader__viewport")?.getBoundingClientRect();
                if (frameRect && viewport && viewport.width > 0) {
                  const x = frameRect.left + clientX - viewport.left;
                  if (Number.isFinite(x) && x >= 0 && x <= viewport.width) {
                    if (x < viewport.width * 0.3) {
                      turnPageRef.current("prev");
                      return true;
                    }
                    if (x > viewport.width * 0.7) {
                      turnPageRef.current("next");
                      return true;
                    }
                  }
                }
              }
              setChromeHidden((visible) => !visible);
              setShowTapHint(false);
              return true;
            };

            let touchStartX = 0;
            let touchStartY = 0;
            let touching = false;
            document.addEventListener(
              "touchstart",
              (event: TouchEvent) => {
                const touch = event.touches[0];
                if (!touch) return;
                touching = true;
                touchStartX = touch.clientX;
                touchStartY = touch.clientY;
              },
              { passive: true },
            );
            document.addEventListener(
              "touchend",
              (event: TouchEvent) => {
                if (!touching) return;
                touching = false;
                const touch = event.changedTouches[0];
                if (!touch) return;
                const dx = touch.clientX - touchStartX;
                const dy = touch.clientY - touchStartY;
                if (settingsRef.current.readingMode !== "scroll") {
                  if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) {
                    suppressClickUntilRef.current = Date.now() + 500;
                    turnPageRef.current(dx < 0 ? "next" : "prev");
                    return;
                  }
                }
                // A real tap toggles the toolbar even on WebViews where the
                // synthesized click is unreliable. Suppress the click that
                // follows so the chrome does not immediately toggle back.
                if (Math.abs(dx) <= 12 && Math.abs(dy) <= 12) {
                  if (handleTap(touch.clientX, event.target)) {
                    suppressClickUntilRef.current = Date.now() + 500;
                  }
                }
              },
              { passive: true },
            );
            document.addEventListener("click", (event: MouseEvent) => {
              if (Date.now() < suppressClickUntilRef.current) return;
              handleTap(event.clientX, event.target);
            });
          }

          // Key events inside the epub.js iframe do not bubble to the parent
          // window, so forward them to the same reader shortcut handler.
          document.addEventListener("keydown", (event: KeyboardEvent) => {
            readingActivityRef.current = Date.now();
            keyHandlerRef.current(event);
          });

          const showSelection = () => {
            window.setTimeout(() => {
              if (disposed) return;
              const sel = document.getSelection();
              if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
                setSelection(null);
                return;
              }
              const range = sel.getRangeAt(0);
              const text = sel.toString().replace(/\s+/g, " ").trim();
              if (!text) {
                setSelection(null);
                return;
              }
              let cfi = "";
              try {
                cfi =
                  contents.section?.cfiFromRange?.(range) ??
                  contents.cfiFromRange?.(range) ??
                  "";
              } catch {
                cfi = "";
              }
              if (!cfi) {
                setSelection(null);
                return;
              }
              const rect = range.getBoundingClientRect();
              const frame = document.defaultView?.frameElement as HTMLElement | null;
              const frameRect = frame?.getBoundingClientRect();
              if (!frameRect) return;
              const rawLeft = frameRect.left + rect.left;
              const left = Math.min(
                Math.max(12, rawLeft),
                Math.max(12, window.innerWidth - 286),
              );
              const rawTop = frameRect.top + rect.top - 52;
              const top =
                rawTop < 76 ? frameRect.top + rect.bottom + 10 : rawTop;
              const section = book.spine.get(cfi);
              const index = currentTocIndex(flatTocRef.current, section?.href ?? "", cfi, section, rendition);
              setSelection({
                cfi,
                text: text.slice(0, 400),
                chapter: flatTocRef.current[index]?.label || currentLabelRef.current,
                percent: percentRef.current,
                left,
                top,
              });
            }, 10);
          };

          document.addEventListener("mouseup", showSelection);
          document.addEventListener("touchend", showSelection);
          document.addEventListener("mousedown", () => setSelection(null));
        });
        viewer.addEventListener("wheel", onWheel, { passive: false });
        removeViewerWheel = () => viewer.removeEventListener("wheel", onWheel);

        let resizeAfterDisplay = false;
        const onResize = () => {
          if (resizeTimer) window.clearTimeout(resizeTimer);
          resizeTimer = window.setTimeout(() => {
            if (renditionRef.current !== rendition) return;
            const width = viewer.clientWidth;
            const height = viewer.clientHeight;
            resizeAfterDisplay = false;
            if (width > 0 && height > 0 && (width !== layoutWidth || height !== layoutHeight)) {
              try {
                const location = rendition.currentLocation();
                const saved = currentCfiRef.current;
                const start = location?.start?.cfi;
                const pagedAnchor = saved && start && cfiIsWithin(saved, start, location.end?.cfi)
                  ? saved
                  : start;
                const anchor = isScrollMode ? currentScrollCfi() || start : pagedAnchor;
                if (!anchor) {
                  resizeAfterDisplay = true;
                  return;
                }
                if (!isScrollMode) preferredPagedCfi.current = anchor;
                // epub.js clears its views and only reloads them automatically after reporting a location.
                const willRestore = Boolean(rendition.location?.start);
                rendition.resize(width, height, anchor);
                if (!willRestore) void rendition.display(anchor).catch(() => undefined);
                layoutWidth = width;
                layoutHeight = height;
              } catch {
                // The rendition may be between teardown and re-render.
              }
            }
          }, 120);
        };
        const retryResize = () => {
          if (!resizeAfterDisplay) return;
          resizeAfterDisplay = false;
          onResize();
        };
        rendition.on("rendered", retryResize);
        rendition.on("relocated", retryResize);
        if (!IS_ANDROID && typeof ResizeObserver !== "undefined") {
          resizeObserver = new ResizeObserver(onResize);
          resizeObserver.observe(viewer);
        } else {
          resizeHandler = onResize;
          window.addEventListener("resize", onResize);
        }

        const navigation = await book.loaded.navigation;
        if (disposed) return;
        let entries = mapToc(navigation?.toc ?? []);
        if (entries.length <= 1) {
          const scanned = await buildSpineToc(book, opening.signal);
          if (disposed) return;
          if (scanned.length > entries.length) entries = scanned;
        }
        setToc(entries);
        tocRef.current = entries;
        flatTocRef.current = flattenToc(entries);

        const startCfi = currentCfiRef.current;
        preferredPagedCfi.current = isScrollMode ? undefined : startCfi;
        try {
          await rendition.display(startCfi);
          if (startCfi && isScrollMode) alignScrollToCfi(startCfi);
        } catch {
          if (disposed) return;
          preferredPagedCfi.current = undefined;
          await rendition.display();
        }
        if (disposed) return;

        setReady(true);

        const applyHighlights = () => {
          const annotations = rendition.annotations;
          if (!annotations) return;
          for (const highlight of highlightsRef.current) {
            if (meta.format === "txt" && highlight.txtLayout !== TXT_LAYOUT) continue;
            try {
              annotations.remove(highlight.cfi, "highlight");
              annotations.highlight(
                highlight.cfi,
                { id: highlight.id },
                () => openHighlightRef.current(highlight.id),
                "moyue-highlight",
                {
                  fill: highlightFill(highlight.color),
                  "fill-opacity": "0.3",
                },
              );
            } catch {
              // The section may not be rendered yet.
            }
          }
        };
        applyHighlightsRef.current = applyHighlights;
        openHighlightRef.current = () => openTools("highlights");
        rendition.on("rendered", applyHighlights);
        applyHighlights();

        let lastSaved: Pick<Progress, "cfi" | "percent" | "chapter"> | undefined;
        const updateFromLocation = (location: any, scrollCfi?: string) => {
          const visibleCfi = scrollCfi || location?.start?.cfi;
          if (!visibleCfi || disposed) return;
          // Pagination may land at the start of the page containing a restored
          // CFI. Keep the precise anchor while that same page remains visible.
          let cfi = visibleCfi;
          const preferred = preferredPagedCfi.current;
          if (!isScrollMode && preferred) {
            if (cfiIsWithin(preferred, visibleCfi, location?.end?.cfi)) cfi = preferred;
            else preferredPagedCfi.current = undefined;
          }
          const section = book.spine.get(cfi);
          const href = section?.href ?? location?.start?.href ?? "";
          const chapters = flatTocRef.current;
          const index = currentTocIndex(chapters, href, cfi, section, rendition);
          const entry = chapters[index];
          const label = entry?.label || "正文";
          const currentTarget = entry?.href || href;
          const spine = book.spine?.spineItems ?? [];
          const sectionIndex = section?.index ?? 0;
          setChapterNumber(entry ? index + 1 : spine.length ? sectionIndex + 1 : null);
          setHasPrevChapter(entry ? index > 0 : sectionIndex > 0);
          setHasNextChapter(entry ? index < chapters.length - 1 : sectionIndex < spine.length - 1);

          let nextPercent = spine.length > 1 ? sectionIndex / (spine.length - 1) : 0;
          if (locationsReadyRef.current && book.locations.length() > 0) {
            try {
              const indexed = book.locations.percentageFromCfi(cfi);
              if (Number.isFinite(indexed)) nextPercent = indexed;
            } catch {
              // Retain the spine-based estimate for an unindexed anchor.
            }
          }
          const percent = Math.max(0, Math.min(1, nextPercent));
          currentCfiRef.current = cfi;
          currentHrefRef.current = currentTarget;
          currentLabelRef.current = label;
          percentRef.current = percent;
          setCurrentHref(currentTarget);
          setCurrentLabel(label);
          setPercent(percent);
          if (!lastSaved || lastSaved.cfi !== cfi || lastSaved.percent !== percent || lastSaved.chapter !== label) {
            lastSaved = { cfi, percent, chapter: label };
            onProgressRef.current({
              ...lastSaved,
              updatedAt: Date.now(),
              txtLayout: meta.format === "txt" ? TXT_LAYOUT : undefined,
            });
          }
        };

        const updateScrollLocation = () => {
          if (disposed) return;
          const cfi = currentScrollCfi();
          updateFromLocation(cfi ? null : rendition.currentLocation?.(), cfi);
        };

        const attachScrollListener = () => {
          const scroller = viewer.querySelector<HTMLElement>(".epub-container");
          if (!scroller) return;
          const onScroll = () => {
            if (scrollTimer) return;
            scrollTimer = window.setTimeout(() => {
              scrollTimer = 0;
              updateScrollLocation();
            }, 90);
          };
          scroller.addEventListener("scroll", onScroll, { passive: true });
          removeScrollListener = () => {
            scroller.removeEventListener("scroll", onScroll);
            if (scrollTimer) {
              window.clearTimeout(scrollTimer);
              scrollTimer = 0;
            }
          };
        };

        if (isScrollMode) {
          attachScrollListener();
          saveVisibleLocation = updateScrollLocation;
          flushReadingLocation.current = updateScrollLocation;
          window.addEventListener("pagehide", updateScrollLocation);
          window.requestAnimationFrame(updateScrollLocation);
        } else {
          rendition.on("relocated", (location: any) => updateFromLocation(location));
          window.requestAnimationFrame(() => {
            if (disposed) return;
            const current = rendition.currentLocation?.();
            if (current) updateFromLocation(current);
          });
        }

        // epub.js waits 100ms after every spine section by default. For a
        // 1000+ chapter TXT that keeps the progress bar disabled for minutes.
        // Remove the artificial pause so locations are ready quickly.
        book.locations.pause = 0;
        book.locations
          .generate(1600)
          .then(() => {
            if (disposed) return;
            locationsReadyRef.current = true;
            setLocationsReady(true);
            setLocationsTotal(book.locations.length());
            if (isScrollMode) {
              updateScrollLocation();
            } else {
              const current = rendition.currentLocation?.();
              if (current) updateFromLocation(current);
            }
          })
          .catch(() => {
            if (!disposed) setLocationsReady(false);
          });
      } catch (err) {
        if (disposed) return;
        console.error(err);
        setError(
          meta.format === "txt"
            ? "这段文字暂时打不开。TXT 文件可能为空，或编码无法识别。"
            : "这本书暂时打不开。文件可能损坏，或不是标准的 EPUB。",
        );
      }
    };

    void boot();

    return () => {
      saveVisibleLocation?.();
      interruptPageTurns();
      if (saveVisibleLocation) window.removeEventListener("pagehide", saveVisibleLocation);
      flushReadingLocation.current = () => {};
      disposed = true;
      opening.abort();
      applyHighlightsRef.current = () => {};
      openHighlightRef.current = () => {};
      resizeObserver?.disconnect();
      if (resizeHandler) window.removeEventListener("resize", resizeHandler);
      if (resizeTimer) window.clearTimeout(resizeTimer);
      removeViewerWheel?.();
      removeScrollListener?.();
      if (scrollTimer) {
        window.clearTimeout(scrollTimer);
        scrollTimer = 0;
      }
      closeEpub(book);
      renditionRef.current = null;
      bookRef.current = null;
    };
    // The reader is intentionally tied to a book identity and reading mode,
    // not every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta.id, isScrollMode, effectiveColumns]);

  useEffect(() => {
    const rendition = renditionRef.current;
    if (!rendition) return;
    applyReaderTheme(rendition, settings, customFontUrlRef.current);
  }, [settings]);

  const turnPage = useCallback(async (direction: PageDirection, repeat = false) => {
    const viewer = viewerRef.current;
    const rendition = renditionRef.current;
    if (!viewer || !rendition || panelOpenRef.current) return;
    const interrupted = stopPageMotion();
    const now = performance.now();
    const quickPaperTurn = settingsRef.current.pageEffect === "curl"
      && (interrupted || now - lastTurnInput.current < 380);
    lastTurnInput.current = now;
    const pending = pageTurnRef.current;
    if (pending) {
      pending.fast = true;
      // Preserve individual clicks and presses, without building a backlog on key hold.
      if (!repeat || !pending.queued.length) pending.queued.push(direction);
      return;
    }

    const turn: PageTurn = { queued: [direction], fast: quickPaperTurn || repeat };
    pageTurnRef.current = turn;
    const isCurrent = () => pageTurnRef.current === turn && renditionRef.current === rendition;
    collapseChrome();
    setSelection(null);
    try {
      while (turn.queued.length && isCurrent()) {
        const step = turn.queued.shift()!;
        const before = rendition.currentLocation?.();
        if (step === "next" ? before?.atEnd : before?.atStart) continue;

        const settings = settingsRef.current;
        const effect = turn.fast || prefersReducedMotion() ? "none" : settings.pageEffect;
        const rtl = rendition.settings?.direction === "rtl";
        const visualDirection = rtl ? (step === "next" ? "prev" : "next") : step;
        const curl = effect === "curl"
          ? capturePageCurl(viewer, visualDirection, readerPalette(settings).background)
          : undefined;
        let captured = false;
        if (curl) {
          trackMotion(curl);
          captured = await curl.ready;
          if (!isCurrent()) return;
        }

        try {
          if (step === "next") await rendition.next();
          else await rendition.prev();
        } catch {
          // Try the adjacent chapter if the current layout could not turn a page.
        }
        if (!isCurrent()) return;
        let arrived = rendition.currentLocation?.()?.start?.cfi;
        if (!arrived || arrived === before?.start?.cfi) {
          if (step === "next") await goToNextChapterRef.current();
          else await goToPrevChapterRef.current();
          if (!isCurrent()) return;
          arrived = rendition.currentLocation?.()?.start?.cfi;
        }
        if (!arrived || arrived === before?.start?.cfi) {
          curl?.cancel();
          continue;
        }
        if (step === "next") recordReading(meta.id, meta.title, 0, 1);
        if (effect === "none" || turn.fast || prefersReducedMotion()) {
          curl?.cancel();
        } else if (captured && curl) {
          curl.play();
        } else {
          const motion = animateArrival(viewer, effect, visualDirection);
          if (motion) trackMotion(motion);
        }
      }
    } catch {
      if (isCurrent()) stopPageMotion();
    } finally {
      if (isCurrent()) pageTurnRef.current = null;
    }
  }, [collapseChrome, meta.id, meta.title, stopPageMotion, trackMotion]);

  useEffect(() => {
    turnPageRef.current = turnPage;
  }, [turnPage]);

  const loadCurrentChapterText = useCallback(async (): Promise<TtsChapter | null> => {
    const book = bookRef.current;
    const rendition = renditionRef.current;
    if (!book || !rendition) return null;

    const location = rendition.currentLocation?.();
    const href = (location?.start?.href ?? "").split("#")[0];
    const sections = book.spine?.spineItems ?? [];
    const sectionIndex = sections.findIndex(
      (item: any) => (item.href ?? "").split("#")[0] === href,
    );
    const rawContents = rendition.getContents?.() ?? [];
    const contents = Array.isArray(rawContents) ? rawContents : [rawContents];
    const holder =
      contents.find((item: any) => (item?.section?.href ?? "").split("#")[0] === href) ??
      contents[0];
    let documentElement = holder?.document as Document | undefined;

    if (!documentElement) {
      const frame = viewerRef.current?.querySelector<HTMLIFrameElement>("iframe");
      documentElement = frame?.contentDocument ?? undefined;
    }

    const { text, nodes } = collectTextNodes(documentElement);
    if (text.trim().length <= 5) return null;

    let startOffset = getVisibleTextPosition(documentElement, nodes)?.textOffset ?? 0;
    if (startOffset === 0) {
      try {
        const range = await book.getRange(location?.start?.cfi);
        let startContainer = range?.startContainer;
        let startNodeOffset = range?.startOffset ?? 0;
        if (startContainer && startContainer.nodeType !== Node.TEXT_NODE) {
          const walker = documentElement?.createTreeWalker(
            startContainer,
            NodeFilter.SHOW_TEXT,
          );
          const firstText = walker?.nextNode();
          if (firstText) {
            startContainer = firstText;
            startNodeOffset = 0;
          }
        }
        if (startContainer) {
          const entry = nodes.find((node) => node.node === startContainer);
          if (entry) {
            startOffset = Math.min(text.length, entry.start + startNodeOffset);
          }
        }
      } catch {
        // Fall back to the chapter start if the visible range cannot be resolved.
      }
    }

    return {
      text,
      startOffset,
      sectionIndex: Math.max(0, sectionIndex),
      href,
    };
  }, []);

  const loadNextChapterText = useCallback(async (): Promise<TtsChapter | null> => {
    const book = bookRef.current;
    const rendition = renditionRef.current;
    if (!book || !rendition) return null;

    const currentHref = (rendition.currentLocation?.()?.start?.href ?? "").split("#")[0];
    const items = book.spine?.spineItems ?? [];
    const index = items.findIndex(
      (item: any) => (item.href ?? "").split("#")[0] === currentHref,
    );
    if (index < 0) return null;

    for (let nextIndex = index + 1; nextIndex < items.length; nextIndex += 1) {
      const item = items[nextIndex];
      if (item.linear === false) continue;
      try {
        await rendition.display(item.href);
        await new Promise((resolve) => window.setTimeout(resolve, 260));
        const { text } = collectTextNodes(item.document);
        if (text.trim().length > 20) {
          return {
            text,
            startOffset: 0,
            sectionIndex: nextIndex,
            href: item.href,
          };
        }
      } catch {
        // Try the following section if this one cannot be displayed.
      }
    }
    return null;
  }, []);

  const ttsHighlightRef = useRef<string | null>(null);

  const clearTtsHighlight = useCallback(() => {
    const rendition = renditionRef.current;
    const cfi = ttsHighlightRef.current;
    if (rendition && cfi) {
      try {
        rendition.annotations?.remove(cfi, "highlight");
      } catch {
        // The iframe may have been torn down already.
      }
    }
    ttsHighlightRef.current = null;
  }, []);

  const highlightTtsSentence = useCallback(
    async (chapter: TtsChapter, start: number, length: number) => {
      const book = bookRef.current;
      const rendition = renditionRef.current;
      if (!book || !rendition) return;
      const item = book.spine?.spineItems?.[chapter.sectionIndex];
      if (!item) return;

      try {
        if (!item.document) {
          await item.load(book.load.bind(book));
        }
        const { nodes } = collectTextNodes(item.document);
        const startPosition = locateOffset(nodes, start);
        const endPosition = locateOffset(nodes, start + length);
        if (!startPosition || !endPosition) return;

        const range = item.document.createRange();
        range.setStart(startPosition.node, startPosition.offset);
        range.setEnd(endPosition.node, endPosition.offset);
        const cfi = item.cfiFromRange(range);

        clearTtsHighlight();
        rendition.annotations?.highlight(
          cfi,
          {},
          undefined,
          "tts-highlight",
          { fill: "#d9a441", "fill-opacity": "0.28" },
        );
        ttsHighlightRef.current = cfi;
        void rendition.display(cfi).catch(() => undefined);
      } catch {
        // TTS audio is more important than a highlight failure.
      }
    },
    [clearTtsHighlight],
  );

  useEffect(() => {
    return () => clearTtsHighlight();
  }, [clearTtsHighlight]);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => { if (preference.matches) stopPageMotion(); };
    preference.addEventListener("change", onChange);
    return () => preference.removeEventListener("change", onChange);
  }, [stopPageMotion]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.currentTarget !== window && onQuickOpenShortcut(event)) return;
      const target = event.target as HTMLElement | null;

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setSelection(null);
        setTocOpen(false);
        setSettingsOpen(false);
        setTtsOpen(false);
        setToolsTab("search");
        setToolsOpen(true);
        return;
      }

      if (event.key === "Escape") {
        if (selection) setSelection(null);
        else if (toolsOpen) setToolsOpen(false);
        else if (ttsOpen) setTtsOpen(false);
        else if (tocOpen) setTocOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
        return;
      }
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (event.key === " " && target?.closest?.("button, a")) return;
      if (!ready || tocOpen || settingsOpen || ttsOpen || toolsOpen || moreOpen) return;

      if (settings.readingMode === "scroll") {
        const scroller = viewerRef.current?.querySelector<HTMLElement>(".epub-container") ?? viewerRef.current;
        if (!scroller) return;
        const isDown = ["ArrowDown", "PageDown", " "].includes(event.key);
        const isUp = ["ArrowUp", "PageUp"].includes(event.key);
        if (!isDown && !isUp) return;
        event.preventDefault();
        const pageStep = event.key === "PageDown" || event.key === " " || (!IS_ANDROID && event.key === "PageUp");
        const amount = pageStep ? scroller.clientHeight * 0.85 : 90;
        scroller.scrollTop += isDown ? amount : -amount;
        return;
      }

      if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        void turnPage("prev", event.repeat);
      }
      if (event.key === "ArrowRight" || event.key === "PageDown" || event.key === " ") {
        event.preventDefault();
        void turnPage("next", event.repeat);
      }
    },
    [onQuickOpenShortcut, ready, tocOpen, settingsOpen, ttsOpen, toolsOpen, moreOpen, selection, settings.readingMode, turnPage],
  );

  useEffect(() => {
    keyHandlerRef.current = handleKeyDown;
  }, [handleKeyDown]);

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  const displayChapter = useCallback(async (entry: TocEntry) => {
    const book = bookRef.current;
    let cfi = entry.cfi;
    const fragment = entry.href.split("#")[1];
    if (!cfi && fragment && book) {
      try {
        const section = book.spine.get(entry.href);
        if (section) {
          await section.load(book.load.bind(book));
          const element = section.document?.getElementById(decodeURIComponent(fragment));
          if (element) cfi = section.cfiFromElement(element);
        }
      } catch {
        // The reader can still let epub.js navigate to the original link.
      }
    }
    if (bookRef.current !== book) return;
    if (cfi) return jumpToCfi(cfi);
    collapseChrome();
    await renditionRef.current?.display(entry.href).catch(() => undefined);
  }, [collapseChrome, jumpToCfi]);

  const jumpTo = (entry: TocEntry) => {
    setTocOpen(false);
    void displayChapter(entry);
  };

  const goToAdjacentChapter = useCallback(async (direction: -1 | 1) => {
    const rendition = renditionRef.current;
    if (!rendition) return;
    const href = currentHrefRef.current || rendition.currentLocation?.()?.start?.href || "";
    const base = href.split("#")[0];
    const chapters = flatTocRef.current;
    let index = chapters.findIndex((entry) => entry.href === href);
    if (index < 0) index = chapters.findIndex((entry) => entry.href.split("#")[0] === base);
    setSelection(null);
    if (index >= 0 && chapters[index + direction]) {
      await displayChapter(chapters[index + direction]);
      return;
    }
    // EPUBs without a usable TOC can still advance by a spine item.
    const items = bookRef.current?.spine?.spineItems ?? [];
    const spineIndex = items.findIndex((item: any) => (item.href ?? "").split("#")[0] === base);
    if (spineIndex < 0) return;
    for (let next = spineIndex + direction; next >= 0 && next < items.length; next += direction) {
      if (!items[next].linear) continue;
      try {
        collapseChrome();
        await rendition.display(items[next].href);
        return;
      } catch {
        // Try the adjacent readable section.
      }
    }
  }, [collapseChrome, displayChapter]);

  const goToNextChapter = useCallback(() => goToAdjacentChapter(1), [goToAdjacentChapter]);
  const goToPrevChapter = useCallback(() => goToAdjacentChapter(-1), [goToAdjacentChapter]);

  useEffect(() => {
    goToNextChapterRef.current = goToNextChapter;
    goToPrevChapterRef.current = goToPrevChapter;
  }, [goToNextChapter, goToPrevChapter]);

  const seek = (value: number) => {
    interruptPageTurns();
    const book = bookRef.current;
    const rendition = renditionRef.current;
    if (!book || !rendition) return;
    try {
      if (locationsReadyRef.current && book.locations.length() > 0) {
        const cfi = book.locations.cfiFromPercentage(value / 1000);
        if (cfi) {
          void jumpToCfi(cfi);
          return;
        }
      }

      // Before epub.js finishes generating locations, fall back to the
      // chapter list so the slider still works immediately.
      const chapters = flatTocRef.current;
      if (chapters.length === 0) return;
      const index = Math.min(
        chapters.length - 1,
        Math.max(0, Math.round((value / 1000) * (chapters.length - 1))),
      );
      const entry = chapters[index];
      if (entry) void displayChapter(entry);
    } catch {
      // Ignore a slider move before the book is ready.
    }
  };

  const openTools = (tab: ToolsTab) => {
    setTocOpen(false);
    setSettingsOpen(false);
    setTtsOpen(false);
    setToolsTab(tab);
    setToolsOpen(true);
  };

  const toggleToc = () => {
    setSettingsOpen(false);
    setToolsOpen(false);
    setTtsOpen(false);
    setTocOpen((open) => !open);
  };

  const toggleSettings = () => {
    setTocOpen(false);
    setToolsOpen(false);
    setTtsOpen(false);
    setSettingsOpen((open) => !open);
  };

  const openTts = () => {
    setTocOpen(false);
    setToolsOpen(false);
    setSettingsOpen(false);
    setTtsOpen(true);
  };

  const closeMore = () => {
    moreRef.current?.querySelector("button")?.focus();
    setMoreOpen(false);
  };

  const getSearchIndex = async (): Promise<SearchIndexSection[]> => {
    if (searchIndexRef.current) return searchIndexRef.current;
    const book = bookRef.current;
    if (!book) return [];
    const items = book.spine?.spineItems ?? [];
    const currentHref = (renditionRef.current?.currentLocation?.()?.start?.href ?? "").split("#")[0];
    const sections: SearchIndexSection[] = [];
    setSearchTotal(items.length);
    setSearchDone(0);

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      try {
        await item.load(book.load.bind(book));
        const text = collectSectionText(item.document);
        if (text.trim().length > 0) {
          sections.push({
            index,
            href: item.href,
            chapter: findLabel(tocRef.current, item.href) || "正文",
            text,
          });
        }
        if (item.href.split("#")[0] !== currentHref && typeof item.unload === "function") {
          item.unload();
        }
      } catch {
        // A single broken section should not stop the whole search.
      }
      setSearchDone(index + 1);
      if (index % 8 === 0) {
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }
    }

    searchIndexRef.current = sections;
    return sections;
  };

  const runSearch = async () => {
    const term = searchQuery.trim();
    if (term.length < 2 || !bookRef.current) return;
    const runId = ++searchRunRef.current;
    setSearching(true);
    setSearchHasRun(false);
    setSearchResults([]);
    setSearchTotalHits(0);

    try {
      const sections = await getSearchIndex();
      if (runId !== searchRunRef.current) return;
      const needle = term.toLowerCase();
      const results: SearchResult[] = [];
      let total = 0;

      for (const section of sections) {
        const haystack = section.text.toLowerCase();
        let from = 0;
        let occurrence = 0;
        while (from < haystack.length) {
          const position = haystack.indexOf(needle, from);
          if (position < 0) break;
          total += 1;
          if (results.length < 100) {
            const start = Math.max(0, position - 34);
            const end = Math.min(section.text.length, position + term.length + 54);
            results.push({
              id: `${section.index}-${occurrence}`,
              sectionIndex: section.index,
              href: section.href,
              chapter: section.chapter,
              snippet: section.text.slice(start, end).replace(/\s+/g, " ").trim(),
              occurrence,
              query: term,
            });
          }
          occurrence += 1;
          from = position + Math.max(1, needle.length);
          if (total >= 2000) break;
        }
        if (total >= 2000) break;
      }

      if (runId !== searchRunRef.current) return;
      setSearchResults(results);
      setSearchTotalHits(total);
      setSearchHasRun(true);
    } catch {
      if (runId === searchRunRef.current) {
        setSearchHasRun(true);
        setSearchTotalHits(0);
      }
    } finally {
      if (runId === searchRunRef.current) setSearching(false);
    }
  };

  const jumpToSearchResult = async (result: SearchResult) => {
    const book = bookRef.current;
    const rendition = renditionRef.current;
    if (!book || !rendition) return;
    try {
      const item = book.spine?.spineItems?.[result.sectionIndex];
      if (item) {
        await item.load(book.load.bind(book));
        const { text, nodes } = collectTextNodes(item.document);
        const position = findNthMatch(text, result.query, result.occurrence);
        if (position >= 0) {
          const start = locateOffset(nodes, position);
          const end = locateOffset(nodes, position + result.query.length);
          if (start && end) {
            const range = item.document.createRange();
            range.setStart(start.node, start.offset);
            range.setEnd(end.node, end.offset);
            const cfi = item.cfiFromRange(range);
            await jumpToCfi(cfi);
            setToolsOpen(false);
            return;
          }
        }
      }
      await rendition.display(result.href);
      setToolsOpen(false);
    } catch {
      await rendition.display(result.href).catch(() => undefined);
      setToolsOpen(false);
    }
  };

  const addBookmark = () => {
    const location = renditionRef.current?.currentLocation?.();
    const cfi = (isScrollMode ? currentScrollCfi() : currentCfiRef.current) || location?.start?.cfi;
    if (!cfi) return;
    if (!bookmarks.some((bookmark) => bookmark.cfi === cfi)) {
      const next = [
        ...bookmarks,
        {
          id: newBookmarkId(),
          cfi,
          percent: percentRef.current,
          chapter: currentLabelRef.current,
          createdAt: Date.now(),
          txtLayout: meta.format === "txt" ? TXT_LAYOUT : undefined,
        },
      ];
      setBookmarks(next);
      saveBookmarks(meta.id, next);
    }
    setAnchorWarning("");
    setToolsTab("bookmarks");
  };

  const jumpToBookmark = async (bookmark: Bookmark) => {
    if (!renditionRef.current) return;
    if (meta.format === "txt" && bookmark.txtLayout !== TXT_LAYOUT) {
      setAnchorWarning("此旧书签的位置无法确认，书签已保留。");
      return;
    }
    setAnchorWarning("");
    setToolsOpen(false);
    await jumpToCfi(bookmark.cfi);
  };

  const deleteBookmark = (id: string) => {
    const next = bookmarks.filter((bookmark) => bookmark.id !== id);
    setBookmarks(next);
    saveBookmarks(meta.id, next);
  };

  const clearIframeSelection = () => {
    const rendition = renditionRef.current;
    const contents = rendition?.getContents?.() ?? [];
    for (const content of Array.isArray(contents) ? contents : [contents]) {
      try {
        content?.document?.getSelection?.()?.removeAllRanges();
      } catch {
        // Ignore selections from detached sections.
      }
    }
  };

  const addHighlight = (color: HighlightColor, note: string) => {
    if (!selection) return;
    const now = Date.now();
    const existing = highlights.find((item) => item.cfi === selection.cfi);
    const next = existing
      ? highlights.map((item) =>
          item.id === existing.id
            ? {
                ...item,
                color,
                note: note || item.note,
                text: selection.text,
                chapter: selection.chapter,
                updatedAt: now,
                txtLayout: meta.format === "txt" ? TXT_LAYOUT : undefined,
              }
            : item,
        )
      : [
          ...highlights,
          {
            id: newHighlightId(),
            cfi: selection.cfi,
            text: selection.text,
            chapter: selection.chapter,
            percent: selection.percent,
            color,
            note,
            createdAt: now,
            updatedAt: now,
            txtLayout: meta.format === "txt" ? TXT_LAYOUT : undefined,
          },
        ];
    highlightsRef.current = next;
    setHighlights(next);
    saveHighlights(meta.id, next);
    setSelection(null);
    clearIframeSelection();
    window.setTimeout(() => applyHighlightsRef.current?.(), 30);
    setToolsTab("highlights");
    if (note) setToolsOpen(true);
  };

  const deleteHighlight = (id: string) => {
    const target = highlights.find((item) => item.id === id);
    if (!target) return;
    const next = highlights.filter((item) => item.id !== id);
    highlightsRef.current = next;
    setHighlights(next);
    saveHighlights(meta.id, next);
    try {
      renditionRef.current?.annotations?.remove(target.cfi, "highlight");
    } catch {
      // The section may already be closed.
    }
  };

  const saveHighlightNote = (id: string, note: string) => {
    const next = highlights.map((item) =>
      item.id === id ? { ...item, note: note.trim(), updatedAt: Date.now() } : item,
    );
    highlightsRef.current = next;
    setHighlights(next);
    saveHighlights(meta.id, next);
  };

  const jumpToHighlight = async (highlight: Highlight) => {
    const rendition = renditionRef.current;
    if (!rendition) return;
    if (meta.format === "txt" && highlight.txtLayout !== TXT_LAYOUT) {
      setAnchorWarning("此旧划线的位置无法确认，划线和笔记已保留。");
      return;
    }
    setAnchorWarning("");
    setToolsOpen(false);
    setSelection(null);
    await jumpToCfi(highlight.cfi);
  };

  const importCustomFont = async (file: File) => {
    const name = file.name.toLowerCase();
    if (!/\.(ttf|otf|woff2?|ttc)$/.test(name)) {
      throw new Error("请选择 TTF、OTF、WOFF 或 WOFF2 字体文件");
    }
    if (file.size > 30 * 1024 * 1024) {
      throw new Error("字体文件不能超过 30MB");
    }
    const data = await file.arrayBuffer();
    const id = `font-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const displayName = file.name.replace(/\.[^.]+$/, "");
    await putFont({ id, name: displayName, data, createdAt: Date.now() });
    const previous = settings.customFontId;
    onSettingsChange({ customFontId: id, customFontName: displayName });
    if (previous && previous !== id) {
      void deleteFont(previous).catch(() => undefined);
    }
  };

  const removeCustomFont = () => {
    const id = settings.customFontId;
    onSettingsChange({ customFontId: undefined, customFontName: undefined });
    if (id) void deleteFont(id).catch(() => undefined);
  };

  const importBackground = async (file: File) => {
    if (!/^image\/(jpeg|png|webp|gif)$/i.test(file.type)) {
      throw new Error("请选择 JPG、PNG、WebP 或 GIF 图片");
    }
    if (file.size > 20 * 1024 * 1024) {
      throw new Error("背景图片不能超过 20MB");
    }
    const data = await file.arrayBuffer();
    const id = `bg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const name = file.name.replace(/\.[^.]+$/, "");
    await putBackground({
      id,
      name,
      data,
      type: file.type,
      createdAt: Date.now(),
    });
    const previous = settings.backgroundImageId;
    onSettingsChange({
      backgroundImageId: id,
      backgroundImageName: name,
      theme: "custom",
    });
    if (previous && previous !== id) {
      void deleteBackground(previous).catch(() => undefined);
    }
  };

  const removeBackground = () => {
    const id = settings.backgroundImageId;
    onSettingsChange({ backgroundImageId: undefined, backgroundImageName: undefined });
    if (id) void deleteBackground(id).catch(() => undefined);
  };

  const chapterLooksNumbered =
    /^第\s*[0-9一二三四五六七八九十百千零两]+\s*[章节回卷]/.test(currentLabel.trim());
  const hudChapter = chapterNumber
    ? chapterLooksNumbered
      ? currentLabel
      : currentLabel && currentLabel !== "正文"
        ? `第${chapterNumber}章 ${currentLabel}`
        : `第${chapterNumber}章`
    : currentLabel || "正文";
  const hudPage =
    locationsTotal > 0
      ? `${Math.min(
          locationsTotal,
          Math.max(1, Math.round(percent * (locationsTotal - 1)) + 1),
        )}/${locationsTotal}`
      : "";
  const timeLabel = clock.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const batteryWidth = battery
    ? `${Math.round(Math.max(0, Math.min(1, battery.level)) * 100)}%`
    : "0%";

  return (
    <section
      className={`reader reader--${settings.readingMode} ${IS_ANDROID ? "reader--mobile" : ""} ${backgroundUrl ? "reader--custom-bg" : ""} ${chromeHidden ? "reader--chrome-hidden" : ""} ${tocOpen || settingsOpen || toolsOpen || ttsOpen ? "reader--panel-open" : ""}`}
      style={backgroundUrl ? { backgroundImage: `url("${backgroundUrl}")` } : undefined}
      onClick={(event) => {
        if (!IS_ANDROID) return;
        const target = event.target as HTMLElement;
        if (
          target.closest(
            "button, input, textarea, a, .drawer, .drawer-backdrop, .selection-toolbar, .reader__loading, .reader__error",
          )
        ) {
          return;
        }
        if (!chromeHidden) {
          setChromeHidden(true);
          setShowTapHint(false);
          return;
        }
        if (settings.readingMode !== "scroll") {
          const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
          const x = event.clientX - rect.left;
          if (x < rect.width * 0.3) {
            turnPageRef.current("prev");
            return;
          }
          if (x > rect.width * 0.7) {
            turnPageRef.current("next");
            return;
          }
        }
        setChromeHidden((visible) => !visible);
        setShowTapHint(false);
      }}
    >
      <header className="reader__topbar">
        <ReaderNavigation
          onBack={returnToShelf}
          tocOpen={tocOpen}
          onToc={toggleToc}
          searchOpen={toolsOpen && toolsTab === "search"}
          onSearch={() => {
            if (toolsOpen && toolsTab === "search") setToolsOpen(false);
            else openTools("search");
          }}
          desktopTools
        />
        <div className="reader__identity">
          <span className="reader__title" title={meta.title}>{meta.title}</span>
          <span className="reader__author">{meta.author}</span>
        </div>
        <div className="reader__chapter-label">
          <span title={currentLabel}>{currentLabel}</span>
        </div>
        <div className="reader__tools desktop-only">
          <ReaderAction
            icon="pen"
            label="划线与笔记"
            text="笔记"
            expanded={toolsOpen && toolsTab !== "search"}
            onClick={() => {
              if (toolsOpen && toolsTab !== "search") setToolsOpen(false);
              else openTools("highlights");
            }}
          />
          <ReaderAction icon="settings" label="阅读设置" text="设置" expanded={settingsOpen} onClick={toggleSettings} />
          <div
            className="reader-more"
            ref={moreRef}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setMoreOpen(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && moreOpen) {
                event.preventDefault();
                event.stopPropagation();
                closeMore();
              }
            }}
          >
            <ReaderAction icon="more" label="更多阅读操作" text="更多" expanded={moreOpen} onClick={() => setMoreOpen((open) => !open)} />
            {moreOpen ? (
              <div className="reader-more__actions">
                <button type="button" onClick={() => { closeMore(); if (ttsOpen) setTtsOpen(false); else openTts(); }} disabled={!ready}>
                  <Icon name="headphones" size={16} />{ttsOpen ? "收起听书" : "听书"}
                </button>
                <button type="button" onClick={() => { closeMore(); onToggleTheme(); }}>
                  <Icon name={themeIcon} size={16} />切换主题
                  <small>{themeLabel}</small>
                </button>
                <button type="button" onClick={() => { closeMore(); onOpenMusic(); }}>
                  <Icon name="music" size={16} />音乐
                </button>
                <button type="button" onClick={() => { closeMore(); onChangeCover(); }}>
                  <Icon name="image" size={16} />更换封面
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      {IS_ANDROID &&
      chromeHidden &&
      !tocOpen &&
      !settingsOpen &&
      !toolsOpen &&
      !ttsOpen &&
      !selection &&
      ready ? (
        <div className="reader-hud" aria-hidden="true">
          <div className="reader-hud__top">{hudChapter}</div>
          <div className="reader-hud__bottom">
            <span className="reader-hud__page">{hudPage}</span>
            <span className="reader-hud__status">
              <span>{timeLabel}</span>
              {battery ? (
                <span
                  className={`reader-hud__battery${battery.charging ? " is-charging" : ""}`}
                >
                  <span style={{ width: batteryWidth }} />
                </span>
              ) : null}
            </span>
          </div>
        </div>
      ) : null}

      <div className="reader__stage">
        <div ref={viewerRef} className="reader__viewport" />

        {!ready && !error ? (
          <div className="reader__loading">
            <span className="spinner" />
            <p>正在展开书页…</p>
          </div>
        ) : null}

        {error ? (
          <div className="reader__error">
            <Icon name="book" size={34} />
            <h3>书页没有展开</h3>
            <p>{error}</p>
            <button className="button button--primary" onClick={returnToShelf}>
              回到书架
            </button>
          </div>
        ) : null}

        {tocPanel.mounted ? (
          <div className="reader-panel-motion" data-closing={tocPanel.closing} inert={tocPanel.closing}>
            <div className="drawer-backdrop" onClick={() => setTocOpen(false)} />
            <TocPanel
              toc={toc}
              currentHref={currentHref}
              onSelect={jumpTo}
              onClose={() => setTocOpen(false)}
            />
          </div>
        ) : null}

        {settingsPanel.mounted ? (
          <div className="reader-panel-motion" data-closing={settingsPanel.closing} inert={settingsPanel.closing}>
            {IS_ANDROID ? <div className="drawer-backdrop" onClick={() => setSettingsOpen(false)} /> : null}
            <SettingsPanel
              settings={settings}
              onChange={onSettingsChange}
              onImportFont={importCustomFont}
              onRemoveFont={removeCustomFont}
              onImportBackground={importBackground}
              onRemoveBackground={removeBackground}
              onClose={() => setSettingsOpen(false)}
            />
          </div>
        ) : null}

        {toolsPanel.mounted ? (
          <div className="reader-panel-motion" data-closing={toolsPanel.closing} inert={toolsPanel.closing}>
            <div className="drawer-backdrop" onClick={() => setToolsOpen(false)} />
            <ReaderToolsPanel
              open
              tab={toolsTab}
              onTabChange={setToolsTab}
              query={searchQuery}
              onQueryChange={setSearchQuery}
              onSearch={() => void runSearch()}
              searching={searching}
              searchDone={searchDone}
              searchTotal={searchTotal}
              searchResults={searchResults}
              searchHasRun={searchHasRun}
              searchTotalHits={searchTotalHits}
              currentChapter={currentLabel}
              bookmarks={bookmarks}
              highlights={highlights}
              anchorWarning={anchorWarning}
              onJumpSearch={(result) => void jumpToSearchResult(result)}
              onAddBookmark={addBookmark}
              onJumpBookmark={(bookmark) => void jumpToBookmark(bookmark)}
              onDeleteBookmark={deleteBookmark}
              onJumpHighlight={(highlight) => void jumpToHighlight(highlight)}
              onDeleteHighlight={deleteHighlight}
              onSaveHighlightNote={saveHighlightNote}
              onClose={() => setToolsOpen(false)}
            />
          </div>
        ) : null}
      </div>

      {selection ? (
        <SelectionToolbar
          left={selection.left}
          top={selection.top}
          onHighlight={addHighlight}
          onClose={() => setSelection(null)}
        />
      ) : null}

      {IS_ANDROID && showTapHint ? (
        <div className="reader__tap-hint">轻点正文显示菜单</div>
      ) : null}

      <footer className="reader__footer">
        {isScrollMode ? (
          <span className="reader__scroll-hint">
            <Icon name="chevron-down" size={15} />
            一镜到底
          </span>
        ) : (
          <button className="page-button" onClick={() => void turnPage("prev")} aria-label="上一页">
            <Icon name="left" size={18} />
            <span>上一页</span>
          </button>
        )}

        <div className="reader__progress">
          <span className="reader__percent">{percentLabel(percent)}</span>
          <input
            className="progress-range"
            type="range"
            min={0}
            max={1000}
            value={Math.round(percent * 1000)}
            onChange={(event) => seek(Number(event.target.value))}
            disabled={!locationsReady && toc.length === 0}
            aria-label="阅读进度"
          />
          <span className="reader__chapter-small">{currentLabel}</span>
        </div>

        <div className="reader__footer-actions">
          {isScrollMode ? (
            <span className="reader__scroll-hint reader__scroll-hint--right">
              滚轮 / 触控板
            </span>
          ) : null}
          <button
            className="page-button page-button--chapter"
            onClick={() => { interruptPageTurns(); void goToPrevChapter(); }}
            aria-label="上一章"
            title="上一章"
            disabled={!hasPrevChapter}
          >
            <Icon name="skip-back" size={16} />
            <span>上一章</span>
          </button>
          <button
            className="page-button page-button--chapter"
            onClick={() => { interruptPageTurns(); void goToNextChapter(); }}
            aria-label="下一章"
            title="下一章"
            disabled={!hasNextChapter}
          >
            <span>下一章</span>
            <Icon name="skip-forward" size={16} />
          </button>
          {isScrollMode ? null : (
            <button className="page-button" onClick={() => void turnPage("next")} aria-label="下一页">
              <span>下一页</span>
              <Icon name="right" size={18} />
            </button>
          )}
        </div>

        {IS_ANDROID ? (
          <div className="reader__mobile-actions">
            <button type="button" onClick={() => openTools("search")}>
              <Icon name="search" size={20} />
              <span>搜索</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSettingsOpen(false);
                setToolsOpen(false);
                setTtsOpen(false);
                setTocOpen(true);
              }}
            >
              <Icon name="list" size={20} />
              <span>目录</span>
            </button>
            <button type="button" onClick={() => openTools("highlights")}>
              <Icon name="pen" size={20} />
              <span>笔记</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTocOpen(false);
                setToolsOpen(false);
                setTtsOpen(false);
                setSettingsOpen(true);
              }}
            >
              <Icon name="settings" size={20} />
              <span>设置</span>
            </button>
          </div>
        ) : null}
      </footer>

      <TtsPlayer
        open={ttsOpen}
        onOpen={openTts}
        onClose={() => setTtsOpen(false)}
        chapterLabel={currentLabel}
        loadCurrentChapter={loadCurrentChapterText}
        loadNextChapter={loadNextChapterText}
        onSentence={(chapter, start, length) =>
          void highlightTtsSentence(chapter, start, length)
        }
        onStop={clearTtsHighlight}
      />
    </section>
  );
}

function collectSectionText(document?: Document): string {
  return collectTextNodes(document).text;
}

interface TextNodePosition {
  node: Text;
  start: number;
  end: number;
}

function collectTextNodes(document?: Document): { text: string; nodes: TextNodePosition[] } {
  if (!document?.body) return { text: "", nodes: [] };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (parent && ["SCRIPT", "STYLE", "NOSCRIPT"].includes(parent.tagName)) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: TextNodePosition[] = [];
  let text = "";
  let current = walker.nextNode();
  while (current) {
    const value = current.textContent ?? "";
    if (value) {
      nodes.push({
        node: current as Text,
        start: text.length,
        end: text.length + value.length,
      });
      text += value;
    }
    current = walker.nextNode();
  }
  return { text, nodes };
}

function findNthMatch(text: string, query: string, occurrence: number): number {
  const haystack = text.toLowerCase();
  const needle = query.toLowerCase();
  if (!needle) return -1;
  let from = 0;
  let count = 0;
  while (from < haystack.length) {
    const position = haystack.indexOf(needle, from);
    if (position < 0) return -1;
    if (count === occurrence) return position;
    count += 1;
    from = position + Math.max(1, needle.length);
  }
  return -1;
}

function locateOffset(
  nodes: TextNodePosition[],
  offset: number,
): { node: Text; offset: number } | null {
  for (const entry of nodes) {
    if (offset >= entry.start && offset <= entry.end) {
      return { node: entry.node, offset: Math.min(entry.end - entry.start, offset - entry.start) };
    }
  }
  return null;
}

function getVisibleTextPosition(
  document: Document | undefined,
  nodes: TextNodePosition[],
  topInset = 0,
): { node: Text; offset: number; textOffset: number } | null {
  const view = document?.defaultView;
  if (!document || !view) return null;
  const frame = view.frameElement as HTMLIFrameElement | null;
  const frameRect = frame?.getBoundingClientRect();
  const viewport = frame?.closest(".epub-container, .reader__viewport")?.getBoundingClientRect();
  const left = frameRect
    ? Math.max(0, (viewport?.left ?? frameRect.left) - frameRect.left)
    : 0;
  const right = frameRect
    ? Math.min(frameRect.width, (viewport?.right ?? frameRect.right) - frameRect.left)
    : view.innerWidth;
  const top = frameRect
    ? Math.max(0, (viewport?.top ?? frameRect.top) + topInset - frameRect.top)
    : 0;
  const bottom = frameRect
    ? Math.min(frameRect.height, (viewport?.bottom ?? frameRect.bottom) - frameRect.top)
    : view.innerHeight;
  if (right <= left || bottom <= top) return null;

  const visible: { entry: TextNodePosition; rect: DOMRect }[] = [];
  for (const entry of nodes) {
    try {
      const range = document.createRange();
      range.selectNodeContents(entry.node);
      for (const rect of Array.from(range.getClientRects())) {
        if (
          rect.width > 1 &&
          rect.height > 1 &&
          rect.bottom > top &&
          rect.top < bottom &&
          rect.right > left &&
          rect.left < right
        ) {
          visible.push({ entry, rect });
        }
      }
    } catch {
      // Ignore detached or non-renderable nodes.
    }
  }
  visible.sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);

  for (const item of visible) {
    const x = Math.max(left, Math.min(right - 1, item.rect.left + 2));
    const y = Math.max(top, Math.min(bottom - 1, item.rect.top + item.rect.height / 2));
    const caret = document.caretRangeFromPoint(x, y);
    if (caret?.startContainer.nodeType === Node.TEXT_NODE) {
      const entry = nodes.find((node) => node.node === caret.startContainer);
      if (entry) return {
        node: entry.node,
        offset: caret.startOffset,
        textOffset: entry.start + caret.startOffset,
      };
    }
  }
  return null;
}

async function buildSpineToc(book: any, signal: AbortSignal): Promise<TocEntry[]> {
  const items = book?.spine?.spineItems ?? [];
  const entries: TocEntry[] = [];
  const limit = Math.min(items.length, 300);
  for (let index = 0; index < limit; index += 1) {
    if (signal.aborted) break;
    const item = items[index];
    if (item.linear === false) continue;
    try {
      if (!item.document) await item.load(book.load.bind(book));
      const document = item.document as Document | undefined;
      if (!document) continue;
      const headings = [...document.querySelectorAll("h1, h2, h3")]
        .map((heading) => ({
          element: heading as HTMLElement,
          label: (heading.textContent ?? "").replace(/\s+/g, " ").trim(),
        }))
        .filter(({ label }) => label.length > 0 && label.length <= 80 && !/^(目录|contents)$/i.test(label));
      const href = String(item.href ?? "").split("#")[0];
      if (!href) continue;
      if (headings.length) {
        for (const [headingIndex, heading] of headings.entries()) {
          entries.push({
            href: `${href}#${heading.element.id || `moyue-heading-${index}-${headingIndex}`}`,
            label: heading.label,
            cfi: item.cfiFromElement(heading.element),
          });
        }
      } else {
        const text = (document.body?.textContent ?? "").replace(/\s+/g, " ").trim();
        if (text.length > 0) entries.push({ href, label: `第 ${entries.length + 1} 节` });
      }
    } catch {
      // A damaged section should not stop the rest of the TOC.
    }
  }
  return entries;
}

function mapToc(items: RawNavItem[]): TocEntry[] {  return items
    .filter((item) => Boolean(item.href))
    .map((item) => ({
      href: item.href ?? "",
      label: cleanLabel(item.label ?? ""),
      children: item.subitems?.length ? mapToc(item.subitems) : undefined,
    }));
}

function flattenToc(items: TocEntry[]): TocEntry[] {
  const flat: TocEntry[] = [];
  const walk = (entries: TocEntry[]) => {
    for (const entry of entries) {
      flat.push(entry);
      if (entry.children?.length) walk(entry.children);
    }
  };
  walk(items);
  return flat;
}

function cleanLabel(label: string): string {
  if (!label) return "";
  try {
    const doc = new DOMParser().parseFromString(label, "text/html");
    return (doc.body.textContent ?? label).replace(/\s+/g, " ").trim();
  } catch {
    return label.replace(/<[^>]*>/g, "").trim();
  }
}

function findLabel(items: TocEntry[], href: string): string | undefined {
  const base = href.split("#")[0];
  const entries = flattenToc(items);
  return (entries.find((item) => item.href === href) ??
    entries.find((item) => item.href.split("#")[0] === base))?.label;
}

function cfiIsWithin(cfi: string, start: string, end?: string): boolean {
  try {
    const comparison = new EpubCFI();
    return comparison.compare(cfi, start) >= 0 && comparison.compare(cfi, end ?? start) <= 0;
  } catch {
    return false;
  }
}

function currentTocIndex(entries: TocEntry[], href: string, cfi: string, section: any, rendition: any): number {
  const base = href.split("#")[0];
  const contents = rendition.getContents?.() ?? [];
  const visible = (Array.isArray(contents) ? contents : [contents])
    .find((content) => content?.sectionIndex === section?.index);
  const comparison = new EpubCFI();
  let fallback = -1;
  let best = -1;
  let bestCfi: string | undefined;
  entries.forEach((entry, index) => {
    const [path, fragment] = entry.href.split("#");
    if (path !== base) return;
    if (fallback < 0) fallback = index;
    try {
      const element = fragment
        ? visible?.document?.getElementById(decodeURIComponent(fragment))
        : visible?.document?.body;
      const target = entry.cfi ?? (element && section?.cfiFromElement(element));
      if (target && comparison.compare(target, cfi) <= 0 &&
        (!bestCfi || comparison.compare(target, bestCfi) >= 0)) {
        best = index;
        bestCfi = target;
      }
    } catch {
      // An unreadable fragment should not hide the rest of the section.
    }
  });
  return best >= 0 ? best : fallback;
}

function applyReaderTheme(
  rendition: any,
  settings: ReaderSettings,
  customFontUrl?: string | null,
): void {
  if (!rendition?.themes) return;
  const palette = readerPalette(settings);
  const bodyBackground = settings.backgroundImageId
    ? hexToRgba(palette.background, Math.max(0.2, 1 - settings.backgroundDim))
    : palette.background;
  const baseFamily =
    settings.fontFamily === "sans"
      ? '"Noto Sans CJK SC", "Microsoft YaHei", "PingFang SC", sans-serif'
      : '"Noto Serif CJK SC", "Songti SC", "Source Han Serif SC", SimSun, Georgia, serif';
  const family = customFontUrl
    ? `"MoyueCustom", ${baseFamily}`
    : baseFamily;

  // Many Chinese system fonts only ship regular and bold faces. Intermediate
  // weights would otherwise look identical, so use a light text color for
  // "细" and a tiny text stroke to make "中等" visibly different.
  const thinText =
    settings.fontWeight === 300
      ? `color-mix(in srgb, ${palette.text} 82%, ${palette.background})`
      : palette.text;
  const weightStroke = settings.fontWeight === 500 ? "0.35px" : "0px";

  const rules = {
    "html": {
      "background-color": settings.backgroundImageId
        ? "transparent !important"
        : `${palette.background} !important`,
      "color": `${palette.text} !important`,
    },
    body: {
      "background-color": `${bodyBackground} !important`,
      "color": `${palette.text} !important`,
      "font-family": `${family} !important`,
      "font-weight": `${settings.fontWeight} !important`,
      "line-height": `${settings.lineHeight} !important`,
      "padding": `0 ${settings.margin}px !important`,
      "writing-mode": settings.vertical ? "vertical-rl !important" : "horizontal-tb !important",
      "text-orientation": settings.vertical ? "upright !important" : "mixed !important",
    },
    p: {
      "line-height": `${settings.lineHeight} !important`,
      "margin-bottom": `${settings.paragraphSpacing}em !important`,
    },
    "p, li, blockquote, td": {
      "font-weight": `${settings.fontWeight} !important`,
      "color": `${thinText} !important`,
      "-webkit-text-stroke": `${weightStroke} currentColor !important`,
    },
    "a, a:visited": {
      "color": `${palette.accent} !important`,
    },
    "::selection": {
      "background": palette.selection,
    },
    "img, svg": {
      "max-width": "100% !important",
      "height": "auto !important",
    },
    "h1, h2, h3, h4": {
      "color": `${palette.text} !important`,
      "line-height": "1.4 !important",
    },
    "blockquote": {
      "color": `${palette.muted} !important`,
      "border-left-color": `${palette.accent} !important`,
    },
  };

  try {
    rendition.themes.register("moyue", rules);
    rendition.themes.select("moyue");
    rendition.themes.fontSize(`${settings.fontSize}px`);
  } catch {
    // The iframe may have been torn down between settings updates.
  }
}
function injectCustomFont(document: Document | undefined, url: string | null): void {
  if (!document || !url) return;
  try {
    let style = document.getElementById("moyue-custom-font") as HTMLStyleElement | null;
    if (!style) {
      style = document.createElement("style");
      style.id = "moyue-custom-font";
      document.head.appendChild(style);
    }
    style.textContent = `@font-face { font-family: "MoyueCustom"; src: url("${url}"); font-display: swap; }`;
  } catch {
    // Ignore iframes that are no longer accessible.
  }
}
