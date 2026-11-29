import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ImportResult, StoreBookLink, VolumeIdentity } from "../types";

export interface StoreImportProps {
  onImport: (
    file: File,
    coverUrl: string | undefined,
    volume: VolumeIdentity | undefined,
    signal: AbortSignal,
    link: StoreBookLink,
  ) => Promise<ImportResult>;
}

export interface DownloadedBook {
  name: string;
  path: string;
  identity?: VolumeIdentity;
}

export interface EpubDownload {
  sources: DownloadedBook[];
  finish: () => Promise<void>;
}

export function ensureDownloadActive(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("下载已取消", "AbortError");
}

export async function downloadEpub(
  url: string,
  title: string,
  split: boolean,
  signal: AbortSignal,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<EpubDownload> {
  const jobId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0")).join("");
  const unlisten = await listen<{ jobId: string; downloaded: number; total: number }>(
    "store-download-progress",
    ({ payload }) => {
      if (payload.jobId === jobId && !signal.aborted) onProgress(payload.downloaded, payload.total);
    },
  );
  const cancel = () => void invoke("cancel_store_download", { jobId }).catch(console.warn);
  const finish = async () => {
    await invoke("finish_store_download", { jobId }).catch(console.warn);
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    ensureDownloadActive(signal);
    const path = await invoke<string>("download_store_epub", { url, jobId });
    ensureDownloadActive(signal);
    const volumes = split
      ? await invoke<DownloadedBook[]>("split_downloaded_epub", { jobId }).catch((error) => {
          console.warn("原生 EPUB 分卷未通过，保留原 EPUB", error);
          return [];
        })
      : [];
    ensureDownloadActive(signal);
    const name = title.replace(/[\\/:*?"<>|]/g, "_").trim().slice(0, 80) || "book";
    return { sources: volumes.length ? volumes : [{ name: `${name}.epub`, path }], finish };
  } catch (error) {
    await finish();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    try {
      await unlisten();
    } catch (error) {
      console.warn("无法移除下载进度监听", error);
    }
  }
}

export async function readDownloadedBook(source: DownloadedBook, signal: AbortSignal): Promise<File> {
  const response = await fetch(convertFileSrc(source.path), { signal });
  if (!response.ok) throw new Error("EPUB 读取失败");
  const blob = await response.blob();
  if (blob.size === 0) throw new Error("下载到的 EPUB 为空");
  return new File([blob], source.name, { type: "application/epub+zip" });
}

export function importResultLabel(result: Exclude<ImportResult, { status: "failed" }>): string {
  if (result.status === "skipped") return "已在书架中";
  if (result.status === "updated") return "已更新书架";
  return result.count > 1 ? `已将 ${result.count} 卷加入书架` : "已加入书架";
}
