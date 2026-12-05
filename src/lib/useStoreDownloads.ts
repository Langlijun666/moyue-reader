import { useEffect, useRef, useState } from "react";
import type { StoreSource, VolumeIdentity } from "../types";
import { gutenbergDownloadUrls, type GutenbergBook } from "./gutenbergStore";
import { downloadStoreBook, loadBookDetail } from "./onlineStore";
import { storeKey, type StoreEntry } from "./storeCatalog";
import { serialRevision, type SerialEntry } from "./serialSources";
import { hasSerialChapter } from "./serialImport";
import {
  downloadEpub, ensureDownloadActive, importResultLabel, readDownloadedBook,
  type DownloadedBook, type EpubDownload, type StoreImportProps,
} from "./storeDownloads";

export interface StoreDownloadJob {
  entry: StoreEntry;
  phase: "active" | "partial" | "failed" | "done" | "cancelled";
  label: string;
  error?: string;
  serialAction?: "link" | "update";
}

interface SerialUpdate {
  action: "link" | "update";
  resolve: () => Promise<SerialEntry>;
  apply: (entry: SerialEntry, files: { file: File; identity?: VolumeIdentity }[], signal: AbortSignal) =>
    Promise<{ bookId: string; changed: boolean }>;
}

interface PendingVolumes {
  source: StoreSource;
  files: { file: DownloadedBook; part: number }[];
  total: number;
  finish: () => Promise<void>;
}

function message(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message || fallback;
  return typeof error === "string" && error.trim() ? error : fallback;
}

async function downloadGutenberg(
  book: GutenbergBook, signal: AbortSignal, onProgress: (done: number, total: number) => void,
): Promise<EpubDownload> {
  let failure: unknown;
  for (const url of gutenbergDownloadUrls(book)) {
    // Keep the usual cancel and temporary file cleanup behavior for each attempt.
    try {
      return await downloadEpub(url, book.title, false, signal, onProgress);
    } catch (error) {
      ensureDownloadActive(signal);
      failure = error;
    }
  }
  throw failure;
}

