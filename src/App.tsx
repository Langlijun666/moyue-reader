import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BookMeta, BookRecord, ImportResult, Progress, ReaderSettings, StoreBookLink, VolumeIdentity } from "./types";
import { ensureDownloadActive } from "./lib/storeDownloads";
import { useEditionShelf } from "./lib/useLibrarySerials";
import { serialRevision } from "./lib/serialSources";
import { applySerialUpdate } from "./lib/serialImport";
import { bookLinks, linkStoreBook } from "./lib/storeCatalog";
import {
  deleteBook,
  getBackground,
  getBook,
  listBooks,
  listDeletedBooks,
  purgeExpiredTrash,
  putBook,
  putBooks,
  restoreBook,
  trashBook,
  updateBookMetadata,
} from "./lib/db";
import { inspectEpub, sha256Hex } from "./lib/epub";
import { findDerivedBook } from "./lib/derivedBook";
import { EPUB_SPLIT_BYTES, splitOversizedEpub } from "./lib/epubSplit";
import { inspectPdf } from "./lib/pdf";
import { mobiToEpubFile } from "./lib/mobi";
import { applyBackup, createBackupBase64, readBackupFile, RestoreRecoveryError } from "./lib/backup";
import { inspectTxt } from "./lib/txt";
import { imageFileToCover } from "./lib/cover";
import { formatFromFileName } from "./lib/format";
import { invoke } from "@tauri-apps/api/core";
import { onBackButtonPress } from "@tauri-apps/api/app";
import {
  BOOK_ACCEPT,
  BOOK_MAX_BYTES,
  fileMimeType,
  isBookFileName,
  UPDATE_CHECK_DELAY_MS,
  WATCH_INTERVAL_MS,
} from "./lib/constants";
import {
  loadCategoryData,
  newCategoryId,
  saveCategoryData,
  type Category,
  type CategoryData,
} from "./lib/categories";
import { loadPinnedBookIds, loadProgressMap, loadSettings, PINNED_BOOKS_KEY, saveProgress, saveSettings } from "./lib/storage";
import { AppRail } from "./components/AppRail";
import { LibraryManager } from "./components/LibraryManager";
import type { LibrarySort } from "./types";
import { Reader } from "./components/Reader";
import { PdfReader } from "./components/PdfReader";
import { OnlineLibrary } from "./components/OnlineLibrary";
import { IS_ONLINE_EDITION } from "./edition";
import { IS_ANDROID } from "./lib/platform";
import { FullShelf } from "./components/FullShelf";
import { isQuickOpenShortcut, QuickOpen } from "./components/QuickOpen";
import { VolumePicker } from "./components/VolumePicker";
import { MusicPlayer } from "./components/MusicPlayer";
import { CategoryManager } from "./components/CategoryManager";
import { AssignCategories } from "./components/AssignCategories";
import { AppSettingsPanel } from "./components/AppSettingsPanel";
import { StatsDialog } from "./components/StatsDialog";
import { UninstallDialog } from "./components/UninstallDialog";
import { SponsorDialog } from "./components/SponsorDialog";
import { Icon } from "./components/Icons";
import { appThemeStyle, isDarkTheme, THEME_PRESETS } from "./lib/themes";
import { UpdateNotice } from "./components/UpdateNotice";
import { useUpdater } from "./lib/useUpdater";
import { ChangelogDialog } from "./components/ChangelogDialog";

const AUTO_BACKUP_KEY = "moyue.backup.auto.v1";
const AUTO_BACKUP_INTERVAL = 24 * 60 * 60 * 1000;
const APP_VERSION = "0.33.3";

function compareBooks(a: BookMeta, b: BookMeta, sort: LibrarySort): number {
  if (sort === "author") return a.author.localeCompare(b.author, "zh-CN");
  if (sort === "series") return (a.series || "未分组").localeCompare(b.series || "未分组", "zh-CN");
  if (sort === "added") return b.addedAt - a.addedAt;
  return b.lastOpenedAt - a.lastOpenedAt;
}

