import JSZip from "jszip";
import {
  beginRestore,
  clearPendingRestore,
  commitRestore,
  getBook,
  getPendingRestore,
  listBackgrounds,
  listFonts,
} from "./db";
import type {
  BackgroundRecord,
  FontRecord,
  RestoreSnapshot,
} from "./db";
import { BOOKMARK_STORAGE_KEY, loadBookmarksMap } from "./bookmarks";
import type { Bookmark } from "./bookmarks";
import { HIGHLIGHT_STORAGE_KEY, loadHighlightsMap } from "./highlights";
import type { Highlight } from "./highlights";
import { loadStats, mergeStats, STATS_STORAGE_KEY } from "./stats";
import type { ReadingStats } from "./stats";
import type { BookMeta, BookRecord, Progress, ReaderSettings } from "../types";
import { CATEGORY_STORAGE_KEY, loadCategoryData, type CategoryData } from "./categories";
import { loadPinnedBookIds, loadProgressMap, loadSettings, PINNED_BOOKS_KEY, PROGRESS_KEY, SETTINGS_KEY } from "./storage";

export interface BackupFontMeta {
  id: string;
  name: string;
  createdAt: number;
  file: string;
}

export interface BackupBackgroundMeta {
  id: string;
  name: string;
  type: string;
  createdAt: number;
  file: string;
}

export interface BackupManifest {
  format: "moyue-backup";
  version: 1 | 2;
  createdAt: number;
  appVersion: string;
  books: BookMeta[];
  progress: Record<string, Progress>;
  categories: CategoryData;
  pinnedBookIds?: string[];
  settings: ReaderSettings | null;
  bookmarks?: Record<string, Bookmark[]>;
  highlights?: Record<string, Highlight[]>;
  stats?: ReadingStats;
  fonts?: BackupFontMeta[];
  backgrounds?: BackupBackgroundMeta[];
}

export interface RestoredBackup {
  manifest: BackupManifest;
  records: BookRecord[];
  fonts: FontRecord[];
  backgrounds: BackgroundRecord[];
}

const MAX_BACKUP_BYTES = 2 * 1024 * 1024 * 1024;
const RESTORE_LOCK = "moyue.backup.restore";

export class RestoreRecoveryError extends Error {
  constructor(readonly recoveryCause: unknown) {
    super("上次恢复尚未回滚。请重启墨阅以重试回滚。");
  }
}

async function withRestoreLock<T>(operation: () => Promise<T>): Promise<T> {
  return navigator.locks ? await navigator.locks.request(RESTORE_LOCK, operation) : operation();
}

async function rollbackRestore(snapshot: RestoreSnapshot): Promise<void> {
  try {
    for (const key of Object.keys(snapshot)) localStorage.removeItem(key);
    for (const [key, value] of Object.entries(snapshot)) {
      if (value !== null) localStorage.setItem(key, value);
    }
    await clearPendingRestore();
  } catch (error) {
    throw new RestoreRecoveryError(error);
  }
}

export function recoverPendingRestore(): Promise<void> {
  return withRestoreLock(async () => {
    const snapshot = await getPendingRestore();
    if (snapshot) await rollbackRestore(snapshot);
  });
}

