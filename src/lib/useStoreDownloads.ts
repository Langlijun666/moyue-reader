import { useEffect, useRef, useState } from "react";
import type { StoreSource } from "../types";
import { gutenbergDownloadUrls, type GutenbergBook } from "./gutenbergStore";
import { downloadStoreBook, loadBookDetail } from "./onlineStore";
import { storeKey, type StoreEntry } from "./storeCatalog";
import {
  downloadEpub, ensureDownloadActive, importResultLabel, readDownloadedBook,
  type DownloadedBook, type EpubDownload, type StoreImportProps,
} from "./storeDownloads";

export interface StoreDownloadJob {
  entry: StoreEntry;
  phase: "active" | "partial" | "failed" | "done" | "cancelled";
  label: string;
  error?: string;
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

  const start = async (entry: StoreEntry): Promise<string | undefined> => {
    const { source, id } = entry;
    if (active.current.has(source)) return;
    const key = storeKey(entry);
    const controller = new AbortController();
    const signal = controller.signal;
    active.current.set(source, { key, controller });
    let checkpoint = pending.current.get(key);
    pending.current.delete(key);
    const publish = (phase: StoreDownloadJob["phase"], label: string, error?: string, starting = false) => {
      const job = { entry, phase, label, error };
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
        const result = await onImport(file, cover, undefined, signal, { source, id, part: 1, total: 1 });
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
