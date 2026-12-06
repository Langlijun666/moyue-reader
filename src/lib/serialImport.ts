import JSZip from "jszip";
import type { BookMeta, BookRecord, StoreBookLink, VolumeIdentity } from "../types";
import { BOOK_MAX_BYTES } from "./constants";
import { commitBookUpdates, equalBytes, getBook, listBooks, type BookUpdate } from "./db";
import { inspectEpub } from "./epub";
import { EPUB_SPLIT_BYTES, splitOversizedEpub } from "./epubSplit";
import type { StoreEntry } from "./storeCatalog";
import { decodeTxt, parseTxtChapters } from "./txt";

type SerialEntry = Pick<StoreEntry, "source" | "id" | "title"> & { latest?: string };
export interface SerialFile {
  file: File;
  identity?: VolumeIdentity;
}

function incompatible(): never {
  throw new Error("书源调整了已有正文或分卷顺序，无法安全保留阅读位置。原书和笔记已保留。");
}

function normalizedTitle(text: string): string {
  return text.normalize("NFKC").replace(/[\s\p{P}]/gu, "").toLowerCase();
}

export function hasSerialChapter(text: string, title: string): boolean {
  const wanted = normalizedTitle(title);
  if (!wanted) return false;
  const lines = text.split(/\r\n?|\n/);
  let hasBody = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    if (hasBody && normalizedTitle(line) === wanted) return true;
    hasBody = true;
  }
  return false;
}

function txtHasAdditions(old: BookRecord, data: ArrayBuffer, latest?: string): boolean {
  const previous = decodeTxt(old.data).replace(/\r\n?/g, "\n").trimEnd();
  const next = decodeTxt(data).replace(/\r\n?/g, "\n").trimEnd();
  if (latest && !hasSerialChapter(next, latest)) {
    throw new Error("书源的 TXT 尚未包含最新章节，请稍后重试。");
  }
  if (previous === next) return false;
  if (!previous || !next.startsWith(previous)) incompatible();
  // A first recognized heading can move an old unheaded text into a different
  // spine, even if all of its bytes are still a prefix.
  const oldChapters = parseTxtChapters(previous, old.title);
  const newChapters = parseTxtChapters(next, old.title);
  for (const [index, chapter] of oldChapters.entries()) {
    const successor = newChapters[index];
    if (successor?.title !== chapter.title) incompatible();
    for (const [line, paragraph] of chapter.paragraphs.entries()) {
      const isLast = index === oldChapters.length - 1 && line === chapter.paragraphs.length - 1;
      if (isLast ? !successor.paragraphs[line]?.startsWith(paragraph) : successor.paragraphs[line] !== paragraph) {
        incompatible();
      }
    }
  }
  return true;
}

async function epubContents(data: ArrayBuffer) {
  const zip = await JSZip.loadAsync(data);
  const parse = async (path: string) => {
    const file = zip.file(path);
    if (!file) throw new Error("EPUB 缺少目录文件。");
    const xml = new DOMParser().parseFromString(await file.async("text"), "application/xml");
    if (xml.querySelector("parsererror")) throw new Error("EPUB 目录损坏。");
    return xml;
  };
  const container = await parse("META-INF/container.xml");
  const opfPath = container.querySelector("rootfile")?.getAttribute("full-path");
  if (!opfPath) throw new Error("EPUB 未提供书目文件。");
  const opf = await parse(opfPath);
  const spine = opf.querySelector("package > spine");
  if (!spine?.parentElement) throw new Error("EPUB 缺少阅读顺序。");
  const assets = new Map<string, string>();
  const manifest = new Map<string, string>();
  for (const item of opf.querySelectorAll("manifest > item")) {
    const id = item.getAttribute("id");
    const href = item.getAttribute("href");
    if (!id || !href || manifest.has(id)) throw new Error("EPUB 资源清单损坏。");
    const url = new URL(href, new URL(opfPath, "https://epub.invalid/"));
    if (url.origin !== "https://epub.invalid") continue;
    const path = url.pathname.slice(1);
    const file = zip.file(path) ?? zip.file(decodeURIComponent(path));
    if (!file) throw new Error("EPUB 缺少资源文件。");
    manifest.set(id, file.name);
    const media = item.getAttribute("media-type");
    if (media !== "application/x-dtbncx+xml" && !item.getAttribute("properties")?.split(/\s+/).includes("nav")) {
      assets.set(file.name, media ?? "");
    }
  }
  const chapters = [...spine.querySelectorAll("itemref")].map((item) => {
    const idref = item.getAttribute("idref") ?? "";
    const path = manifest.get(idref);
    if (!path) throw new Error("EPUB 缺少正文文件。");
    assets.delete(path);
    return { path, idref, id: item.getAttribute("id"), linear: item.getAttribute("linear") ?? "yes" };
  });
  if (!chapters.length) throw new Error("EPUB 没有可阅读的章节。");
  return { zip, chapters, assets, spineIndex: [...spine.parentElement.children].indexOf(spine) };
}

