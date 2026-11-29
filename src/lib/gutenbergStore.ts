import { invoke } from "@tauri-apps/api/core";

export interface GutenbergBook {
  id: string;
  title: string;
  author: string;
  cover?: string;
  epub: string;
}

const SEARCH_URL = "https://www.gutenberg.org/ebooks/search.opds/?query=";
const GUTENBERG_ORIGIN = "https://www.gutenberg.org";
const GUTENBERG_MIRROR = "https://gutenberg.pglaf.org";
const BACKUP_SEARCH_URL = "https://gutendex.com/books/?search=";
const BOOK_FEED = /\/ebooks\/(\d+)\.opds$/;

function gutenbergUrl(value: string): URL | undefined {
  try {
    const url = new URL(value, GUTENBERG_ORIGIN);
    if (["www.gutenberg.org", "gutenberg.org", "gutenberg.pglaf.org"].includes(url.hostname) &&
        !url.port && !url.username && !url.password &&
        (url.protocol === "https:" || url.protocol === "http:")) {
      url.protocol = "https:";
      return url;
    }
  } catch {
    // A malformed catalog link does not identify an EPUB or cover.
  }
}

function epubMirror(id: string, pathname: string): string | undefined {
  if (!/^\d+$/.test(id)) return;
  const cache = `/cache/epub/${id}/pg${id}`;
  const variants = [
    [`/ebooks/${id}.epub3.images`, "-images-3.epub"],
    [`/ebooks/${id}.epub.images`, "-images.epub"],
    [`/ebooks/${id}.epub.noimages`, ".epub"],
  ];
  const variant = variants.find(([path, file]) => pathname === path || pathname === cache + file);
  return variant && GUTENBERG_MIRROR + cache + variant[1];
}

export function gutenbergDownloadUrls(book: GutenbergBook): string[] {
  const preferred = gutenbergUrl(book.epub);
  if (!preferred) throw new Error("这本公版书的 EPUB 地址无效。");
  const mirror = epubMirror(book.id, preferred.pathname);
  if (!mirror) return [preferred.href];
  const alternative = preferred.origin === GUTENBERG_MIRROR
    ? GUTENBERG_ORIGIN + preferred.pathname
    : mirror;
  return [preferred.href, alternative];
}

function parseFeed(xml: string): GutenbergBook[] {
  const document = new DOMParser().parseFromString(xml, "application/xml");
  if (document.documentElement.localName !== "feed") throw new Error("公版书目录解析失败");
  const entries = [...document.getElementsByTagName("entry")];
  const books = entries.flatMap((entry) => {
    const title = entry.getElementsByTagName("title")[0]?.textContent?.trim() ?? "";
    const author =
      entry.getElementsByTagName("name")[0]?.textContent?.trim() ?? "未知作者";
    const links = [...entry.getElementsByTagName("link")];
    const detail =
      links.find((link) => link.getAttribute("type")?.includes("atom+xml"))
        ?.getAttribute("href") ?? "";
    const id = BOOK_FEED.exec(detail)?.[1];
    return id && title ? [{ id, title, author, epub: detail }] : [];
  });
  if (entries.length && !books.length) throw new Error("公版书目录缺少书目链接");
  return books;
}

async function loadBooks(feedXml: string): Promise<GutenbergBook[]> {
  const candidates = parseFeed(feedXml).slice(0, 20);
  const books = await Promise.all(
    candidates.map(async (candidate): Promise<GutenbergBook | Error | null> => {
      try {
        const url = gutenbergUrl(candidate.epub);
        if (!url) throw new Error("公版书详情地址无效");
        const xml = await invoke<string>("fetch_store_page", { url: url.href });
        const document = new DOMParser().parseFromString(xml, "application/xml");
        if (!["feed", "entry"].includes(document.documentElement.localName)) throw new Error("公版书详情解析失败");
        const links = [...document.getElementsByTagName("link")];
        const epub = links.find((link) => link.getAttribute("type") === "application/epub+zip");
        const cover = links.find((link) =>
          ["http://opds-spec.org/image", "http://opds-spec.org/image/thumbnail"].includes(
            link.getAttribute("rel") ?? "",
          ),
        );
        const entryAuthor = document
          .querySelector("entry author name")
          ?.textContent?.trim();
        if (!epub?.getAttribute("href")) return null;
        return {
          ...candidate,
          author: entryAuthor || candidate.author,
          cover: cover
            ? new URL(cover.getAttribute("href")!, GUTENBERG_ORIGIN).toString()
            : undefined,
          epub: new URL(epub.getAttribute("href")!, url).toString(),
        };
      } catch (error) {
        return error instanceof Error ? error : new Error(String(error));
      }
    }),
  );
  const available = books.filter((book): book is GutenbergBook => book !== null && !(book instanceof Error));
  const failure = books.find((book) => book instanceof Error);
  if (!available.length && failure) throw failure;
  return available;
}

interface BackupBook {
  id?: number;
  title?: string;
  copyright?: boolean | null;
  authors?: { name?: string }[];
  formats?: Record<string, string>;
}

async function searchBackup(term: string): Promise<GutenbergBook[]> {
  const raw = await invoke<string>("fetch_store_page", { url: BACKUP_SEARCH_URL + encodeURIComponent(term) });
  const parsed = JSON.parse(raw) as { results?: BackupBook[] };
  if (!Array.isArray(parsed?.results)) throw new Error("备用公版目录格式无效");
  return parsed.results.flatMap((book) => {
    const epub = book?.formats?.["application/epub+zip"];
    const epubUrl = typeof epub === "string" ? gutenbergUrl(epub) : undefined;
    if (!Number.isSafeInteger(book?.id) || !book.id || book.id < 0 ||
        book.copyright !== false || typeof book.title !== "string" || !epubUrl) return [];
    const id = String(book.id);
    const cover = book.formats?.["image/jpeg"];
    const coverPath = typeof cover === "string" ? gutenbergUrl(cover)?.pathname : undefined;
    return [{
      id,
      title: book.title,
      author: book.authors?.[0]?.name || "未知作者",
      epub: epubMirror(id, epubUrl.pathname) ?? epubUrl.href,
      cover: coverPath?.startsWith(`/cache/epub/${id}/`) ? GUTENBERG_MIRROR + coverPath : undefined,
    }];
  }).slice(0, 20);
}

export async function searchGutenberg(term: string): Promise<GutenbergBook[]> {
  try {
    const feed = await invoke<string>("fetch_store_page", { url: SEARCH_URL + encodeURIComponent(term) });
    return await loadBooks(feed);
  } catch {
    try {
      return await searchBackup(term);
    } catch {
      throw new Error("公版书目录暂时不可用，请稍后重试。");
    }
  }
}
