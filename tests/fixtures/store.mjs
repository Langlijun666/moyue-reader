// Browser-only Tauri transport for the store scenario. The application still
// performs its real download orchestration, EPUB parsing and IndexedDB writes.
export function mockStore() {
  const callbacks = new Map();
  const listeners = new Map();
  const pending = new Map();
  let next = 0;
  const starts = [], cancelled = [], finished = [];
  window.storeJobs = {
    starts, cancelled, finished,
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
          if (args.url.includes("opds.wol.moe")) {
            return '<feed><title>Fixture feed</title><entry><id>urn:wenku8articleid:10</id><title>Wenku Fixture</title><author><name>Author</name></author><link rel="acquisition" href="epub/test.epub" /></entry></feed>';
          }
          if (args.url.includes("search.opds")) {
            return '<feed><entry><id>G1</id><title>Gutenberg Fixture</title><author><name>Author</name></author><link type="application/atom+xml" href="/ebooks/1.opds" /></entry></feed>';
          }
          if (args.url.includes("gutenberg.org")) {
            return '<entry><link type="application/epub+zip" href="/ebooks/1.epub3.images" /></entry>';
          }
          return "<!doctype html><title>Fixture</title>";
        case "download_store_epub":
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
          return ["a", "b"].map((letter) => ({ name: `${letter}.epub`, path: `/mock-files/${args.jobId}/${letter}.epub` }));
        default:
          return null;
      }
    },
  };
}
