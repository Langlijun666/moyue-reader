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
const BOOK_FEED = /\/ebooks\/(\d+)\.opds$/;

function parseFeed(xml: string): GutenbergBook[] {
  const document = new DOMParser().parseFromString(xml, "application/xml");
  if (document.querySelector("parsererror")) throw new Error("公版书目录解析失败");
  return [...document.getElementsByTagName("entry")].flatMap((entry) => {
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
}

async function loadBooks(feedXml: string): Promise<GutenbergBook[]> {
  const candidates = parseFeed(feedXml).slice(0, 20);
  const books = await Promise.all(
    candidates.map(async (candidate): Promise<GutenbergBook | Error | null> => {
      try {
        const url = new URL(candidate.epub, GUTENBERG_ORIGIN).toString();
        const xml = await invoke<string>("fetch_store_page", { url });
        const document = new DOMParser().parseFromString(xml, "application/xml");
        if (document.querySelector("parsererror")) throw new Error("公版书详情解析失败");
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

export async function searchGutenberg(term: string): Promise<GutenbergBook[]> {
  const feed = await invoke<string>("fetch_store_page", { url: SEARCH_URL + encodeURIComponent(term) });
  return loadBooks(feed);
}