export function applyBackup(backup: RestoredBackup): Promise<void> {
  return withRestoreLock(async () => {
    const { manifest, records, fonts, backgrounds } = backup;
    const currentCategories = loadCategoryData();
    const categoryMap = new Map(currentCategories.categories.map((category) => [category.id, category]));
    for (const category of manifest.categories.categories) categoryMap.set(category.id, category);
    const assignments = { ...currentCategories.assignments };
    for (const { id } of records) {
      const incoming = manifest.categories.assignments[id];
      if (incoming) assignments[id] = [...new Set(incoming)];
    }

    const next: Record<string, string> = {
      [BOOKMARK_STORAGE_KEY]: JSON.stringify({ ...loadBookmarksMap(), ...manifest.bookmarks }),
      [HIGHLIGHT_STORAGE_KEY]: JSON.stringify({ ...loadHighlightsMap(), ...manifest.highlights }),
      [STATS_STORAGE_KEY]: JSON.stringify(mergeStats(loadStats(), manifest.stats ?? { days: {}, books: {} })),
      [PROGRESS_KEY]: JSON.stringify({ ...loadProgressMap(), ...manifest.progress }),
      [CATEGORY_STORAGE_KEY]: JSON.stringify({ categories: [...categoryMap.values()], assignments }),
    };
    if (manifest.settings) {
      next[SETTINGS_KEY] = JSON.stringify({ ...loadSettings(), ...manifest.settings });
    }
    if (manifest.pinnedBookIds?.length) {
      next[PINNED_BOOKS_KEY] = JSON.stringify([...new Set([...loadPinnedBookIds(), ...manifest.pinnedBookIds])]);
    }

    const snapshot: RestoreSnapshot = {};
    for (const [key, value] of Object.entries(next)) {
      const previous = localStorage.getItem(key);
      if (value !== previous) snapshot[key] = previous;
    }
    // Presence of the journal means that the book transaction did not commit.
    await beginRestore(snapshot);
    try {
      const keys = Object.keys(snapshot).sort(
        (a, b) => (next[a].length - (snapshot[a]?.length ?? 0)) -
          (next[b].length - (snapshot[b]?.length ?? 0)),
      );
      for (const key of keys) localStorage.setItem(key, next[key]);
      await commitRestore(records, fonts, backgrounds);
    } catch (error) {
      await rollbackRestore(snapshot);
      throw error;
    }
  });
}

function safeId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9._-]+$/.test(id) &&
    !Object.prototype.hasOwnProperty.call(Object.prototype, id) && id !== "prototype";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validMap(value: unknown, validEntry: (entry: unknown) => boolean): boolean {
  return isRecord(value) &&
    Object.entries(value).every(([key, entry]) => safeId(key) && validEntry(entry));
}

function validNotes(value: unknown): boolean {
  return Array.isArray(value) && value.every((note) =>
    isRecord(note) && typeof note.id === "string" && typeof note.cfi === "string",
  );
}

function backgroundExtension(record: BackgroundRecord): string {
  return backgroundExtensionFromType(record.type);
}

function backgroundExtensionFromType(type: string): string {
  const normalized = type.toLowerCase();
  if (normalized.includes("png")) return "png";
  if (normalized.includes("webp")) return "webp";
  if (normalized.includes("gif")) return "gif";
  return "jpg";
}

export async function createBackupBase64(
  books: BookMeta[],
  progress: Record<string, Progress>,
  categories: CategoryData,
  settings: ReaderSettings,
  appVersion: string,
): Promise<string> {
  const zip = new JSZip();
  const records: BookRecord[] = [];
  const [fonts, backgrounds] = await Promise.all([listFonts(), listBackgrounds()]);

  for (const book of books) {
    const record = await getBook(book.id);
    if (!record) continue;
    records.push(record);
  }

  const fontMeta: BackupFontMeta[] = [];
  const backgroundMeta: BackupBackgroundMeta[] = [];

  for (const font of fonts) {
    if (!safeId(font.id)) continue;
    const file = `extras/fonts/${font.id}.font`;
    zip.file(file, font.data, { binary: true, compression: "STORE" });
    fontMeta.push({ id: font.id, name: font.name, createdAt: font.createdAt, file });
  }

  for (const background of backgrounds) {
    if (!safeId(background.id)) continue;
    const file = `extras/backgrounds/${background.id}.${backgroundExtension(background)}`;
    zip.file(file, background.data, { binary: true, compression: "STORE" });
    backgroundMeta.push({
      id: background.id,
      name: background.name,
      type: background.type,
      createdAt: background.createdAt,
      file,
    });
  }

  const bookmarks = loadBookmarksMap();
  const highlights = loadHighlightsMap();
  const stats = loadStats();
  zip.file("extras/bookmarks.json", JSON.stringify(bookmarks, null, 2), {
    compression: "DEFLATE",
  });
  zip.file("extras/highlights.json", JSON.stringify(highlights, null, 2), {
    compression: "DEFLATE",
  });
  zip.file("extras/stats.json", JSON.stringify(stats, null, 2), {
    compression: "DEFLATE",
  });

  const pinnedBookIds = loadPinnedBookIds();
  const manifest: BackupManifest = {
    format: "moyue-backup",
    version: 2,
    createdAt: Date.now(),
    appVersion,
    books: records.map(({ data: _data, ...meta }) => meta),
    progress,
    categories,
    pinnedBookIds: records.filter((record) => pinnedBookIds.has(record.id)).map((record) => record.id),
    settings,
    bookmarks,
    highlights,
    stats,
    fonts: fontMeta,
    backgrounds: backgroundMeta,
  };

  for (const record of records) {
    const extension =
      record.format === "txt" ? "txt" : record.format === "pdf" ? "pdf" : "epub";
    zip.file(`books/${record.id}.${extension}`, record.data, {
      binary: true,
      compression: "STORE",
    });
  }
  zip.file("manifest.json", JSON.stringify(manifest, null, 2), {
    compression: "DEFLATE",
  });

  return zip.generateAsync({
    type: "base64",
    compression: "STORE",
    compressionOptions: { level: 6 },
  });
}