export default function App() {
  const [library, setLibrary] = useState<BookMeta[]>([]);
  const [active, setActive] = useState<BookRecord | null>(null);
  const [settings, setSettings] = useState<ReaderSettings>(loadSettings);
  const [backgroundUrl, setBackgroundUrl] = useState<string | null>(null);
  const updater = useUpdater();
  const updateCheckedRef = useRef(false);
  const [progressMap, setProgressMap] = useState<Record<string, Progress>>(loadProgressMap);
  const [pinnedBookIds, setPinnedBookIds] = useState(loadPinnedBookIds);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [musicOpen, setMusicOpen] = useState(false);
  const [categoryData, setCategoryData] = useState<CategoryData>(loadCategoryData);
  const [viewMode, setViewMode] = useState<"all" | "categories">(() => {
    try {
      return localStorage.getItem("moyue.libraryView.v1") === "categories" ? "categories" : "all";
    } catch {
      return "all";
    }
  });
  const [selectedCategoryId, setSelectedCategoryId] = useState("all");
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [assignBook, setAssignBook] = useState<BookMeta | null>(null);
  const [appSettingsOpen, setAppSettingsOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [libraryManagerOpen, setLibraryManagerOpen] = useState(false);
  const [onlineLibraryOpen, setOnlineLibraryOpen] = useState(false);
  const [shelfStoreSearch, setShelfStoreSearch] = useState<{ title: string }>();
  const [storeDownloadsOpen, setStoreDownloadsOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [volumePicker, setVolumePicker] = useState<{ title: string; books: BookMeta[] } | null>(null);
  const [deletedBooks, setDeletedBooks] = useState<BookMeta[]>([]);
  const [sortBy, setSortBy] = useState<LibrarySort>(() => {
    try {
      const saved = localStorage.getItem("moyue.sort.v1");
      return saved === "author" || saved === "series" || saved === "added" ? saved : "recent";
    } catch {
      return "recent";
    }
  });
  const [watchedFolder, setWatchedFolder] = useState(() => {
    try {
      return localStorage.getItem("moyue.watchFolder.v1") ?? "";
    } catch {
      return "";
    }
  });
  const [watchStatus, setWatchStatus] = useState("");
  const [uninstallOpen, setUninstallOpen] = useState(false);
  const [sponsorOpen, setSponsorOpen] = useState(false);
  const quickOpenBlocked =
    (onlineLibraryOpen && !active) ||
    storeDownloadsOpen ||
    Boolean(volumePicker) ||
    libraryManagerOpen ||
    categoryManagerOpen ||
    Boolean(assignBook) ||
    appSettingsOpen ||
    statsOpen ||
    changelogOpen ||
    uninstallOpen ||
    sponsorOpen ||
    musicOpen;
  const hasOverlay = Boolean(active) || quickOpen || quickOpenBlocked;
  const backStateRef = useRef({
    active: false,
    quickOpen: false,
    onlineLibraryOpen: false,
    volumePicker: false,
    libraryManagerOpen: false,
    categoryManagerOpen: false,
    assignBook: false,
    appSettingsOpen: false,
    statsOpen: false,
    changelogOpen: false,
    uninstallOpen: false,
    sponsorOpen: false,
    musicOpen: false,
  });
  backStateRef.current = {
    active: Boolean(active),
    quickOpen,
    onlineLibraryOpen,
    volumePicker: Boolean(volumePicker),
    libraryManagerOpen,
    categoryManagerOpen,
    assignBook: Boolean(assignBook),
    appSettingsOpen,
    statsOpen,
    changelogOpen,
    uninstallOpen,
    sponsorOpen,
    musicOpen,
  };
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [backupDir, setBackupDir] = useState("");
  const [sidebarHidden, setSidebarHidden] = useState(() => {
    try {
      return localStorage.getItem("moyue.sidebarHidden.v1") === "1";
    } catch {
      return false;
    }
  });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const coverTargetRef = useRef<BookMeta | null>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);
  const autoBackupStarted = useRef(false);
  const dragDepth = useRef(0);
  const scanningFolder = useRef(false);
  const libraryRef = useRef<BookMeta[]>([]);
  const storeImportQueue = useRef<Promise<void>>(Promise.resolve());
  const scanFolderRef = useRef<(folder: string) => Promise<void>>(async () => undefined);

  useEffect(() => {
    let cancelled = false;
    void purgeExpiredTrash()
      .then(() => Promise.all([listBooks(), listDeletedBooks()]))
      .then(([books, deleted]) => {
        if (!cancelled) {
          setLibrary(books);
          setDeletedBooks(deleted);
        }
      })
      .catch(() => {
        if (!cancelled) setToast("本地书库初始化失败，请刷新后重试");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let objectUrl: string | null = null;
    const load = async () => {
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
        // A missing background should not block the library.
      }
    };
    void load();
    return () => {
      disposed = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [settings.backgroundImageId]);

  useEffect(() => {
    try {
      localStorage.setItem("moyue.sort.v1", sortBy);
    } catch {
      // Sorting still works without persistence.
    }
  }, [sortBy]);

  useEffect(() => {
    try {
      const key = "moyue.lastSeenVersion.v1";
      const lastSeen = localStorage.getItem(key);
      localStorage.setItem(key, APP_VERSION);
      if (lastSeen !== APP_VERSION) setChangelogOpen(true);
    } catch {
      // The changelog remains available from settings.
    }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    document.documentElement.style.colorScheme = isDarkTheme(settings.theme)
      ? "dark"
      : "light";
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    saveCategoryData(categoryData);
  }, [categoryData]);

  useEffect(() => {
    if (IS_ANDROID || !updater.isTauri || !updater.autoCheck || updateCheckedRef.current) return;
    const timer = window.setTimeout(() => {
      updateCheckedRef.current = true;
      void updater.checkForUpdates();
    }, UPDATE_CHECK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [updater.autoCheck, updater.isTauri]);

  useEffect(() => {
    if (!IS_ANDROID || !hasOverlay) return;
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    const handleBack = () => {
      const state = backStateRef.current;
      if (state.quickOpen) {
        setQuickOpen(false);
        return;
      }
      const event = new CustomEvent("moyue:android-back", { cancelable: true });
      window.dispatchEvent(event);
      if (event.defaultPrevented) return;
      if (state.volumePicker) {
        setVolumePicker(null);
        return;
      }
      if (state.active) {
        setActive(null);
        return;
      }
      if (state.onlineLibraryOpen) {
        setOnlineLibraryOpen(false);
        return;
      }
      if (state.libraryManagerOpen) {
        setLibraryManagerOpen(false);
        return;
      }
      if (state.categoryManagerOpen) {
        setCategoryManagerOpen(false);
        return;
      }
      if (state.assignBook) {
        setAssignBook(null);
        return;
      }
      if (state.appSettingsOpen) {
        setAppSettingsOpen(false);
        return;
      }
      if (state.statsOpen) {
        setStatsOpen(false);
        return;
      }
      if (state.changelogOpen) {
        setChangelogOpen(false);
        return;
      }
      if (state.uninstallOpen) {
        setUninstallOpen(false);
        return;
      }
      if (state.sponsorOpen) {
        setSponsorOpen(false);
        return;
      }
      if (state.musicOpen) {
        setMusicOpen(false);
      }
    };
    void onBackButtonPress(handleBack)
      .then((listener) => {
        if (disposed) void listener.unregister();
        else unlisten = () => void listener.unregister();
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [hasOverlay]);

  useEffect(() => {
    try {
      localStorage.setItem("moyue.libraryView.v1", viewMode);
    } catch {
      // The view preference is optional.
    }
  }, [viewMode]);

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let cancelled = false;
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => {
        if (cancelled) return;
        return getCurrentWindow().setTheme(isDarkTheme(settings.theme) ? "dark" : "light");
      })
      .catch(() => {
        // The web preview has no native window; a theme failure is harmless.
      });
    return () => {
      cancelled = true;
    };
  }, [settings.theme]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
        event.preventDefault();
        fileInputRef.current?.click();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleQuickOpenShortcut = useCallback((event: KeyboardEvent) => {
    if (quickOpenBlocked || busy || !isQuickOpenShortcut(event)) return false;
    event.preventDefault();
    setQuickOpen(true);
    return true;
  }, [busy, quickOpenBlocked]);

  useEffect(() => {
    window.addEventListener("keydown", handleQuickOpenShortcut);
    return () => window.removeEventListener("keydown", handleQuickOpenShortcut);
  }, [handleQuickOpenShortcut]);

  useEffect(() => {
    try {
      localStorage.setItem("moyue.sidebarHidden.v1", sidebarHidden ? "1" : "0");
    } catch {
      // The preference is optional; reading must not depend on it.
    }
  }, [sidebarHidden]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!active) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setSidebarHidden((hidden) => !hidden);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active]);

  const sortedLibrary = useMemo(
    () => [...library].sort((a, b) => compareBooks(a, b, sortBy)),
    [library, sortBy],
  );
  const continueReading = useMemo(() => {
    let latest: { book: BookMeta; progress: Progress } | undefined;
    for (const book of library) {
      const progress = progressMap[book.id];
      if (!progress?.cfi || !Number.isFinite(progress.updatedAt)) continue;
      if (!latest || progress.updatedAt > latest.progress.updatedAt) latest = { book, progress };
    }
    return latest;
  }, [library, progressMap]);
  const shelf = useMemo(() => {
    const grouped = new Map<string, BookMeta[]>();
    for (const book of library) {
      const key = book.groupId ? `group:${book.groupId}` : `book:${book.id}`;
      const list = grouped.get(key);
      if (list) list.push(book);
      else grouped.set(key, [book]);
    }

    return [...grouped.values()]
      .map((books) => {
        const representative = books.reduce((a, b) => a.lastOpenedAt >= b.lastOpenedAt ? a : b);
        const hasVolumes = books.length > 1;
        return {
          ...representative,
          title: hasVolumes ? representative.groupTitle || representative.title : representative.title,
          addedAt: books.reduce((latest, book) => Math.max(latest, book.addedAt), representative.addedAt),
          progress: progressMap[representative.id],
          pinned: books.some((book) => pinnedBookIds.has(book.id)),
          volumeCount: books.length,
          members: books,
        };
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || compareBooks(a, b, sortBy));
  }, [library, progressMap, pinnedBookIds, sortBy]);

  const toggleShelfPin = (members: BookMeta[], pinned: boolean) => {
    // Member IDs survive changes to a stack's representative and legacy grouping.
    const next = new Set(pinnedBookIds);
    for (const { id } of members) {
      if (pinned) next.delete(id);
      else next.add(id);
    }
    try {
      localStorage.setItem(PINNED_BOOKS_KEY, JSON.stringify([...next]));
      setPinnedBookIds(next);
    } catch {
      setToast("置顶状态保存失败，请重试");
    }
  };

  const shelfAssignments = useMemo(
    () => Object.fromEntries(shelf.map(({ id, members }) => [
      id,
      [...new Set(members.flatMap((book) => categoryData.assignments[book.id] ?? []))],
    ])),
    [categoryData.assignments, shelf],
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const category of categoryData.categories) counts[category.id] = 0;
    for (const categoryIds of Object.values(shelfAssignments)) {
      for (const categoryId of categoryIds) {
        if (categoryId in counts) counts[categoryId] += 1;
      }
    }
    return counts;
  }, [categoryData.categories, shelfAssignments]);

  const importFile = useCallback(
    async (
      file: File,
      options: {
        open?: boolean;
        skipExisting?: boolean;
        silent?: boolean;
        coverUrl?: string;
        volume?: VolumeIdentity;
        storeLink?: StoreBookLink;
      } = {},
    ): Promise<ImportResult> => {
      const openAfter = options.open ?? true;
      const silent = options.silent ?? false;
      if (!isBookFileName(file.name)) {
        const message = "请选择 .epub、.txt、.pdf、.mobi 或 .azw3 格式的书籍";
        if (!silent) setToast(message);
        return { status: "failed", message };
      }
      if (file.size > BOOK_MAX_BYTES) {
        const message = `这本书超过 ${Math.round(BOOK_MAX_BYTES / 1024 / 1024)} MB，暂时无法导入`;
        if (!silent) setToast(message);
        return { status: "failed", message };
      }

      setBusy(true);
      const rememberLink = async (book: BookRecord, link?: StoreBookLink) => {
        const linked = linkStoreBook(book, link);
        if (linked === book) return;
        await putBook(linked);
        const update = (books: BookMeta[]) => books.map((item) =>
          item.id === book.id ? { ...item, storeLinks: linked.storeLinks } : item,
        );
        libraryRef.current = update(libraryRef.current);
        setLibrary(update);
      };
      let usedOriginal = false;
      try {
        if (!options.volume && /\.epub$/i.test(file.name) && file.size > EPUB_SPLIT_BYTES) {
          if (!silent) setToast("文件较大，正在检查是否可以安全分卷…");
          try {
            const volumes = await splitOversizedEpub(file);
            if (volumes.length) {
              const records: BookRecord[] = [];
              const now = Date.now();
              let firstExisting: string | undefined;
              for (const volume of volumes) {
                const storeLink = options.storeLink && {
                  ...options.storeLink,
                  group: volume.identity.groupId,
                  part: volume.identity.volumeIndex,
                  total: volumes.length,
                };
                const info = await inspectEpub(volume.data, volume.name, volume.identity.sourceKey);
                const existing = await findDerivedBook(
                  libraryRef.current, volume.identity.sourceKey, info, volume.data, volume.identity,
                );
                if (existing?.sourceKey && !existing.deletedAt) {
                  await rememberLink(existing, storeLink);
                  firstExisting ??= existing.id;
                  continue;
                }
                records.push(linkStoreBook({
                  ...info,
                  ...existing,
                  ...volume.identity,
                  id: existing?.id ?? volume.identity.sourceKey,
                  fileName: volume.name,
                  size: volume.data.byteLength,
                  addedAt: existing?.addedAt ?? now,
                  lastOpenedAt: now,
                  data: volume.data,
                  deletedAt: undefined,
                }, storeLink));
              }
              if (!records.length && firstExisting) {
                return { status: "skipped", count: volumes.length, bookId: firstExisting };
              }
              if (!records.length) throw new Error("没有可导入的分卷");
              await putBooks(records);
              const ids = new Set(records.map(({ id }) => id));
              libraryRef.current = [...records.map(stripData), ...libraryRef.current.filter(({ id }) => !ids.has(id))];
              setLibrary((books) => [...records.map(stripData), ...books.filter((book) => !ids.has(book.id))]);
              setDeletedBooks((books) => books.filter((book) => !ids.has(book.id)));
              if (openAfter) setActive(records[0]);
              if (!silent) setToast(`已将 ${records.length} 卷加入书架`);
              return { status: "added", count: records.length, bookId: records[0].id };
            }
          } catch (error) {
            console.warn("EPUB 分卷未入库，将尝试导入原 EPUB", error);
          }
          usedOriginal = true;
        }
        const mobiData = /\.(mobi|azw3)$/i.test(file.name) ? await file.arrayBuffer() : undefined;
        const sourceKey = options.volume?.sourceKey ?? (mobiData ? `mobi-${await sha256Hex(mobiData)}` : undefined);
        const known = sourceKey && libraryRef.current.find((book) => book.sourceKey === sourceKey);
        if (known) {
          if ((!openAfter || options.skipExisting) && linkStoreBook(known, options.storeLink) === known) {
            return { status: "skipped", count: 1, bookId: known.id };
          }
          const record = await getBook(known.id);
          if (record && !record.deletedAt) {
            await rememberLink(record, options.storeLink);
            if (openAfter && !options.skipExisting) setActive(record);
            return { status: "skipped", count: 1, bookId: known.id };
          }
        }
        const sourceFile = mobiData ? await mobiToEpubFile(mobiData, file.name) : file;
        const data = await sourceFile.arrayBuffer();
        const format = formatFromFileName(sourceFile.name);
        const info =
          format === "txt"
            ? await inspectTxt(data, sourceFile.name)
            : format === "pdf"
              ? await inspectPdf(data, sourceFile.name)
              : await inspectEpub(data, sourceFile.name, sourceKey);
        const existing = sourceKey
          ? await findDerivedBook(libraryRef.current, sourceKey, info, data, options.volume)
          : await getBook(info.id);
        // A followed book keeps its original ID when chapters are appended.
        // Reimporting the old file must not write its earlier text over the update.
        const serialCopy = existing && bookLinks(existing).some((link) => link.source !== "gutenberg");
        if (existing && !sourceKey && (serialCopy || (options.skipExisting && !existing.deletedAt))) {
          const kept = existing.deletedAt ? await updateBookMetadata(existing.id, { deletedAt: undefined }) : existing;
          if (!kept) throw new Error("书架记录已改变，请重试。");
          if (existing.deletedAt) {
            libraryRef.current = [stripData(kept), ...libraryRef.current.filter((book) => book.id !== kept.id)];
            setLibrary(libraryRef.current);
            setDeletedBooks((books) => books.filter((book) => book.id !== kept.id));
          }
          await rememberLink(kept, options.storeLink);
          if (openAfter && !options.skipExisting) setActive(kept);
          return { status: "skipped", count: 1, bookId: existing.id };
        }
        const now = Date.now();
        const record: BookRecord = linkStoreBook({
          ...info,
          ...(sourceKey ? existing : undefined),
          ...options.volume,
          id: existing?.id ?? sourceKey ?? info.id,
          sourceKey,
          storeLinks: existing?.storeLinks,
          fileName: sourceFile.name,
          size: sourceFile.size,
          addedAt: existing?.addedAt ?? now,
          lastOpenedAt: now,
          data,
          deletedAt: undefined,
        }, options.storeLink);
        if (!record.cover && options.coverUrl) {
          try {
            const remote = await invoke<{ mimeType: string; dataBase64: string }>(
              "fetch_store_cover",
              { url: options.coverUrl },
            );
            const binary = atob(remote.dataBase64);
            const coverBytes = new Uint8Array(binary.length);
            for (let index = 0; index < binary.length; index += 1) {
              coverBytes[index] = binary.charCodeAt(index);
            }
            record.cover = await imageFileToCover(
              new File([coverBytes], "cover.jpg", { type: remote.mimeType }),
            );
          } catch {
            // A missing cover only costs the artwork; the book still imports.
          }
        }
        await putBook(record);
        const previous = libraryRef.current.find(({ id }) => id === record.id);
        const meta = stripData(record);
        if (!meta.groupId && previous?.groupId) {
          meta.groupId = previous.groupId;
          meta.groupTitle = previous.groupTitle;
          meta.volumeIndex = previous.volumeIndex;
        }
        libraryRef.current = [meta, ...libraryRef.current.filter(({ id }) => id !== record.id)];
        setLibrary((books) => [meta, ...books.filter((book) => book.id !== record.id)]);
        if (existing?.deletedAt) setDeletedBooks((books) => books.filter((book) => book.id !== record.id));
        if (openAfter) setActive(record);
        if (!silent) {
          setToast(usedOriginal
            ? `已保留原 EPUB，《${record.title}》已放上书架`
            : existing ? "已更新书架中的这本书" : `《${record.title}》已放上书架`);
        }
        return { status: existing && !existing.deletedAt ? "updated" : "added", count: 1, bookId: record.id };
      } catch (error) {
        console.error(error);
        const message = usedOriginal
            ? "无法安全分卷，原 EPUB 也未能导入"
            : "导入失败：无法读取文件或保存到书库";
        if (!silent) setToast(message);
        return { status: "failed", message };
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  function queueStoreWrite<T>(write: () => Promise<T>): Promise<T> {
    const task = storeImportQueue.current.then(write);
    storeImportQueue.current = task.then(() => undefined, () => undefined);
    return task;
  }

  const serials = useEditionShelf(library, (file, coverUrl, volume, signal, storeLink) => queueStoreWrite(() => {
    ensureDownloadActive(signal);
    return importFile(file, { open: false, coverUrl, volume, storeLink, skipExisting: true, silent: true });
  }), (entry, ids, files, signal, legacy) =>
    queueStoreWrite(async () => {
      const result = await applySerialUpdate(entry, ids, files, signal, serialRevision(entry), legacy);
      const updated = new Map(result.books.map((book) => [book.id, book]));
      const merge = (current: BookMeta[]) => {
        const existing = new Set(current.map((book) => book.id));
        return [...current.map((book) => updated.get(book.id) ?? book), ...result.books.filter((book) => !existing.has(book.id))];
      };
      libraryRef.current = merge(libraryRef.current);
      setLibrary(merge);
      return { bookId: result.books[0].id, changed: result.changed };
    }), setToast);

  const onPickFile = (files: FileList | null) => {
    const list = [...(files ?? [])];
    if (!list.length) return;
    void (async () => {
      for (let index = 0; index < list.length; index += 1) {
        await importFile(list[index], { open: index === 0 });
      }
    })();
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const readDroppedFile = async (path: string): Promise<File> => {
    const dropped = await invoke<{ name: string; dataBase64: string }>(
      "read_dropped_file",
      { path },
    );
    const binary = atob(dropped.dataBase64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return new File([bytes], dropped.name, { type: fileMimeType(dropped.name) });
  };

  const importFileRef = useRef(importFile);
  useEffect(() => {
    importFileRef.current = importFile;
  }, [importFile]);

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    const handleDrop = async (paths: string[]) => {
      const path = paths.find((item) => isBookFileName(item));
      if (!path) {
        setToast("只支持拖入 EPUB、TXT、PDF、MOBI 或 AZW3 文件");
        return;
      }
      try {
        const file = await readDroppedFile(path);
        await importFileRef.current(file);
      } catch (error) {
        setToast(error instanceof Error ? error.message : "拖入文件导入失败");
      }
    };
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) =>
        getCurrentWindow().onDragDropEvent((event) => {
          if (cancelled) return;
          const payload = event.payload;
          if (payload.type === "enter" || payload.type === "over") {
            setDragging(true);
          } else if (payload.type === "leave") {
            setDragging(false);
          } else if (payload.type === "drop") {
            setDragging(false);
            void handleDrop(payload.paths);
          }
        }),
      )
      .then((cleanup) => {
        if (cancelled) cleanup();
        else unlisten = cleanup;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const batchImportFiles = async (files: FileList) => {
    let added = 0;
    let skipped = 0;
    let failed = 0;
    for (const file of Array.from(files)) {
      const result = await importFile(file, { open: false, skipExisting: true, silent: true });
      if (result.status === "added" || result.status === "updated") added += result.count;
      else if (result.status === "skipped") skipped += result.count;
      else failed += 1;
    }
    setToast(
      `批量导入完成：入库 ${added} 本` +
      (skipped ? `，已在书架 ${skipped} 本` : "") +
      (failed ? `，失败 ${failed} 个文件` : ""),
    );
  };

  const importDroppedPath = async (path: string, silent = false) => {
    const file = await readDroppedFile(path);
    return importFile(file, { open: false, skipExisting: true, silent });
  };

  const scanFolder = async (folder: string) => {
    if (scanningFolder.current) return;
    scanningFolder.current = true;
    setWatchStatus("正在扫描文件夹…");
    try {
      const scan = await invoke<{ files: string[]; truncated: boolean }>(
        "scan_book_folder",
        { path: folder },
      );
      const paths = scan.files;
      let added = 0;
      let failed = 0;
      let skipped = 0;
      const knownNames = new Set(
        libraryRef.current.map((book) => book.fileName.toLowerCase()),
      );
      for (let index = 0; index < paths.length; index += 1) {
        const path = paths[index];
        setWatchStatus(`正在检查 ${index + 1}/${paths.length}：${path.split(/[\\/]/).pop() ?? ""}`);
        const name = (path.split(/[\\/]/).pop() ?? "").toLowerCase();
        if (knownNames.has(name)) {
          skipped += 1;
          continue;
        }
        try {
          const result = await importDroppedPath(path, true);
          if (result.status === "added" || result.status === "updated") {
            added += result.count;
            knownNames.add(name);
          } else if (result.status === "skipped") {
            skipped += result.count;
            knownNames.add(name);
          } else {
            failed += 1;
          }
        } catch {
          failed += 1;
        }
      }
      if (scan.truncated) {
        setToast("文件夹超过 1000 本书，本次只检查了前 1000 本");
      }
      if (added > 0) {
        setToast(`文件夹扫描完成，新增 ${added} 本书${failed > 0 ? `，${failed} 本失败` : ""}`);
      } else if (failed > 0) {
        setToast(`文件夹扫描完成，${failed} 本书导入失败`);
      }
      setWatchStatus(
        `上次检查 ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}` +
          (added > 0 ? ` · 新增 ${added} 本` : skipped > 0 ? ` · 已是最新` : ""),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setWatchStatus("扫描失败");
      setToast(`扫描文件夹失败：${message}`);
    } finally {
      scanningFolder.current = false;
    }
  };

  const pickWatchFolder = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected !== "string") return;
      localStorage.setItem("moyue.watchFolder.v1", selected);
      setWatchedFolder(selected);
      await scanFolder(selected);
      setToast("已开始监视文件夹，新书会自动导入");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "无法选择文件夹");
    }
  };

  const stopWatchFolder = () => {
    localStorage.removeItem("moyue.watchFolder.v1");
    setWatchedFolder("");
    setWatchStatus("");
    setToast("已停止监视文件夹");
  };

  useEffect(() => {
    libraryRef.current = library;
  }, [library]);

  useEffect(() => {
    scanFolderRef.current = scanFolder;
  }, [scanFolder]);

  useEffect(() => {
    if (!watchedFolder) return;
    void scanFolderRef.current(watchedFolder);
    const timer = window.setInterval(() => {
      void scanFolderRef.current(watchedFolder);
    }, WATCH_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [watchedFolder]);

  const batchDelete = async (ids: string[]) => {
    if (!window.confirm(`将选中的 ${ids.length} 本书移入回收站？30 天内可以恢复。`)) return;
    const trashed = library.filter((book) => ids.includes(book.id));
    for (const id of ids) await trashBook(id);
    setLibrary((books) => books.filter((book) => !ids.includes(book.id)));
    setDeletedBooks((current) => [
      ...trashed.map((book) => ({ ...book, deletedAt: Date.now() })),
      ...current,
    ]);
    setLibraryManagerOpen(false);
    setToast(`已将 ${ids.length} 本书移入回收站`);
  };

  const restoreTrash = async (ids: string[]) => {
    for (const id of ids) await restoreBook(id);
    setDeletedBooks((books) => books.filter((book) => !ids.includes(book.id)));
    setLibrary(await listBooks());
    setToast(`已恢复 ${ids.length} 本书`);
  };

  const purgeTrash = async (ids: string[]) => {
    if (!window.confirm(`彻底删除选中的 ${ids.length} 本书？删除后无法恢复。`)) return;
    for (const id of ids) await deleteBook(id);
    setDeletedBooks((books) => books.filter((book) => !ids.includes(book.id)));
    setToast(`已彻底删除 ${ids.length} 本书`);
  };

  const emptyTrash = async () => {
    if (!window.confirm(`清空回收站中的 ${deletedBooks.length} 本书？删除后无法恢复。`)) return;
    for (const book of deletedBooks) await deleteBook(book.id);
    setDeletedBooks([]);
    setToast("回收站已清空");
  };

  const batchAssignCategories = (
    ids: string[],
    categoryIds: string[],
    mode: "add" | "remove",
  ) => {
    setCategoryData((current) => {
      const assignments = { ...current.assignments };
      for (const id of ids) {
        assignments[id] =
          mode === "add"
            ? [...new Set([...(assignments[id] ?? []), ...categoryIds])]
            : (assignments[id] ?? []).filter((categoryId) => !categoryIds.includes(categoryId));
      }
      return { ...current, assignments };
    });
    setToast(
      mode === "add"
        ? `已为 ${ids.length} 本书添加分类`
        : `已从 ${ids.length} 本书移除分类`,
    );
  };

  const batchSetSeries = async (ids: string[], series: string) => {
    for (const id of ids) {
      await updateBookMetadata(id, { series });
    }
    setLibrary((books) =>
      books.map((book) => (ids.includes(book.id) ? { ...book, series } : book)),
    );
    setToast(`已设置系列：${series}`);
  };

  const batchSetCover = async (ids: string[], file: File) => {
    const cover = await imageFileToCover(file);
    for (const id of ids) {
      await updateBookMetadata(id, { cover });
    }
    setLibrary((books) =>
      books.map((book) => (ids.includes(book.id) ? { ...book, cover } : book)),
    );
    setToast(`已更新 ${ids.length} 本书的封面`);
  };
  const requestCoverChange = (book: BookMeta) => {
    coverTargetRef.current = book;
    coverInputRef.current?.click();
  };

  const onPickCover = async (files: FileList | null) => {
    const file = files?.[0];
    const target = coverTargetRef.current;
    coverTargetRef.current = null;
    if (coverInputRef.current) coverInputRef.current.value = "";
    if (!file || !target) return;

    setBusy(true);
    try {
      const cover = await imageFileToCover(file);
      const updated = await updateBookMetadata(target.id, { cover });
      if (!updated) throw new Error("找不到这本书，请重新导入");
      setLibrary((books) =>
        books.map((book) => (book.id === updated.id ? { ...book, cover } : book)),
      );
      setActive((current) => current?.id === updated.id ? { ...current, cover } : current);
      setToast("封面已更新");
    } catch (error) {
      console.error(error);
      setToast(error instanceof Error ? error.message : "封面更新失败");
    } finally {
      setBusy(false);
    }
  };

  const openBookDirect = async (book: Pick<BookMeta, "id">, fromStore = false) => {
    if (busy && !fromStore) return;
    setBusy(true);
    try {
      const openedAt = Date.now();
      const updated = await updateBookMetadata(book.id, { lastOpenedAt: openedAt });
      if (!updated) {
        setLibrary((books) => books.filter((item) => item.id !== book.id));
        setToast("这本书的本地文件不见了，请重新导入");
        return;
      }
      setActive(updated);
      setLibrary((books) => [
        { ...(books.find((item) => item.id === updated.id) ?? stripData(updated)), lastOpenedAt: openedAt },
        ...books.filter((item) => item.id !== updated.id),
      ]);
    } catch (error) {
      console.error(error);
      setToast("打开失败，请重试");
    } finally {
      setBusy(false);
    }
  };

  const openBook = async (book: BookMeta) => {
    if (book.groupId && (book.volumeCount ?? 0) > 1) {
      const volumes = library
        .filter((item) => item.groupId === book.groupId)
        .sort((a, b) => (a.volumeIndex ?? Infinity) - (b.volumeIndex ?? Infinity) ||
          a.title.localeCompare(b.title, "zh-CN", { numeric: true }));
      setVolumePicker({ title: book.groupTitle || book.title, books: volumes });
      return;
    }
    await openBookDirect(book);
  };

  const loadSample = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const response = await fetch("sample.epub");
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const file = new File([blob], "慢读的理由.epub", { type: "application/epub+zip" });
      await importFile(file);
    } catch (error) {
      console.error(error);
      setToast("示例书加载失败，请直接导入一本 EPUB 或 TXT");
    } finally {
      setBusy(false);
    }
  };

  const removeBook = async (book: BookMeta) => {
    const confirmed = window.confirm(`把《${book.title}》从书架移除？\n本地文件不会被删除。`);
    if (!confirmed) return;
    try {
      await deleteBook(book.id);
      setLibrary((books) => books.filter((item) => item.id !== book.id));
      setCategoryData((current) => {
        if (!current.assignments[book.id]) return current;
        const assignments = { ...current.assignments };
        delete assignments[book.id];
        return { ...current, assignments };
      });
      if (active?.id === book.id) setActive(null);
      setToast("已从书架移除");
    } catch {
      setToast("移除失败，请重试");
    }
  };

  const handleProgress = useCallback(
    (progress: Progress) => {
      if (!active) return;
      saveProgress(active.id, progress);
      setProgressMap((map) => ({ ...map, [active.id]: progress }));
    },
    [active],
  );

  const updateSettings = (patch: Partial<ReaderSettings>) => {
    setSettings((current) => ({ ...current, ...patch }));
  };

  const toggleTheme = () => {
    setSettings((current) => {
      const order: ReaderSettings["theme"][] = THEME_PRESETS.map((preset) => preset.id);
      const index = order.indexOf(current.theme);
      return {
        ...current,
        theme: order[(index + 1) % order.length] ?? "paper",
      };
    });
  };

  const createCategory = (name: string): boolean => {
    const value = name.trim();
    if (!value) return false;
    if (
      categoryData.categories.some(
        (category) => category.name.toLowerCase() === value.toLowerCase(),
      )
    ) {
      return false;
    }
    const category: Category = {
      id: newCategoryId(),
      name: value,
      createdAt: Date.now(),
    };
    setCategoryData((current) => ({
      ...current,
      categories: [...current.categories, category],
    }));
    setToast(`已创建分类「${value}」`);
    return true;
  };

  const deleteCategory = (category: Category) => {
    if (!window.confirm(`删除分类「${category.name}」？\n书籍不会被删除。`)) return;
    setCategoryData((current) => {
      const assignments: Record<string, string[]> = {};
      for (const [bookId, ids] of Object.entries(current.assignments)) {
        const remaining = ids.filter((id) => id !== category.id);
        if (remaining.length > 0) assignments[bookId] = remaining;
      }
      return {
        categories: current.categories.filter((item) => item.id !== category.id),
        assignments,
      };
    });
    if (selectedCategoryId === category.id) setSelectedCategoryId("all");
    setToast(`已删除分类「${category.name}」`);
  };

  const toggleBookCategory = (bookId: string, categoryId: string) => {
    setCategoryData((current) => {
      const currentIds = current.assignments[bookId] ?? [];
      const nextIds = currentIds.includes(categoryId)
        ? currentIds.filter((id) => id !== categoryId)
        : [...currentIds, categoryId];
      return {
        ...current,
        assignments: {
          ...current.assignments,
          [bookId]: nextIds,
        },
      };
    });
  };

  const saveBackup = useCallback(
    async (kind: "manual" | "auto" | "pre-restore", silent = false) => {
      if (!("__TAURI_INTERNALS__" in window)) {
        throw new Error("备份功能仅在桌面版可用");
      }
      const books = kind === "pre-restore" ? [...library, ...await listDeletedBooks()] : library;
      if (books.length === 0) {
        throw new Error("书架为空，没有需要备份的内容");
      }
      const dataBase64 = await createBackupBase64(
        books,
        progressMap,
        categoryData,
        settings,
        APP_VERSION,
      );
      const path = await invoke<string>("write_backup", { dataBase64, kind });
      try {
        localStorage.setItem(AUTO_BACKUP_KEY, String(Date.now()));
      } catch {
        // The backup itself is already written.
      }
      setBackupMessage(path);
      if (!silent) setToast(`备份已保存：${path}`);
      return path;
    },
    [categoryData, library, progressMap, settings],
  );

  const backupNow = async () => {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupMessage(null);
    try {
      await saveBackup("manual");
    } catch (backupError) {
      setToast(backupError instanceof Error ? backupError.message : "备份失败");
    } finally {
      setBackupBusy(false);
    }
  };

  const backupNowRef = useRef(saveBackup);
  useEffect(() => {
    backupNowRef.current = saveBackup;
  }, [saveBackup]);

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    void invoke<string>("backup_dir")
      .then(setBackupDir)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (
      !("__TAURI_INTERNALS__" in window) ||
      backupBusy ||
      library.length === 0 ||
      autoBackupStarted.current
    ) {
      return;
    }
    let last = 0;
    try {
      last = Number(localStorage.getItem(AUTO_BACKUP_KEY)) || 0;
    } catch {
      last = 0;
    }
    if (Date.now() - last < AUTO_BACKUP_INTERVAL) return;
    const timer = window.setTimeout(() => {
      autoBackupStarted.current = true;
      void backupNowRef.current("auto", true).catch((error) => {
        autoBackupStarted.current = false;
        setBackupMessage(error instanceof Error ? error.message : "自动备份失败");
      });
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [backupBusy, library.length]);

  const restoreBackup = async (file: File) => {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupMessage(null);
    try {
      const parsed = await readBackupFile(file);
      if (parsed.records.length === 0) {
        throw new Error("备份中没有书籍");
      }
      const confirmed = window.confirm(
        `将恢复 ${parsed.records.length} 本书，并合并阅读进度、分类、书架置顶、书签、划线笔记、统计和外观设置。\n\n现有书籍不会被删除；恢复前会先自动备份当前书库。`,
      );
      if (!confirmed) return;

      if (library.length > 0 || deletedBooks.length > 0) {
        try {
          await backupNowRef.current("pre-restore", true);
        } catch {
          throw new Error("恢复前自动备份失败，已取消恢复");
        }
      }

      setActive(null);
      await applyBackup(parsed);
      setProgressMap(loadProgressMap());
      setPinnedBookIds(loadPinnedBookIds());
      setCategoryData(loadCategoryData());
      setSettings(loadSettings());
      const restoredHighlights = Object.values(parsed.manifest.highlights ?? {}).reduce(
        (sum, list) => sum + list.length,
        0,
      );
      const restoredBookmarks = Object.values(parsed.manifest.bookmarks ?? {}).reduce(
        (sum, list) => sum + list.length,
        0,
      );
      const restoredMessage = `已恢复 ${parsed.records.length} 本书、${restoredHighlights} 条划线、${restoredBookmarks} 个书签`;
      setBackupMessage(restoredMessage);
      try {
        const [books, trash] = await Promise.all([listBooks(), listDeletedBooks()]);
        setLibrary(books);
        setDeletedBooks(trash);
        setToast(restoredMessage);
      } catch (error) {
        console.error(error);
        setToast("备份已恢复。书架刷新失败，请重启墨阅。");
      }
    } catch (restoreError) {
      if (restoreError instanceof RestoreRecoveryError) {
        window.location.reload();
        return;
      }
      setToast(restoreError instanceof Error ? restoreError.message : "恢复备份失败");
    } finally {
      setBackupBusy(false);
    }
  };

  const openBackupFolder = async () => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    try {
      await invoke("open_backup_folder");
    } catch {
      setToast("无法打开备份文件夹");
    }
  };

  const openSponsorIssue = async () => {
    if (!("__TAURI_INTERNALS__" in window)) {
      throw new Error("赞助登记页面仅在桌面版中打开");
    }
    await invoke("open_sponsor_issue");
  };

  const confirmUninstall = async (_reason: string, deleteData: boolean) => {
    if (!("__TAURI_INTERNALS__" in window)) {
      throw new Error("自动卸载仅在安装版中可用");
    }
    await invoke("uninstall_app", { deleteData });
  };

  return (
    <div
      className={`app ${active && sidebarHidden ? "app--sidebar-hidden" : ""} ${backgroundUrl ? "app--background-image" : ""}`}
      data-theme={settings.theme}
      style={appThemeStyle(settings, backgroundUrl)}
      onDragEnter={(event) => {
        event.preventDefault();
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={(event) => {
        event.preventDefault();
        dragDepth.current -= 1;
        if (dragDepth.current <= 0) {
          dragDepth.current = 0;
          setDragging(false);
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        void onPickFile(event.dataTransfer.files);
      }}
    >
      {!active ? (
        <AppRail
          online={IS_ONLINE_EDITION}
          storeActive={onlineLibraryOpen}
          theme={settings.theme}
          onLibrary={() => setOnlineLibraryOpen(false)}
          onStore={() => setOnlineLibraryOpen(true)}
          onStoreDownloads={() => setStoreDownloadsOpen(true)}
          onStats={() => setStatsOpen(true)}
          onSettings={() => setAppSettingsOpen(true)}
          onManager={() => setLibraryManagerOpen(true)}
          onMusic={() => setMusicOpen(true)}
          onToggleTheme={toggleTheme}
        />
      ) : null}

      <main className="workspace">
        {serials ? (
          <OnlineLibrary
            open={onlineLibraryOpen && !active}
            shelfSearch={shelfStoreSearch}
            downloadsOpen={storeDownloadsOpen}
            onClose={() => setOnlineLibraryOpen(false)}
            onCloseDownloads={() => setStoreDownloadsOpen(false)}
            serials={serials}
            onOpenBooks={(ids) => {
              const books = libraryRef.current.filter((book) => ids.includes(book.id))
                .sort((a, b) => (progressMap[b.id]?.updatedAt ?? 0) - (progressMap[a.id]?.updatedAt ?? 0) ||
                  (a.volumeIndex ?? 0) - (b.volumeIndex ?? 0));
              const first = books[0];
              if (first) void openBookDirect(first, true);
            }}
          />
        ) : null}
        {active ? (
          active.format === "pdf" ? (
            <PdfReader
              key={active.id}
              meta={active}
              data={active.data}
              initialProgress={progressMap[active.id]}
              onBack={() => setActive(null)}
              onProgress={handleProgress}
            />
          ) : (
          <Reader
            key={active.id}
            meta={active}
            data={active.data}
            settings={settings}
            initialProgress={progressMap[active.id]}
            onBack={() => setActive(null)}
            onProgress={handleProgress}
            onSettingsChange={updateSettings}
            onChangeCover={() => requestCoverChange(active)}
            onOpenMusic={() => setMusicOpen(true)}
            onToggleTheme={toggleTheme}
            onQuickOpenShortcut={handleQuickOpenShortcut}
          />
          )
        ) : onlineLibraryOpen && IS_ONLINE_EDITION ? null : (
          <FullShelf
            books={shelf}
            serialFor={serials?.forShelf}
            sourceSearchFor={serials ? (members) => {
              const title = serials.sourceSearchTitle(members);
              if (!title) return;
              return () => {
                setShelfStoreSearch({ title });
                setOnlineLibraryOpen(true);
              };
            } : undefined}
            continueReading={continueReading}
            onContinue={(book) => void openBookDirect(book)}
            onQuickOpen={() => setQuickOpen(true)}
            onTogglePin={toggleShelfPin}
            query={query}
            onQueryChange={setQuery}
            categories={categoryData.categories}
            assignments={shelfAssignments}
            categoryCounts={categoryCounts}
            viewMode={viewMode}
            selectedCategoryId={selectedCategoryId}
            onViewModeChange={(mode) => {
              setViewMode(mode);
              if (mode === "all") setSelectedCategoryId("all");
            }}
            onCategorySelect={setSelectedCategoryId}
            onManageCategories={() => setCategoryManagerOpen(true)}
            onAssignCategories={(book) => setAssignBook(book)}
            onOpen={(book) => void openBook(book)}
            onDelete={(book) => void removeBook(book)}
            onChangeCover={requestCoverChange}
            onImport={() => fileInputRef.current?.click()}
            onSample={() => void loadSample()}
            busy={busy}
          />
        )}
      </main>

      <input
        ref={fileInputRef}
        className="visually-hidden"
        type="file"
        multiple
        accept={BOOK_ACCEPT}
        onChange={(event) => onPickFile(event.target.files)}
      />

      <input
        ref={coverInputRef}
        className="visually-hidden"
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        onChange={(event) => void onPickCover(event.target.files)}
      />

      <input
        ref={backupInputRef}
        className="visually-hidden"
        type="file"
        accept=".zip,application/zip"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void restoreBackup(file);
        }}
      />

      {dragging ? (
        <div className="drop-veil">
          <div className="drop-veil__card">
            <Icon name="plus" size={30} />
            <h3>松手，把书放上书架</h3>
            <p>支持 EPUB 2 / EPUB 3 / TXT</p>
          </div>
        </div>
      ) : null}

      {busy ? (
        <div className="busy-pill">
          <span className="spinner spinner--small" />
          正在整理书页…
        </div>
      ) : null}

      {toast ? (
        <div className="toast" role="status">
          {toast}
        </div>
      ) : null}

      <MusicPlayer
        open={musicOpen}
        onOpen={() => setMusicOpen(true)}
        onClose={() => setMusicOpen(false)}
      />

      <CategoryManager
        open={categoryManagerOpen}
        categories={categoryData.categories}
        counts={categoryCounts}
        onClose={() => setCategoryManagerOpen(false)}
        onCreate={createCategory}
        onDelete={deleteCategory}
      />

      <AssignCategories
        open={Boolean(assignBook)}
        book={assignBook}
        categories={categoryData.categories}
        assignedIds={assignBook ? categoryData.assignments[assignBook.id] ?? [] : []}
        onToggle={(categoryId) => {
          if (assignBook) toggleBookCategory(assignBook.id, categoryId);
        }}
        onClose={() => setAssignBook(null)}
        onManage={() => {
          setAssignBook(null);
          setCategoryManagerOpen(true);
        }}
      />

      <AppSettingsPanel
        open={appSettingsOpen}
        theme={settings.theme}
        onClose={() => setAppSettingsOpen(false)}
        onThemeChange={(theme) => updateSettings({ theme })}
        settings={settings}
        onSettingsChange={updateSettings}
        onBackupNow={() => void backupNow()}
        onRestoreBackup={() => backupInputRef.current?.click()}
        onOpenBackupFolder={() => void openBackupFolder()}
        backupBusy={backupBusy}
        backupMessage={backupMessage}
        backupDir={backupDir}
        onOpenSponsor={() => setSponsorOpen(true)}
        onUninstall={() => {
          setAppSettingsOpen(false);
          setUninstallOpen(true);
        }}
        updatePhase={updater.phase}
        updateVersion={updater.version}
        updateProgress={updater.progress}
        updateError={updater.error}
        autoCheck={updater.autoCheck}
        autoDownload={updater.autoDownload}
        updateSource={updater.updateSource}
        onAutoCheckChange={updater.setAutoCheck}
        onAutoDownloadChange={updater.setAutoDownload}
        onUpdateSourceChange={updater.setUpdateSource}
        onCheckUpdate={() => void updater.checkForUpdates(true)}
        onInstallUpdate={() => void updater.install()}
        onOpenChangelog={() => {
          setAppSettingsOpen(false);
          setChangelogOpen(true);
        }}
      />

      <StatsDialog open={statsOpen} onClose={() => setStatsOpen(false)} />

      <ChangelogDialog open={changelogOpen} onClose={() => setChangelogOpen(false)} />

      <LibraryManager
        open={libraryManagerOpen}
        books={sortedLibrary}
        deletedBooks={deletedBooks}
        categories={categoryData.categories}
        assignments={categoryData.assignments}
        sortBy={sortBy}
        watchedFolder={watchedFolder}
        watchStatus={watchStatus}
        onSortChange={setSortBy}
        onClose={() => setLibraryManagerOpen(false)}
        onImport={(files) => void batchImportFiles(files)}
        onPickFolder={() => void pickWatchFolder()}
        onStopWatch={stopWatchFolder}
        onAssignCategories={batchAssignCategories}
        onSetSeries={(ids, series) => void batchSetSeries(ids, series)}
        onDelete={(ids) => void batchDelete(ids)}
        onSetCover={(ids, file) => void batchSetCover(ids, file)}
        onRestore={(ids) => void restoreTrash(ids)}
        onPurge={(ids) => void purgeTrash(ids)}
        onEmptyTrash={() => void emptyTrash()}
      />


      <VolumePicker
        open={Boolean(volumePicker)}
        title={volumePicker?.title ?? ""}
        books={volumePicker?.books ?? []}
        onOpen={(book) => {
          setVolumePicker(null);
          void openBookDirect(book);
        }}
        onClose={() => setVolumePicker(null)}
        onManage={() => {
          setVolumePicker(null);
          setLibraryManagerOpen(true);
        }}
      />

      {quickOpen ? (
        <QuickOpen
          books={library}
          progressMap={progressMap}
          onClose={() => setQuickOpen(false)}
          onOpen={(book) => {
            setQuickOpen(false);
            if (book.id !== active?.id) void openBookDirect(book);
          }}
        />
      ) : null}

      <SponsorDialog
        open={sponsorOpen}
        onClose={() => setSponsorOpen(false)}
        onRegister={openSponsorIssue}
      />

      <UninstallDialog
        open={uninstallOpen}
        onClose={() => setUninstallOpen(false)}
        onConfirm={confirmUninstall}
      />

      <UpdateNotice
        phase={updater.phase}        version={updater.version}
        body={updater.body}
        progress={updater.progress}
        downloaded={updater.downloaded}
        total={updater.total}
        error={updater.error}
        onDownload={() => void updater.download()}
        onInstall={() => void updater.install()}
        onSkip={() => void updater.skip()}
        onLater={updater.dismiss}
        onRetry={() => void updater.checkForUpdates(true)}
      />
    </div>
  );
}

function stripData(record: BookRecord): BookMeta {
  const { data: _data, ...meta } = record;
  return meta;
}
