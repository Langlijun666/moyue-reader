import { EpubCFI } from "epubjs";
import JSZip from "jszip";
import { applySerialUpdate } from "../../src/lib/serialImport";
import { getBook, listBooks, putBook, trashBook, updateBookMetadata } from "../../src/lib/db";
import { decodeTxt, parseSourceChapters, renderTxtChapter, txtToEpub } from "../../src/lib/txt";
import { indexStoreBooks } from "../../src/lib/storeCatalog";

const main = { id: "44", source: "online", title: "山记" };
const novel = { id: "22", source: "wenku8", title: "岛记" };
const file = (data, name) => ({ file: new File([data], name) });
const signal = () => new AbortController().signal;
const encoding = new TextEncoder();
const rejected = (promise) => promise.then(() => false, (error) => error.message);

function stored(id, entry, data, part = 1, total = 1) {
  const txt = entry.source === "online";
  return {
    id, title: entry.title, format: txt ? "txt" : "epub", author: "甲",
    data, size: data.byteLength, lastOpenedAt: 42, addedAt: 1, fileName: txt ? "山记.txt" : "卷.epub",
    ...(txt ? {} : { groupId: "original", groupTitle: "岛记", volumeIndex: part }),
    storeLinks: [{ source: entry.source, id: entry.id, part, total, group: txt ? undefined : "original" }],
  };
}

export async function serialLegacyRegression(prepareLegacy, makeNewPart) {
  await prepareLegacy();
  const oldIds = ["legacy-01", "legacy-02"];
  const first = await getBook(oldIds[0]);
  const second = await getBook(oldIds[1]);
  const originalGroup = (await listBooks()).find(({ id }) => id === first.id).groupId;
  const wrap = (data, index) => ({ ...file(data, "volume.epub"), identity: {
    groupId: "repacked", sourceKey: "appended-" + index, groupTitle: "旧版测试小说", volumeIndex: index,
  } });
  const fresh = await makeNewPart();
  const files = [wrap(first.data, 1), wrap(second.data, 2), wrap(fresh, 3)];
  const legacy = { groupId: originalGroup };
  const forcedPartial = await rejected(applySerialUpdate(novel, oldIds.slice(0, 1), files, signal(), undefined, legacy));
  const rejectedDifferent = await rejected(applySerialUpdate(novel, oldIds, [wrap(fresh, 1), ...files.slice(1)], signal(), "stale", legacy));
  const stillUnlinked = !(await getBook(oldIds[0])).storeLinks;
  const update = await applySerialUpdate(novel, oldIds, files, signal(), undefined, legacy);
  const linked = (await getBook(oldIds[1])).storeLinks[0];
  const rejectedRelink = await rejected(applySerialUpdate({ ...novel, id: "other" }, update.books.map(({ id }) => id),
    files, signal(), "other", legacy));

  const old = "第一章 海\n\n潮声。";
  const text = stored("unlinked", main, encoding.encode(old).buffer);
  delete text.storeLinks;
  await putBook(text);
  const wrongTxt = await rejected(applySerialUpdate(main, [text.id], [file("第一章 海\n\n别的书。", "山记.txt")], signal(), "1", {}));
  const payload = file(old + "\n\n第二章 岛\n\n晨光。", "山记.txt");
  const getData = payload.file.arrayBuffer.bind(payload.file);
  payload.file.arrayBuffer = async () => { await trashBook(text.id); return getData(); };
  const conflict = await rejected(applySerialUpdate(main, [text.id], [payload], signal(), "1", {}));
  const trashed = await getBook(text.id);
  return {
    forcedPartial: Boolean(forcedPartial), rejectedDifferent: Boolean(rejectedDifferent), stillUnlinked,
    preserved: update.books.map(({ groupId }) => groupId), originalGroup,
    oldIds: update.books.slice(0, 2).map(({ id }) => id),
    sourceTitle: linked.title, hasRevision: "revision" in linked, rejectedRelink: Boolean(rejectedRelink),
    wrongTxt: Boolean(wrongTxt), conflict: /书架记录已改变/.test(conflict),
    trashKept: Boolean(trashed.deletedAt) && decodeTxt(trashed.data) === old && !trashed.storeLinks,
  };
}

