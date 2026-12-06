import { createElement } from "react";
import { serialImportRegression, serialLegacyRegression } from "./serialImport.mjs";
import { createRoot } from "react-dom/client";
import JSZip from "jszip";
import { EpubCFI } from "epubjs";
import * as db from "../../src/lib/db";
import { applyBackup, createBackupBase64, readBackupFile } from "../../src/lib/backup";
import { splitOversizedEpub } from "../../src/lib/epubSplit";
import { findDerivedBook } from "../../src/lib/derivedBook";
import { inspectEpub } from "../../src/lib/epub";
import { parseSourceChapters, renderTxtChapter } from "../../src/lib/txt";
import { createTxtAnchorResolver } from "../../src/lib/txtAnchors";
import { DEFAULT_SETTINGS, PINNED_BOOKS_KEY, PROGRESS_KEY } from "../../src/lib/storage";
import { NeuralChunks } from "../../src/lib/neuralChunks";
import { inspectPdf, openPdf } from "../../src/lib/pdf";
import { PdfReader } from "../../src/components/PdfReader";
import { useSerialFollows } from "../../src/lib/useSerialFollows";
import { serialEntryForBook } from "../../src/lib/serialSources";

const bytes = () => new Uint8Array([1, 2, 3]).buffer;
const record = (id) => ({ id, title: id, author: "Fixture", fileName: id + ".epub", format: "epub", size: 3,
  data: bytes(), addedAt: 1, lastOpenedAt: 1 });

async function transactionRollback() {
  const write = IDBObjectStore.prototype.put;
  let sawSuccess = false;
  const sentinel = "abort-after-success";
  IDBObjectStore.prototype.put = function (value, ...rest) {
    const request = write.call(this, value, ...rest);
    if (this.name === "books" && value.id === sentinel) request.addEventListener("success", () => {
      sawSuccess = true;
      this.transaction.abort();
    });
    return request;
  };
  try {
    const rejected = await db.putBook(record(sentinel)).then(() => false, () => true);
    return [sawSuccess, rejected, Boolean(await db.getBook(sentinel))];
  } finally {
    IDBObjectStore.prototype.put = write;
  }
}

async function backupRollback() {
  const before = JSON.stringify({ keep: { cfi: "old", chapter: "original", percent: 0.3, updatedAt: 1 } });
  localStorage.setItem(PROGRESS_KEY, before);
  localStorage.setItem(PINNED_BOOKS_KEY, '["local-pin"]');
  const backup = {
    manifest: {
      progress: { keep: { cfi: "new", chapter: "replacement", percent: 0.6, updatedAt: 2 } },
      categories: { categories: [], assignments: {} },
      pinnedBookIds: ["first"],
    },
    records: [record("first"), record("second")],
    fonts: [{ id: "font", name: "fixture", data: bytes(), createdAt: 2 }], backgrounds: [],
  };
  const write = IDBObjectStore.prototype.put;
  let sawFirst = false;
  IDBObjectStore.prototype.put = function (value, ...rest) {
    const request = write.call(this, value, ...rest);
    if (this.name === "books" && value.id === "first") request.addEventListener("success", () => { sawFirst = true; });
    if (this.name === "books" && value.id === "second") request.addEventListener("success", () => this.transaction.abort());
    return request;
  };
  let rejected;
  try {
    rejected = await applyBackup(backup).then(() => false, () => true);
  } finally {
    IDBObjectStore.prototype.put = write;
  }
  const failed = [sawFirst, rejected, localStorage.getItem(PROGRESS_KEY) === before,
    Boolean(await db.getBook("first")), (await db.listFonts()).length, Boolean(await db.getPendingRestore()),
    localStorage.getItem(PINNED_BOOKS_KEY) === '["local-pin"]'];
  await applyBackup(backup);
  const books = await db.listBooks();
  const archive = await createBackupBase64(books, {}, backup.manifest.categories, DEFAULT_SETTINGS, "fixture");
  const data = Uint8Array.from(atob(archive), (character) => character.charCodeAt(0));
  const exported = await readBackupFile(new File([data], "fixture.zip"));
  return { failed, books: books.length, fonts: (await db.listFonts()).length,
    progress: JSON.parse(localStorage.getItem(PROGRESS_KEY)).keep.cfi,
    pins: JSON.parse(localStorage.getItem(PINNED_BOOKS_KEY)), exportedPins: exported.manifest.pinnedBookIds };
}

