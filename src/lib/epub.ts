import ePub, { type Book } from "epubjs";
import type { BookFormat } from "../types";
import { parseBookFileName } from "./filename";

export interface InspectedBook {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  description?: string;
  cover?: string;
}

export function closeEpub(book: Book | null | undefined): void {
  try {
    // epub.js can leave queued display calls referring to the destroyed book.
    book?.rendition?.q.stop();
    book?.destroy();
  } catch {
    // epub.js can throw while tearing down a partially loaded book.
  }
}

export async function openEpub(data: ArrayBuffer, signal?: AbortSignal): Promise<Book> {
  if (signal?.aborted) throw signal.reason ?? new DOMException("EPUB 已关闭", "AbortError");
  const book = ePub();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(signal?.reason ?? new DOMException("EPUB 已关闭", "AbortError"));
      signal?.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => reject(new Error("EPUB 初始化超时")), 45_000);
    });
    await Promise.race([
      book.open(data.slice(0)).then(() => Promise.all([book.ready, book.opened])),
      interrupted,
    ]);
    return book;
  } catch (error) {
    closeEpub(book);
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
  }
}

export async function inspectEpub(data: ArrayBuffer, fileName: string, id?: string): Promise<InspectedBook> {
  const book = await openEpub(data);
  try {
    const metadata = await book.loaded.metadata;
    let cover: string | undefined;

    try {
      const coverUrl = await book.coverUrl();
      if (coverUrl) {
        cover = await imageUrlToDataUrl(coverUrl);
      }
    } catch {
      // A book without a usable cover is still perfectly readable.
    }

    const fallback = parseBookFileName(fileName);
    return {
      id: id ?? await sha256Hex(data),
      title: cleanText(metadata.title) || fallback.title || "未命名书籍",
      author: cleanText(metadata.creator) || fallback.author || "未知作者",
      format: "epub",
      description: cleanText(metadata.description) || undefined,
      cover,
    };
  } finally {
    closeEpub(book);
  }
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(digest);
  return Array.from(bytes.slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function imageUrlToDataUrl(url: string): Promise<string | undefined> {
  const response = await fetch(url);
  if (!response.ok) return undefined;
  const blob = await response.blob();
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("封面读取失败"));
    reader.readAsDataURL(blob);
  });
}

function cleanText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim();
}
