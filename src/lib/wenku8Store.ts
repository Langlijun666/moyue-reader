import { invoke } from "@tauri-apps/api/core";

const OPDS_BASE = "https://opds.wol.moe/zh_CN";

export interface Wenku8Book {
  id: string;
  title: string;
  author: string;
  summary: string;
  coverUrl?: string;
  epubUrl: string;
  updated?: string;
}

export interface Wenku8FeedResult {
  books: Wenku8Book[];
  title: string;
  page: number;
  hasNext: boolean;
}

export const WENKU8_FEEDS = [
  { id: "lastUpdate", label: "最近更新", path: "lastUpdate.xml" },
  { id: "allVisit", label: "总榜", path: "allVisit.xml" },
  { id: "monthVisit", label: "月榜", path: "monthVisit.xml" },
  { id: "weekVisit", label: "周榜", path: "weekVisit.xml" },
  { id: "fullFlag", label: "完本", path: "fullFlag.xml" },
  { id: "goodNum", label: "收藏", path: "goodNum.xml" },
] as const;

function childText(element: Element, tag: string): string {
  return element.getElementsByTagName(tag)[0]?.textContent?.trim() ?? "";
}

function linkHref(entry: Element, relPart: string): string | undefined {
  const links = [...entry.getElementsByTagName("link")];
  return links
    .find((link) => (link.getAttribute("rel") ?? "").includes(relPart))
    ?.getAttribute("href") ?? undefined;
}

function parseEntries(xml: string): Wenku8Book[] {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    throw new Error("轻小说目录解析失败");
  }
  return [...doc.getElementsByTagName("entry")]
    .map((entry): Wenku8Book | null => {
      const epubUrl = linkHref(entry, "acquisition");
      const title = childText(entry, "title");
      if (!epubUrl || !title) return null;
      let downloadUrl: string;
      try {
        downloadUrl = new URL(epubUrl, `${OPDS_BASE}/`).toString();
      } catch {
        return null;
      }
      const authorNode = entry.getElementsByTagName("author")[0];
      const author = authorNode ? childText(authorNode, "name") : "";
      const rawId = childText(entry, "id");
      return {
        id: rawId.replace(/^urn:wenku8articleid:/, "") || downloadUrl,
        title,
        author,
        summary: childText(entry, "summary"),
        coverUrl: linkHref(entry, "image"),
        epubUrl: downloadUrl,
        updated: childText(entry, "updated") || undefined,
      };
    })
    .filter((book): book is Wenku8Book => book !== null);
}

function parseFeed(xml: string, page: number): Wenku8FeedResult {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    throw new Error("轻小说目录解析失败");
  }
  const feed = doc.documentElement;
  const hasNext = [...feed.getElementsByTagName("link")].some(
    (link) => link.getAttribute("rel") === "next",
  );
  return {
    books: parseEntries(xml),
    title: childText(feed, "title") || "轻小说文库",
    page,
    hasNext,
  };
}

export async function loadWenku8Feed(path: string, page: number): Promise<Wenku8FeedResult> {
  const query = page > 1 ? `?page=${page}` : "";
  const xml = await invoke<string>("fetch_store_page", {
    url: `${OPDS_BASE}/${path}${query}`,
  });
  return parseFeed(xml, page);
}

export async function searchWenku8(term: string): Promise<Wenku8FeedResult> {
  const xml = await invoke<string>("fetch_store_page", {
    url: `${OPDS_BASE}/search.opds?q=${encodeURIComponent(term)}`,
  });
  const feed = parseFeed(xml, 1);
  return { ...feed, title: `“${term}”的搜索结果`, hasNext: false };
}