async function prepareInterruptedRestore() {
  await db.beginRestore({ [PROGRESS_KEY]: '{"before":"original"}' });
  localStorage.setItem(PROGRESS_KEY, '{"after":"partial"}');
}

async function writeLegacyParts(title, fileBase, parts) {
  const records = [];
  for (const { id, index, stamp, genuine = true } of parts) {
    const number = String(index).padStart(2, "0");
    const label = `${title} 卷${number} · 第${number}卷序章`;
    const zip = new JSZip();
    zip.file("mimetype", "application/epub+zip");
    zip.file("META-INF/container.xml", '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
    const identifier = genuine ? `moyue-auto-${index - 1}` : `ordinary-book-${index}`;
    zip.file("EPUB/content.opf", `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${identifier}</dc:identifier><dc:title>${label}</dc:title><dc:language>zh-CN</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c0" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c0"/></spine></package>`);
    zip.file("EPUB/nav.xhtml", '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">序章</a></li></ol></nav></body></html>');
    zip.file("EPUB/chapter.xhtml", '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>序章</title></head><body><h1>序章</h1><p>旧分卷正文。</p></body></html>');
    const data = await zip.generateAsync({ type: "arraybuffer" });
    records.push({ ...record(id), title: label, author: `${fileBase}-卷${number}`,
      fileName: `${fileBase}-卷${number}.epub`, addedAt: stamp, size: data.byteLength, data });
  }
  await db.putBooks(records);
}

async function prepareLegacyVolumes() {
  await writeLegacyParts("旧版测试小说", "旧版测试小说", [
    { id: "legacy-01", index: 1, stamp: 1000 },
    { id: "legacy-02", index: 2, stamp: 1050 },
    { id: "ordinary-03", index: 3, stamp: 1060, genuine: false },
  ]);
  const progress = { cfi: "epubcfi(/6/2[c0]!/4/2/1:0)", chapter: "原有位置", percent: 0.3, updatedAt: 2 };
  localStorage.setItem(PROGRESS_KEY, JSON.stringify({ "legacy-02": progress }));
  return progress;
}

async function legacyBatches() {
  await writeLegacyParts("同名旧书", "相同来源文件名", [
    { id: "batch-a-1", index: 1, stamp: 1000 },
    { id: "batch-a-2", index: 2, stamp: 1100 },
    { id: "batch-b-1", index: 1, stamp: 200_000 },
    { id: "batch-b-2", index: 2, stamp: 200_100 },
    { id: "ambiguous-first", index: 1, stamp: 400_000 },
    { id: "ambiguous-duplicate", index: 1, stamp: 400_100 },
    { id: "ambiguous-second", index: 2, stamp: 400_200 },
  ]);
  return Object.fromEntries((await db.listBooks()).map(({ id, groupId }) => [id, groupId ?? null]));
}

async function epubFixture({ sparse = false, anchored = false } = {}) {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip");
  zip.file("META-INF/container.xml", '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="Book/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  const chapters = ["one", "two", "three"];
  const items = chapters.map((chapter) => `<item id="${chapter}" href="text/${chapter}.xhtml" media-type="application/xhtml+xml"/>`);
  const refs = chapters.map((chapter) => `<itemref idref="${chapter}"/>`);
  zip.file("Book/book.opf", `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">regression</dc:identifier><dc:title>Fixture</dc:title><dc:creator>Fixture</dc:creator><dc:language>en</dc:language></metadata><manifest>${items.join("")}<item id="nav" href="nav/toc.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine>${refs.join("")}</spine></package>`);
  const xhtml = (content, links = "") => `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Fixture</title>${links}</head><body>${content}</body></html>`;
  const entries = chapters.filter((chapter) => !sparse || chapter !== "one").map((chapter) =>
    `<li><a href="../text/${chapter}.xhtml${anchored ? "#start" : ""}">${chapter === "two" ? "插图" : chapter}</a></li>`);
  zip.file("Book/nav/toc.xhtml", xhtml(`<nav><ol>${entries.join("")}</ol></nav>`));
  for (const chapter of chapters) {
    zip.file(`Book/text/${chapter}.xhtml`, xhtml(`<p id="start">${chapter}: ${"Chapter fixture. ".repeat(2000)}</p>`, '<link rel="stylesheet" href="../styles/main.css"/>'));
  }
  zip.file("Book/styles/main.css", '@import "child.css";');
  zip.file("Book/styles/child.css", 'body { background: url("../img/pixel.png"); }');
  zip.file("Book/img/pixel.png", new Uint8Array([1, 2, 3]));
  return new File([await zip.generateAsync({ type: "arraybuffer" })], "fixture.epub");
}

async function splitIdentity() {
  const original = await epubFixture();
  const first = await splitOversizedEpub(original, 1);
  const recomputed = await splitOversizedEpub(original, 1);
  const content = [];
  for (const volume of first) {
    const zip = await JSZip.loadAsync(volume.data);
    content.push({
      chapters: zip.file(/^EPUB\/text\/.*\.xhtml$/).map(({ name }) => name.split("/").at(-1)),
      includesResources: ["styles/main.css", "styles/child.css", "img/pixel.png"].every((path) => zip.file("EPUB/" + path)),
    });
  }
  const volume = first[0];
  if (!volume || !recomputed[0]) throw new Error("Valid EPUB did not produce a volume");
  const info = await inspectEpub(volume.data, volume.name, volume.identity.sourceKey);
  await db.putBook({ ...record("legacy-id"), ...info, id: "legacy-id", sourceKey: undefined, data: volume.data });
  const matched = await findDerivedBook(await db.listBooks(), volume.identity.sourceKey, info, recomputed[0].data, volume.identity);
  const sparse = await splitOversizedEpub(await epubFixture({ sparse: true }), 1);
  const anchored = await splitOversizedEpub(await epubFixture({ anchored: true }), 1);
  return { content, rejectedSparse: sparse.length === 0, keptAnchored: anchored.length === 0, matched: matched?.id,
    stable: JSON.stringify(first.map((v) => v.identity)) === JSON.stringify(recomputed.map((v) => v.identity)) };
}

function txtAnchor() {
  const text = "样书\n来源：文件元数据\n卷一\n起始段\n外传\n其他段\n第一章\n来源：正文中的提示\n需要保存的位置和文字。";
  const old = parseSourceChapters(text, "样书", 1);
  const before = old.findIndex(({ paragraphs }) => paragraphs.some(({ text }) => text.startsWith("需要保存")));
  const parse = (chapter) => new DOMParser().parseFromString(renderTxtChapter(chapter), "application/xhtml+xml");
  const priorDoc = parse(old[before]);
  const ranged = [...priorDoc.querySelectorAll("p")].find((p) => p.textContent.startsWith("需要保存")).firstChild;
  const range = priorDoc.createRange();
  range.setStart(ranged, 2);
  range.setEnd(ranged, 6);
  const quote = range.toString();
  const cfi = new EpubCFI(range, `/6/${2 * (before + 1)}[chapter-${before + 1}]`).toString();
  const resolved = createTxtAnchorResolver(text, "样书")({ cfi, text: quote, chapter: old[before].title, createdAt: 1 });
  const modern = parseSourceChapters(text, "样书");
  const destination = new EpubCFI(resolved.cfi);
  const nextChapter = modern[destination.spinePos];
  return { quote, moved: resolved.cfi !== cfi, newQuote: destination.toRange(parse(nextChapter)).toString(),
    preservedSource: nextChapter.paragraphs.some(({ text }) => text === "来源：正文中的提示") };
}

async function neuralSessions() {
  const calls = [];
  let finishOld;
  const chunks = new NeuralChunks((text, speed) => {
    calls.push([text, speed]);
    if (text === "old") return new Promise((resolve) => { finishOld = resolve; });
    return Promise.resolve(`${text}-${speed}.wav`);
  });
  const old = chunks.get(0, "old", 1);
  await Promise.resolve();
  const outdated = chunks.get(1, "obsolete prefetch", 1).catch(() => "cancelled");
  chunks.reset();
  const next = chunks.get(0, "new", 1);
  const duplicate = chunks.get(0, "new", 1);
  finishOld("old.wav");
  return { old: await old, outdated: await outdated, next: await next, duplicate: next === duplicate,
    faster: await chunks.get(0, "new", 1.5), calls };
}

function twoPagePdf() {
  const list = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 120] /Contents 5 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 240] /Contents 5 0 R >>',
    '<< /Length 20 >>\nstream\n0 0 20 20 re 0 g f\n\nendstream',
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f \n"];
  for (const [index, object] of list.entries()) {
    offsets.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n${offsets.join("")}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf).buffer;
}