// In some EPUBs the publisher appends paragraphs to the last spine document.
// Keeping every former body child in place also keeps its DOM/CFI offsets.
function appendedBody(previous: string, next: string): boolean {
  const parser = new DOMParser();
  const a = parser.parseFromString(previous, "application/xhtml+xml");
  const b = parser.parseFromString(next, "application/xhtml+xml");
  if (a.querySelector("parsererror") || b.querySelector("parsererror")) return false;
  const oldBody = a.querySelector("html > body");
  const newBody = b.querySelector("html > body");
  if (!oldBody || !newBody || !oldBody.cloneNode(false).isEqualNode(newBody.cloneNode(false))) return false;
  // Compare everything outside the body, including its position in the document.
  const oldChildren = [...oldBody.childNodes], newChildren = [...newBody.childNodes];
  oldBody.replaceChildren();
  newBody.replaceChildren();
  if (!a.documentElement.isEqualNode(b.documentElement)) return false;
  const last = oldChildren[oldChildren.length - 1];
  if (last?.nodeType === Node.TEXT_NODE && !last.textContent?.trim()) oldChildren.pop();
  if (!oldChildren.length || !oldChildren.every((child, i) => child.isEqualNode(newChildren[i] ?? null))) return false;
  return newChildren.slice(oldChildren.length).some((child) => child.nodeType === Node.ELEMENT_NODE || child.textContent?.trim());
}

async function verifyNewChapters(contents: Awaited<ReturnType<typeof epubContents>>, from: number, signal: AbortSignal) {
  for (const { path } of contents.chapters.slice(from)) {
    signal.throwIfAborted();
    const file = contents.zip.file(path)!;
    if (/\.xhtml$/i.test(path)) {
      const doc = new DOMParser().parseFromString(await file.async("text"), "application/xhtml+xml");
      if (doc.querySelector("parsererror") || !doc.querySelector("body")) throw new Error("新版 EPUB 含有损坏的章节。");
    } else if (!(await file.async("uint8array")).length) {
      throw new Error("新版 EPUB 含有空章节。");
    }
  }
}

async function epubHasAdditions(old: BookRecord, data: ArrayBuffer, signal: AbortSignal): Promise<boolean> {
  if (equalBytes(old.data, data)) return false;
  const previous = await epubContents(old.data);
  const next = await epubContents(data);
  if (next.spineIndex !== previous.spineIndex || next.chapters.length < previous.chapters.length) incompatible();
  const sameFile = async (path: string) => {
    signal.throwIfAborted();
    const a = previous.zip.file(path), b = next.zip.file(path);
    return Boolean(a && b && equalBytes(await a.async("arraybuffer"), await b.async("arraybuffer")));
  };
  let addedWithinChapter = false;
  for (const [index, chapter] of previous.chapters.entries()) {
    const successor = next.chapters[index];
    if (chapter.path !== successor.path || chapter.idref !== successor.idref || chapter.id !== successor.id ||
        chapter.linear !== successor.linear) incompatible();
    if (!await sameFile(chapter.path)) {
      if (index !== previous.chapters.length - 1 || !/\.x?html?$/i.test(chapter.path)) incompatible();
      addedWithinChapter = appendedBody(
        await previous.zip.file(chapter.path)!.async("text"), await next.zip.file(chapter.path)!.async("text"),
      );
      if (!addedWithinChapter) incompatible();
    }
  }
  for (const [path, media] of previous.assets) {
    if (next.assets.get(path) !== media || !await sameFile(path)) incompatible();
  }
  // Repacking unchanged volumes must leave their exact original files on disk.
  if (!addedWithinChapter && next.chapters.length === previous.chapters.length) return false;
  await verifyNewChapters(next, previous.chapters.length, signal);
  return true;
}

function orderedEdition(records: BookRecord[], entry: SerialEntry): BookRecord[] {
  const links = (book: BookRecord) => (book.storeLinks ?? []).filter((link) =>
    link.source === entry.source && link.id === entry.id && link.total === records.length,
  );
  for (const candidate of links(records[0])) {
    const byPart = new Map<number, BookRecord>();
    for (const book of records) {
      const part = links(book).find((link) => link.group === candidate.group)?.part;
      if (part !== undefined && Number.isInteger(part) && part >= 1 && part <= records.length) byPart.set(part, book);
    }
    if (byPart.size === records.length) return Array.from({ length: records.length }, (_, i) => byPart.get(i + 1)!);
  }
  throw new Error("这套书的来源或分卷不完整，请先在书城补齐已下载的卷。");
}