export function useStoreDownloads(onImport: StoreImportProps["onImport"]) {
  const [jobs, setJobs] = useState<StoreDownloadJob[]>([]);
  const active = useRef(new Map<StoreSource, { key: string; controller: AbortController }>());
  const pending = useRef(new Map<string, PendingVolumes>());

  useEffect(() => () => {
    for (const { controller } of active.current.values()) controller.abort();
    for (const item of pending.current.values()) void item.finish();
    pending.current.clear();
  }, []);

  const start = async (entry: StoreEntry, update?: SerialUpdate): Promise<string | undefined> => {
    const { source, id } = entry;
    if (active.current.has(source)) return;
    const key = storeKey(entry);
    const controller = new AbortController();
    const signal = controller.signal;
    active.current.set(source, { key, controller });
    let checkpoint = pending.current.get(key);
    pending.current.delete(key);
    const publish = (phase: StoreDownloadJob["phase"], label: string, error?: string, starting = false) => {
      const job = { entry, phase, label, error, serialAction: update?.action };
      setJobs((previous) => {
        const index = previous.findIndex((item) => storeKey(item.entry) === key);
        if (starting || index === -1) return [job, ...previous.filter((_, i) => i !== index)];
        const current = previous[index];
        if (current.phase === phase && current.label === label && current.error === error) return previous;
        return previous.map((item, i) => i === index ? job : item);
      });
    };
    const progress = (label: string) => {
      if (!signal.aborted) publish("active", label);
    };
    publish("active", checkpoint ? "正在重试未入库文件…" : "正在准备下载…", undefined, true);
    let added = 0;
    let skipped = 0;
    let first: string | undefined;
    let outcome: Omit<StoreDownloadJob, "entry"> | undefined;

    try {
      if (update) {
        // Updates use a fresh source and commit the complete edition together.
        // A retained partial first download only contains its missing volumes.
        await checkpoint?.finish();
        checkpoint = undefined;
        progress("正在核对书源版本…");
        const remote = await update.resolve();
        ensureDownloadActive(signal);
        if (storeKey(remote) !== key) throw new Error("书源返回了其他书籍，请重新检查更新。");
        const files: { file: File; identity?: VolumeIdentity }[] = [];
        if (remote.source === "online") {
          const file = await downloadStoreBook(remote, (done, total) => progress(`正在下载 ${done}/${total} 段…`), signal);
          files.push({ file });
        } else {
          const task = await downloadEpub(remote.epubUrl, remote.title, true, signal,
            (done, total) => progress(total ? `正在下载 ${Math.round(done / total * 100)}%` : "正在下载新版 EPUB…"));
          try {
            for (const part of task.sources) {
              ensureDownloadActive(signal);
              const file = await readDownloadedBook(part, signal);
              files.push({ file, identity: part.identity });
            }
          } finally {
            await task.finish();
          }
        }
        ensureDownloadActive(signal);
        progress("正在核对旧章节和阅读位置…");
        const result = await update.apply(remote, files, signal);
        outcome = { phase: "done", label: update.action === "link" ? "旧版已关联书源" :
          result.changed ? "新内容已加入原书" : "已核对，书架已是当前版本" };
        return result.bookId;
      }

      // Keep at most one retained download per source until it is retried or removed.
      for (const [otherKey, item] of pending.current) {
        if (item.source !== source) continue;
        pending.current.delete(otherKey);
        setJobs((previous) => previous.map((job) =>
          storeKey(job.entry) === otherKey ? { ...job, phase: "failed" } : job,
        ));
        await item.finish();
      }

      if (source === "online") {
        const file = await downloadStoreBook(entry, (done, total) =>
          progress(`正在下载 ${done}/${total} 段…`), signal);
        let cover = entry.cover;
        if (!cover) cover = (await loadBookDetail(entry).catch(() => undefined))?.cover;
        ensureDownloadActive(signal);
        progress("正在放进书架…");
        const reported = serialRevision(entry);
        const revision = reported && entry.latest && hasSerialChapter(await file.text(), entry.latest) ? reported : undefined;
        const result = await onImport(file, cover, undefined, signal, { source, id, title: entry.title, revision, part: 1, total: 1 });
        if (result.status === "failed") throw new Error(result.message);
        outcome = { phase: "done", label: `《${entry.title}》${importResultLabel(result)}` };
        return signal.aborted ? undefined : result.bookId;
      }

      if (!checkpoint) {
        const onProgress = (done: number, total: number) =>
          progress(total > 0 ? `${Math.round(done / total * 100)}%` : "正在下载 EPUB…");
        const task = source === "wenku8"
          ? await downloadEpub(entry.epubUrl, entry.title, true, signal, onProgress)
          : await downloadGutenberg(entry, signal, onProgress);
        checkpoint = {
          source, total: task.sources.length, finish: task.finish,
          files: task.sources.map((file, index) => ({ file, part: index + 1 })),
        };
      }

      const failed: PendingVolumes["files"] = [];
      let reason = "";
      for (const item of checkpoint.files) {
        ensureDownloadActive(signal);
        const { file, part } = item;
        progress(checkpoint.total > 1 ? `正在入库第 ${part}/${checkpoint.total} 卷…` : "正在放进书架…");
        try {
          const payload = await readDownloadedBook(file, signal);
          const result = await onImport(payload, undefined, file.identity, signal, {
            source, id, part, total: checkpoint.total, group: file.identity?.groupId,
            ...(source === "wenku8" ? { title: entry.title, revision: serialRevision(entry) } : {}),
          });
          if (result.status === "failed") throw new Error(result.message);
          if (result.status === "skipped") skipped += result.count;
          else added += result.count;
          first ??= result.bookId;
        } catch (error) {
          ensureDownloadActive(signal);
          failed.push(item);
          reason ||= message(error, "文件未能入库");
        }
      }
      ensureDownloadActive(signal);
      const countLabel = `入库 ${added} 卷` + (skipped ? `，已在书架 ${skipped} 卷` : "");
      if (failed.length) {
        if (source === "wenku8") {
          pending.current.set(key, { ...checkpoint, files: failed });
          checkpoint = undefined;
          outcome = { phase: "partial", label: countLabel, error: `${failed.length} 个文件未能入库。${reason}` };
        } else {
          outcome = { phase: "failed", label: "下载或入库失败", error: reason };
        }
        return;
      }
      outcome = { phase: "done", label: source === "wenku8" ? countLabel : "已放进书架" };
      return first;
    } catch (error) {
      if (signal.aborted) {
        outcome = { phase: "cancelled", label: source === "wenku8" && (added || skipped)
          ? `已取消。入库 ${added} 卷，已在书架 ${skipped} 卷` : "已取消下载" };
      } else {
        outcome = { phase: "failed", label: "下载或入库失败", error: message(error, "无法下载这本书，请稍后重试") };
      }
    } finally {
      await checkpoint?.finish();
      active.current.delete(source);
      if (outcome) publish(outcome.phase, outcome.label, outcome.error);
    }
  };

  const cancel = (entry: StoreEntry) => {
    const job = active.current.get(entry.source);
    if (job?.key !== storeKey(entry) || job.controller.signal.aborted) return;
    job.controller.abort();
    setJobs((previous) => previous.map((item) => storeKey(item.entry) === job.key
      ? { ...item, label: "正在取消…" } : item));
  };

  const dismiss = (entry: StoreEntry) => {
    const key = storeKey(entry);
    if (active.current.get(entry.source)?.key === key) return;
    const item = pending.current.get(key);
    pending.current.delete(key);
    if (item) void item.finish();
    setJobs((previous) => previous.filter((job) => storeKey(job.entry) !== key));
  };

  return { jobs, start, cancel, dismiss };
}
