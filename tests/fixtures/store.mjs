// Browser-only Tauri transport for the store scenario. The application still
// performs its real download orchestration, EPUB parsing and IndexedDB writes.
export function mockStore() {
  const callbacks = new Map();
  const listeners = new Map();
  const pending = new Map();
  let next = 0;
  const starts = [], cancelled = [], finished = [];
  const searches = [];
  const txtSegments = [];
  const epubUrls = [];
  window.storeJobs = {
    starts, cancelled, finished, searches, txtSegments, epubUrls,
    offlineSearch: false,
    stableVolumes: false,
    gutenbergMaintenance: false,
    gutendexUnavailable: false,
    gutenbergEpubUnavailable: false,
    emit(jobId, downloaded) {
      for (const { event, handler } of listeners.values()) {
        if (event === "store-download-progress") callbacks.get(handler)?.({ payload: { jobId, downloaded, total: 100 } });
      }
    },
    complete(id) { pending.get(id).resolve(`/mock-files/${id}/a.epub`); },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener(_event, id) { listeners.delete(id); } };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback(callback) { const id = ++next; callbacks.set(id, callback); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(file) { return file; },
    async invoke(command, args = {}) {
      switch (command) {
        case "plugin:event|listen": {
          const id = ++next;
          listeners.set(id, args);
          return id;
        }
        case "fetch_store_page":
          if (args.url.includes("gutendex.com/books/")) {
            if (window.storeJobs.gutendexUnavailable) throw "书城请求失败：HTTP 503";
            return JSON.stringify({ results: [{
              id: 11,
              title: "Alice's Adventures in Wonderland",
              authors: [{ name: "Carroll, Lewis" }],
              copyright: false,
              formats: {
                "application/epub+zip": "https://www.gutenberg.org/ebooks/11.epub3.images",
                "image/jpeg": "https://www.gutenberg.org/cache/epub/11/pg11.cover.medium.jpg",
              },
            }] });
          }
          if (args.url.includes("gutenberg.org/") && window.storeJobs.gutenbergMaintenance) {
            throw "书城请求失败：HTTP 503";
          }
          if (args.url.includes("sudugu.cc/42/txt.html")) {
            return '<a href="/packdown.php?id=42&amp;start=1&amp;end=1">TXT</a>';
          }
          if (args.url.includes("sudugu.cc") && args.url.includes("search.php")) {
            searches.push("online");
            if (window.storeJobs.offlineSearch) throw "书源暂时无法连接";
            return '<div class="content"><div class="item"><h3><a href="/42/">Wenku Fixture</a></h3><ul><li>作者：同名作品</li></ul></div></div>';
          }
          if (args.url.includes("opds.wol.moe")) {
            if (args.url.includes("search.opds")) searches.push("wenku8");
            return '<feed><title>Fixture feed</title><entry><id>urn:wenku8articleid:10</id><title>Wenku Fixture</title><author><name>Author</name></author><link rel="acquisition" href="epub/test.epub" /></entry></feed>';
          }
          if (args.url.includes("search.opds")) {
            searches.push("gutenberg");
            return '<feed><entry><id>G1</id><title>Gutenberg Fixture</title><author><name>Author</name></author><link type="application/atom+xml" href="/ebooks/1.opds" /></entry></feed>';
          }
          if (args.url.includes("gutenberg.org")) {
            return '<entry><link type="application/epub+zip" href="/ebooks/1.epub3.images" /></entry>';
          }
          return "<!doctype html><title>Fixture</title>";
        case "fetch_store_segment":
          txtSegments.push(args.url);
          return "Rml4dHVyZSBzdG9yeSB0ZXh0";
        case "download_store_epub":
          epubUrls.push(args.url);
          if (args.url.includes("gutenberg.org/") &&
              (window.storeJobs.gutenbergMaintenance || window.storeJobs.gutenbergEpubUnavailable)) {
            throw "书城请求失败：HTTP 503";
          }
          starts.push(args.jobId);
          return new Promise((resolve, reject) => pending.set(args.jobId, { resolve, reject }));
        case "cancel_store_download":
          cancelled.push(args.jobId);
          pending.get(args.jobId)?.reject("下载已取消");
          return null;
        case "finish_store_download":
          finished.push(args.jobId);
          pending.delete(args.jobId);
          return null;
        case "split_downloaded_epub":
          return ["a", "b"].map((letter, index) => ({
            name: `${letter}.epub`,
            path: `/mock-files/${args.jobId}/${letter}.epub`,
            identity: window.storeJobs.stableVolumes ? {
              sourceKey: `fixture-book-${index + 1}`, groupId: "fixture-group",
              groupTitle: "Wenku Fixture", volumeIndex: index + 1,
            } : undefined,
          }));
        default:
          return null;
      }
    },
  };
}