async function mountDelayedPdf(holdDrawing = false) {
  const data = twoPagePdf();
  const sample = openPdf(data);
  const taskPrototype = Object.getPrototypeOf(sample);
  const documentPrototype = Object.getPrototypeOf(await sample.promise);
  await sample.destroy();
  let destroyed = 0;
  const destroy = taskPrototype.destroy;
  taskPrototype.destroy = function (...args) { destroyed += 1; return destroy.apply(this, args); };
  await inspectPdf(data, "fixture.pdf");
  await inspectPdf(bytes(), "broken.pdf").catch(() => {});
  const getPage = documentPrototype.getPage;
  let releaseFirst;
  let deliveredFirst = false;
  documentPrototype.getPage = async function (page) {
    if (!holdDrawing && page === 1) await new Promise((resolve) => { releaseFirst = resolve; });
    const result = await getPage.call(this, page);
    if (page === 1) deliveredFirst = true;
    if (holdDrawing && page === 2) {
      const render = result.render.bind(result);
      result.render = (options) => {
        let cancelled = false;
        let task;
        const gate = new Promise((resolve) => { releaseFirst = resolve; });
        return {
          promise: gate.then(() => {
            if (cancelled) return;
            task = render(options);
            return task.promise;
          }),
          cancel() {
            cancelled = true;
            task?.cancel();
            releaseFirst();
          },
        };
      };
    }
    return result;
  };
  const progress = [];
  const root = createRoot(document.querySelector("#reader"));
  root.render(createElement(PdfReader, { data, meta: { title: "PDF test", size: data.byteLength },
    onBack: () => {}, onProgress: ({ cfi }) => progress.push(cfi) }));
  return { release: () => releaseFirst(), waiting: () => Boolean(releaseFirst),
    delivered: () => deliveredFirst,
    progress: () => [...progress], destroy: () => root.unmount(), destroyed: () => destroyed };
}

function mountSerialShelf(revision) {
  const link = { source: "wenku8", id: "17", part: 1, total: 1, revision, title: "原书名" };
  const book = { ...record("serial-old"), title: "自定义书名", storeLinks: [link] };
  const books = [book];
  function Shelf() {
    window.serial = useSerialFollows(books, true);
    return null;
  }
  const root = createRoot(document.querySelector("#reader"));
  root.render(createElement(Shelf));
  window.serialEntry = serialEntryForBook(book, link);
}

window.regressions = {
  mountSerialShelf,
  serialImportRegression,
  serialLegacyRegression: () => serialLegacyRegression(prepareLegacyVolumes, async () => (await epubFixture()).arrayBuffer()),
  transactionRollback, backupRollback, prepareInterruptedRestore,
  prepareLegacyVolumes, legacyBatches,
  splitIdentity, txtAnchor, neuralSessions, mountDelayedPdf,
};