export async function readBackupFile(file: File): Promise<RestoredBackup> {
  if (file.size <= 0) throw new Error("备份文件是空的");
  if (file.size > MAX_BACKUP_BYTES) throw new Error("备份文件过大");

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch {
    throw new Error("无法读取备份文件，请确认它是墨阅导出的 ZIP");
  }

  const manifestFile = zip.file("manifest.json");
  if (!manifestFile) throw new Error("备份文件缺少 manifest.json");

  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(await manifestFile.async("string")) as BackupManifest;
  } catch {
    throw new Error("备份清单损坏");
  }

  if (
    !manifest ||
    manifest.format !== "moyue-backup" ||
    (manifest.version !== 1 && manifest.version !== 2)
  ) {
    throw new Error("备份格式不受支持");
  }
  if (!Array.isArray(manifest.books)) {
    throw new Error("备份中没有书籍列表");
  }

  const records: BookRecord[] = [];
  const seenIds = new Set<string>();
  for (const raw of manifest.books) {
    if (!raw || !safeId(raw.id) || seenIds.has(raw.id)) {
      throw new Error("备份中包含无效的书籍编号");
    }
    seenIds.add(raw.id);
    const format =
      raw.format === "txt" ? "txt" : raw.format === "pdf" ? "pdf" : raw.format === "epub" ? "epub" : null;
    if (!format) throw new Error(`《${raw.title ?? "未知书籍"}》格式无效`);
    const entry = zip.file(`books/${raw.id}.${format}`);
    if (!entry) throw new Error(`备份中缺少《${raw.title ?? "未知书籍"}》的文件`);
    const data = await entry.async("arraybuffer");
    if (data.byteLength === 0) throw new Error(`《${raw.title ?? "未知书籍"}》文件为空`);
    records.push({
      ...raw,
      format,
      title: typeof raw.title === "string" && raw.title.trim() ? raw.title : "未命名书籍",
      author: typeof raw.author === "string" ? raw.author : "未知作者",
      fileName:
        typeof raw.fileName === "string" ? raw.fileName : `${raw.id}.${format}`,
      cover: typeof raw.cover === "string" ? raw.cover : undefined,
      size: data.byteLength,
      addedAt: Number(raw.addedAt) || Date.now(),
      lastOpenedAt: Number(raw.lastOpenedAt) || Date.now(),
      data,
    });
  }

  const progress = manifest.progress ?? {};
  if (!validMap(progress, (state) => isRecord(state) && typeof state.cfi === "string" &&
    typeof state.chapter === "string" && typeof state.percent === "number")) {
    throw new Error("备份中的阅读进度损坏");
  }
  const categories: CategoryData = {
    categories: manifest.categories?.categories ?? [],
    assignments: manifest.categories?.assignments ?? {},
  };
  if (!Array.isArray(categories.categories) ||
    !categories.categories.every((category) =>
      isRecord(category) && safeId(category.id) && typeof category.name === "string",
    ) ||
    !validMap(categories.assignments, (ids) => Array.isArray(ids) && ids.every(safeId))) {
    throw new Error("备份中的分类损坏");
  }
  const settings = manifest.settings ?? null;
  if (settings !== null && !isRecord(settings)) throw new Error("备份中的设置损坏");
  const pinnedBookIds = manifest.pinnedBookIds ?? [];
  if (!Array.isArray(pinnedBookIds) || !pinnedBookIds.every((id) => safeId(id) && seenIds.has(id))) {
    throw new Error("备份中的书架置顶数据损坏");
  }

  const fonts: FontRecord[] = [];
  for (const meta of Array.isArray(manifest.fonts) ? manifest.fonts : []) {
    if (!meta || !safeId(meta.id)) throw new Error("备份中包含无效的字体");
    const entry = (typeof meta.file === "string" ? zip.file(meta.file) : null) ??
      zip.file(`extras/fonts/${meta.id}.font`);
    if (!entry) throw new Error("备份中缺少字体文件");
    fonts.push({
      id: meta.id,
      name: typeof meta.name === "string" ? meta.name : "导入字体",
      createdAt: Number(meta.createdAt) || Date.now(),
      data: await entry.async("arraybuffer"),
    });
  }

  const backgrounds: BackgroundRecord[] = [];
  for (const meta of Array.isArray(manifest.backgrounds) ? manifest.backgrounds : []) {
    if (!meta || !safeId(meta.id)) throw new Error("备份中包含无效的背景");
    const type = typeof meta.type === "string" ? meta.type : "image/jpeg";
    const entry =
      (typeof meta.file === "string" ? zip.file(meta.file) : null) ??
      zip.file(`extras/backgrounds/${meta.id}.${backgroundExtensionFromType(type)}`);
    if (!entry) throw new Error("备份中缺少背景文件");
    backgrounds.push({
      id: meta.id,
      name: typeof meta.name === "string" ? meta.name : "导入背景",
      type,
      createdAt: Number(meta.createdAt) || Date.now(),
      data: await entry.async("arraybuffer"),
    });
  }

  const readJson = async <T>(path: string, fallback: T): Promise<T> => {
    const entry = zip.file(path);
    if (!entry) return fallback;
    try {
      return JSON.parse(await entry.async("string")) as T;
    } catch {
      throw new Error(`备份中的 ${path} 损坏`);
    }
  };

  let bookmarks = manifest.bookmarks;
  let highlights = manifest.highlights;
  let stats = manifest.stats;
  if (manifest.version >= 2) {
    bookmarks = await readJson<Record<string, Bookmark[]>>(
      "extras/bookmarks.json",
      bookmarks ?? {},
    );
    highlights = await readJson<Record<string, Highlight[]>>(
      "extras/highlights.json",
      highlights ?? {},
    );
    stats = await readJson<ReadingStats>("extras/stats.json", stats ?? { days: {}, books: {} });
  }
  if (!validMap(bookmarks ?? {}, validNotes) || !validMap(highlights ?? {}, validNotes)) {
    throw new Error("备份中的书签或划线损坏");
  }
  if (stats != null && (!isRecord(stats) || !validMap(stats.days ?? {}, (day) =>
    isRecord(day) && typeof day.seconds === "number" && typeof day.pages === "number",
  ) || !validMap(stats.books ?? {}, (book) =>
    isRecord(book) && typeof book.seconds === "number" && typeof book.pages === "number" &&
    typeof book.lastReadAt === "number" && typeof book.title === "string",
  ))) {
    throw new Error("备份中的阅读统计损坏");
  }

  return {
    manifest: {
      ...manifest,
      books: records.map(({ data: _data, ...meta }) => meta),
      progress,
      categories,
      pinnedBookIds,
      settings,
      bookmarks: bookmarks ?? {},
      highlights: highlights ?? {},
      stats: stats ?? { days: {}, books: {} },
      fonts: manifest.fonts ?? [],
      backgrounds: manifest.backgrounds ?? [],
    },
    records,
    fonts,
    backgrounds,
  };
}