function verifyLegacyEdition(books: BookRecord[], shelf: BookMeta[], groupId?: string) {
  if (books.some((book) => book.storeLinks?.some((link) => link.source === "online" || link.source === "wenku8"))) {
    throw new Error("所选副本已经关联书源，请从原来的追更入口更新。");
  }
  // listBooks also recognizes old generated volumes that predate saved group IDs.
  if (!groupId) {
    if (books.length !== 1 || shelf.find((book) => book.id === books[0].id)?.groupId) incompatible();
    return;
  }
  const members = shelf.filter((book) => book.groupId === groupId).sort((a, b) => (a.volumeIndex ?? 0) - (b.volumeIndex ?? 0));
  if (members.length !== books.length ||
      members.some((book, i) => book.volumeIndex !== i + 1 || book.id !== books[i].id)) incompatible();
  return members[0];
}

export async function applySerialUpdate(
  entry: SerialEntry, bookIds: string[], files: SerialFile[], signal: AbortSignal, revision?: string,
  legacy?: { groupId?: string },
): Promise<{ books: BookMeta[]; changed: boolean }> {
  signal.throwIfAborted();
  if (entry.source !== "online" && entry.source !== "wenku8") throw new Error("该书源不支持追更。");
  if (!files.length || files.some(({ file }) => !file.size || file.size > BOOK_MAX_BYTES)) {
    throw new Error("下载文件为空或超过书库容量限制。");
  }
  const legacyShelf = legacy ? await listBooks() : undefined;
  let old: BookRecord[] = [];
  if (!bookIds.length || new Set(bookIds).size !== bookIds.length) throw new Error("请重新选择需要更新的书。");
  for (const id of bookIds) {
    signal.throwIfAborted();
    const record = await getBook(id);
    if (!record || record.deletedAt) throw new Error("书已从书架上移除，请重新打开书架。");
    old.push(record);
  }
  let shelfGroup: BookMeta | undefined;
  if (legacyShelf) shelfGroup = verifyLegacyEdition(old, legacyShelf, legacy?.groupId);
  else {
    old = orderedEdition(old, entry);
    if (old.length > 1 && !old[0].groupId) shelfGroup = (await listBooks()).find((book) => book.id === old[0].id);
  }
  if (entry.source === "wenku8" && files.length === 1 && !files[0].identity && files[0].file.size > EPUB_SPLIT_BYTES) {
    const parts = await splitOversizedEpub(files[0].file);
    if (parts.length) files = parts.map((part) => ({
      identity: part.identity, file: new File([part.data], part.name, { type: "application/epub+zip" }),
    }));
  }
  if (files.length < old.length || (entry.source === "online" && files.length !== 1)) incompatible();
  const format = entry.source === "online" ? "txt" : "epub";
  const groupId = old[0].groupId ?? shelfGroup?.groupId ?? (files.length > 1 ? files[0].identity?.groupId : undefined);
  const groupTitle = old[0].groupTitle ?? shelfGroup?.groupTitle ?? files[0].identity?.groupTitle ?? entry.title;
  if (files.length > 1 && (!groupId || files.some(({ identity }, i) =>
    !identity || identity.volumeIndex !== i + 1 || identity.groupId !== files[0].identity?.groupId,
  ))) incompatible();
  let changed = false;
  const updates: BookUpdate[] = [];
  for (const [i, { file, identity }] of files.entries()) {
    signal.throwIfAborted();
    const data = await file.arrayBuffer();
    const before = old[i];
    const link: StoreBookLink = {
      source: entry.source, id: entry.id, title: entry.title, part: i + 1, total: files.length,
      ...(groupId ? { group: groupId } : {}), ...(revision ? { revision } : {}),
    };
    const grouping = groupId ? { groupId, groupTitle, volumeIndex: i + 1 } : {};
    if (before) {
      if (before.format !== format || (before.groupId && before.groupId !== groupId)) incompatible();
      const grew = format === "txt"
        ? txtHasAdditions(before, data, entry.latest)
        : await epubHasAdditions(before, data, signal);
      changed ||= grew;
      const otherLinks = (before.storeLinks ?? []).filter((l) => l.source !== entry.source || l.id !== entry.id);
      updates.push({ before, after: {
        ...before, ...grouping, storeLinks: [...otherLinks, link],
        ...(grew ? { data, size: data.byteLength } : {}),
      } });
    } else {
      if (!identity || format !== "epub") incompatible();
      const contents = await epubContents(data);
      await verifyNewChapters(contents, 0, signal);
      const info = await inspectEpub(data, file.name, identity.sourceKey);
      updates.push({ after: {
        ...info, ...grouping, data, sourceKey: identity.sourceKey, fileName: file.name, size: data.byteLength,
        addedAt: Date.now(), lastOpenedAt: 0, storeLinks: [link],
      } });
      changed = true;
    }
  }
  await commitBookUpdates(updates, signal);
  return { changed, books: updates.map(({ after: { data: _data, ...meta } }) => meta) };
}