export async function serialImportRegression() {
  const text = "第一章 潮落\n\n岸上有一棵榕树。";
  const later = text + "\n\n第二章 潮生\n\n夜里起了风。";
  await putBook(stored("txt-old", main, encoding.encode(text).buffer));
  const actual = (data) => new DOMParser().parseFromString(
    renderTxtChapter(parseSourceChapters(decodeTxt(data), main.title)[0]), "application/xhtml+xml",
  );
  const before = actual((await getBook("txt-old")).data);
  const range = before.createRange();
  const line = before.querySelector("p").firstChild;
  range.setStart(line, 3);
  range.setEnd(line, 6);
  const cfi = new EpubCFI(range, "/6/2[chapter-1]").toString();
  const txtFiles = [file(later, "山记.txt")];
  const stale = await rejected(applySerialUpdate({ ...main, latest: "第三章　夜潮" }, ["txt-old"], txtFiles, signal(), "future"));
  const txt = await applySerialUpdate({ ...main, latest: "第二章：潮生" }, ["txt-old"], txtFiles, signal(), "2");
  const updated = await getBook("txt-old");
  const moved = await rejected(applySerialUpdate(main, ["txt-old"], [file(later.replace("榕树", "大树"), "山记.txt")], signal(), "3"));
  const asEpub = (text, title) => txtToEpub(text, title, "甲", "demo");
  const a = await asEpub(text, "卷一"), b = await asEpub(text, "卷二");
  const b2 = await asEpub(later, "卷二");
  await putBook(stored("kept-one", novel, a, 1, 2));
  await putBook(stored("kept-two", novel, b, 2, 2));
  const parts = await Promise.all([asEpub(text, "卷一"), b2, asEpub("第三章 新的岛\n\n上岛。", "卷三")]);
  const files = parts.map((bytes, i) => ({
    ...file(bytes, "volume.epub"),
    identity: { groupId: "new-hash", sourceKey: "new-" + i, groupTitle: "岛记", volumeIndex: i + 1 },
  }));
  const ids = ["kept-two", "kept-one"];

  // Force a real transaction abort after the last insert, once the existing
  // volumes have been written. Neither their bytes nor revisions may change.
  const add = IDBObjectStore.prototype.add;
  IDBObjectStore.prototype.add = function (value, ...rest) {
    const request = add.call(this, value, ...rest);
    if (this.name === "books" && value.id === "new-2") {
      request.addEventListener("success", () => this.transaction.abort());
    }
    return request;
  };
  try { await rejected(applySerialUpdate(novel, ids, files, signal(), "new")); }
  finally { IDBObjectStore.prototype.add = add; }
  const rollback = !await getBook("new-2") && (await getBook("kept-two")).size === b.byteLength &&
    !(await getBook("kept-one")).storeLinks[0].revision;
  const epub = await applySerialUpdate(novel, ids, files, signal(), "new");
  const status = indexStoreBooks(await listBooks()).get("wenku8:22");
  const put = IDBObjectStore.prototype.put;
  let repeatWrites = 0;
  IDBObjectStore.prototype.put = function (...args) {
    if (this.name === "books") repeatWrites++;
    return put.apply(this, args);
  };
  let repeat;
  try { repeat = await applySerialUpdate(novel, status.ids, files, signal(), "new"); }
  finally { IDBObjectStore.prototype.put = put; }
  const zip = await JSZip.loadAsync(a);
  zip.file("OEBPS/style.css", "body { display: none }");
  const alteredAsset = { ...files[0], ...file(await zip.generateAsync({ type: "arraybuffer" }), "volume.epub") };
  const assetRefused = await rejected(applySerialUpdate(novel, status.ids, [alteredAsset, ...files.slice(1)], signal(), "rewrite"));
  const revised = [...files];
  revised[0] = { ...files[0], ...file(await asEpub("第一章 新正文\n\n被替换的前章。", "卷一"), "volume.epub") };
  const epubRefused = await rejected(applySerialUpdate(novel, status.ids, revised, signal(), "rewrite"));
  const renamed = await updateBookMetadata("kept-two", { series: "系列" });
  const savedOriginal = (await getBook("kept-one")).size === a.byteLength;
  const priorRevision = (await getBook("kept-one")).storeLinks[0].revision;
  const appendedPage = { ...files[0], ...file(await asEpub(text + "\n\n春水初涨。", "卷一"), "volume.epub") };
  const withinChapter = await applySerialUpdate(novel, status.ids, [appendedPage, ...files.slice(1)], signal(), "expanded");
  return {
    stale: /尚未包含最新章节/.test(stale), textGrew: txt.changed,
    sameQuote: new EpubCFI(cfi).toRange(actual(updated.data)).toString() === range.toString(),
    oldTextKept: Boolean(moved) && decodeTxt((await getBook("txt-old")).data) === later,
    rollback, epubGrew: epub.changed, editions: [status.imported, status.total],
    originalGroup: epub.books.every((book) => book.groupId === "original" && book.storeLinks[0].revision === "new"),
    ids: epub.books.map((book) => book.id), unchangedBytes: savedOriginal,
    metadataPreserved: renamed?.lastOpenedAt === 42 && renamed?.size === b2.byteLength,
    repeatChanged: repeat.changed, repeatWrites, addedParagraph: withinChapter.changed, assetRefused: Boolean(assetRefused),
    epubRewriteRefused: Boolean(epubRefused) && priorRevision === "new",
  };
}
