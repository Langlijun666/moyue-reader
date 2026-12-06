import JSZip from "jszip";
import { mockStore } from "./store.mjs";

function mockSerialVolumes() {
  const tauri = window.__TAURI_INTERNALS__;
  const invoke = tauri.invoke;
  const revision = () => Number(localStorage.getItem("fixture.serialRevision") || 1);
  window.serialSearches = 0;
  tauri.invoke = async (command, args) => {
    if (command === "fetch_store_page" && args.url.includes("opds.wol.moe")) {
      if (args.url.includes("search.opds")) window.serialSearches++;
      return `<feed><title>最近更新</title><entry>
        <id>urn:wenku8articleid:10</id><title>连载样书</title><author><name>作者甲</name></author>
        <updated>2026-01-0${revision()}T00:00:00Z</updated>
        <link rel="acquisition" href="epub/10.epub"/></entry></feed>`;
    }
    if (command === "download_store_epub") {
      window.storeJobs.starts.push(args.jobId);
      return `/mock-files/${args.jobId}/book.epub`;
    }
    if (command === "split_downloaded_epub") {
      // The native splitter derives its group and part keys from the original
      // archive. Even the existing parts get new keys when the source grows.
      const groupId = "fixture-split-" + revision();
      return Array.from({ length: revision() === 1 ? 2 : 3 }, (_, index) => ({
        name: `连载样书 卷0${index + 1}.epub`,
        path: `/mock-files/${args.jobId}/${index + 1}.epub`,
        identity: { groupId, groupTitle: "连载样书", sourceKey: `${groupId}-${index + 1}`, volumeIndex: index + 1 },
      }));
    }
    return invoke(command, args);
  };
}

export const serialVolumeTransport = `(${mockStore})(); (${mockSerialVolumes})();`;

export async function serialVolumeFile(number, title = `连载样书 卷0${number}`) {
  const chapter = `chapter${number}`;
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip");
  zip.file("META-INF/container.xml", `<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
    <rootfiles><rootfile full-path="EPUB/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  zip.file("EPUB/content.opf", `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">moyue-auto-${number}</dc:identifier>
    <dc:title>${title}</dc:title><dc:creator>作者甲</dc:creator><dc:language>zh</dc:language></metadata>
    <manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="${chapter}" href="${chapter}.xhtml" media-type="application/xhtml+xml"/></manifest>
    <spine><itemref idref="${chapter}"/></spine></package>`);
  zip.file("EPUB/nav.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
    <head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="${chapter}.xhtml">章节${number}</a></li></ol></nav></body></html>`);
  zip.file(`EPUB/${chapter}.xhtml`, `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>章节${number}</title></head>
    <body><h1>章节${number}</h1><p>这是第${number}卷的正文。</p></body></html>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

export async function storedSerialVolumes() {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open("moyue-library");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    const books = await new Promise((resolve, reject) => {
      const read = db.transaction("books").objectStore("books").getAll();
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    });
    return Promise.all(books.sort((a, b) => a.volumeIndex - b.volumeIndex).map(async (book) => ({
      id: book.id, groupId: book.groupId, part: book.volumeIndex,
      sha256: Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", book.data))),
    })));
  } finally {
    db.close();
  }
}
