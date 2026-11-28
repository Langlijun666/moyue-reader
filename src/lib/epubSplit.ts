import JSZip from "jszip";
import { BOOK_MAX_BYTES } from "./constants";
import { sha256Hex } from "./epub";
import type { VolumeIdentity } from "../types";

export const EPUB_SPLIT_BYTES = 120 * 1024 * 1024;
const VOLUME_OPF = "EPUB/moyue-volume.opf";
const VOLUME_NAV = "EPUB/moyue-volume-nav.xhtml";

export interface SplitEpubVolume {
  name: string;
  data: ArrayBuffer;
  identity: VolumeIdentity;
}

interface NavEntry {
  href: string;
  label: string;
}

const MEDIA_TYPES: Record<string, string> = {
  xhtml: "application/xhtml+xml",
  html: "text/html",
  css: "text/css",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  svg: "image/svg+xml",
  webp: "image/webp",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
};

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normalizePath(base: string, href: string): string {
  const parts = (href.startsWith("/") ? href : `${base}/${href}`).split("/");
  const output: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") output.pop();
    else output.push(part);
  }
  return output.join("/");
}

function parseXml(text: string): Document {
  const document = new DOMParser().parseFromString(text, "application/xml");
  if (document.querySelector("parsererror")) throw new Error("EPUB 包含无法解析的 XML");
  return document;
}

function directory(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

function cssReferences(css: string): string[] {
  const content = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [
    ...Array.from(content.matchAll(/url\(\s*['"]?([^'")]+)/gi), (match) => match[1]),
    ...Array.from(content.matchAll(/@import\s*['"]([^'"]+)['"]/gi), (match) => match[1]),
  ];
}

function textOf(element: Element | null | undefined): string {
  return element?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

async function findOpfPath(zip: JSZip): Promise<string> {
  const container = zip.file("META-INF/container.xml");
  if (container) {
    const document = parseXml(await container.async("text"));
    const rootfile = document.querySelector("rootfile");
    if (rootfile?.getAttribute("full-path")) return rootfile.getAttribute("full-path")!;
  }
  return zip.file(/\.opf$/i)[0]?.name ?? "EPUB/content.opf";
}

function navEntries(document: Document): NavEntry[] {
  const nav = document.querySelector('nav[*|type="toc"], nav');
  const list = nav?.querySelector("ol") ?? document.querySelector("ol");
  if (!list) return [];
  const entries: NavEntry[] = [];
  const walk = (element: Element) => {
    for (const li of [...element.children].filter((item) => item.tagName === "li")) {
      const anchor = [...li.children].find((item) => item.tagName === "a");
      if (anchor?.getAttribute("href")) {
        entries.push({
          href: anchor.getAttribute("href")!,
          label: textOf(anchor),
        });
      }
      const sublist = [...li.children].find((item) => item.tagName === "ol");
      if (sublist) walk(sublist);
    }
  };
  walk(list);
  return entries;
}

async function findNavEntries(zip: JSZip, opfDir: string, items: Element[]): Promise<NavEntry[]> {
  const navHref = items.find((item) => item.getAttribute("properties")?.split(/\s+/).includes("nav"))
    ?.getAttribute("href");
  if (navHref) {
    const navPath = normalizePath(opfDir, navHref);
    const navText = await zip.file(navPath)?.async("text");
    if (navText) {
      const entries = navEntries(parseXml(navText));
      if (entries.length) {
        return entries.map((entry) => ({
          ...entry,
          href: normalizePath(directory(navPath), entry.href),
        }));
      }
    }
  }
  const ncxHref = items.find((item) => item.getAttribute("media-type") === "application/x-dtbncx+xml")
    ?.getAttribute("href");
  if (ncxHref) {
    const ncxPath = normalizePath(opfDir, ncxHref);
    const ncxText = await zip.file(ncxPath)?.async("text");
    if (ncxText) {
      const document = parseXml(ncxText);
      return [...document.querySelectorAll("navPoint")].flatMap((point) => {
        const href = point.querySelector("content")?.getAttribute("src");
        return href ? [{
          href: normalizePath(directory(ncxPath), href),
          label: textOf(point.querySelector("navLabel")),
        }] : [];
      });
    }
  }
  return [];
}

function makeGroups(entries: NavEntry[], spine: string[]): NavEntry[][] {
  if (!entries.length) {
    return Array.from({ length: Math.ceil(spine.length / 25) }, (_, index) =>
      spine.slice(index * 25, index * 25 + 25).map((href) => ({ href, label: href })),
    );
  }
  const groups: NavEntry[][] = [];
  let current: NavEntry[] = [];
  for (const entry of entries) {
    current.push(entry);
    if (entry.label.includes("插图")) {
      groups.push(current);
      current = [];
    }
  }
  if (current.length) groups.push(current);
  return groups;
}

async function collectAssets(zip: JSZip, chapters: string[]): Promise<Set<string>> {
  const visited = new Set(chapters);
  const assets = new Set<string>();
  const queue = [...chapters];
  for (const path of queue) {
    const file = zip.file(path);
    if (!file) throw new Error(`EPUB 缺少资源 ${path}`);
    let refs: string[] = [];
    if (/\.(?:xhtml|html|svg)$/i.test(path)) {
      const document = parseXml(await file.async("text"));
      for (const element of document.querySelectorAll("*")) {
        if (element.hasAttribute("srcset") || element.hasAttribute("xml:base")) {
          throw new Error("EPUB 资源引用无法安全分卷");
        }
        for (const attribute of ["src", "href", "xlink:href", "poster", "data"]) {
          const value = element.getAttribute(attribute);
          if (value) refs.push(value);
        }
        refs.push(...cssReferences(element.getAttribute("style") ?? ""));
        if (element.localName === "style") refs.push(...cssReferences(element.textContent ?? ""));
      }
    } else if (/\.css$/i.test(path)) {
      refs = cssReferences(await file.async("text"));
    }
    for (const reference of refs) {
      const ref = reference.trim().split("#")[0];
      if (!ref || /^(?:[\w+.-]+:|\/\/)/.test(ref)) continue;
      if (ref.startsWith("/")) throw new Error("EPUB 包含绝对资源路径");
      const asset = normalizePath(directory(path), ref);
      if (visited.has(asset)) continue;
      visited.add(asset);
      assets.add(asset);
      queue.push(asset);
    }
  }
  return assets;
}

function volumeHref(path: string, opfDir: string): string {
  if (opfDir && !path.startsWith(`${opfDir}/`)) throw new Error("EPUB 引用了书包目录外的资源");
  const href = opfDir ? path.slice(opfDir.length + 1) : path;
  if (!href || `EPUB/${href}` === VOLUME_OPF || `EPUB/${href}` === VOLUME_NAV) {
    throw new Error("EPUB 分卷路径发生冲突");
  }
  return href;
}

export async function splitOversizedEpub(
  file: File,
  maxBytes = EPUB_SPLIT_BYTES,
): Promise<SplitEpubVolume[]> {
  if (file.size <= maxBytes) return [];
  const source = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(source);
  const opfPath = await findOpfPath(zip);
  const opfDir = directory(opfPath);
  const opfFile = zip.file(opfPath);
  if (!opfFile || zip.file("META-INF/encryption.xml")) return [];
  const opf = parseXml(await opfFile.async("text"));
  const items = [...opf.querySelectorAll("manifest > item")];
  const itemRefs = [...opf.querySelectorAll("spine > itemref")];
  if (opf.querySelector('[media-overlay], [fallback], itemref[properties], itemref[linear="no"], meta[property^="rendition:"]')) {
    return [];
  }
  const title = textOf(opf.querySelector("title")) || "未命名书籍";
  const creator =
    textOf(opf.getElementsByTagName("creator")[0]) ||
    textOf(opf.getElementsByTagName("dc:creator")[0]);
  const spine: string[] = [];
  for (const item of itemRefs) {
    const manifestItem = items.find((entry) => entry.getAttribute("id") === item.getAttribute("idref"));
    const href = manifestItem?.getAttribute("href");
    if (!href || !/\.(?:xhtml|html)$/i.test(href)) return [];
    spine.push(normalizePath(opfDir, href));
  }
  const entries = await findNavEntries(zip, opfDir, items);
  const groups = makeGroups(entries, spine);
  const groupedSpine = groups.flat().map((entry) => entry.href);
  if (groups.length < 2 || new Set(spine).size !== spine.length ||
    groupedSpine.length !== spine.length || !groupedSpine.every((href, i) => href === spine[i])) {
    return [];
  }

  const baseName = file.name.replace(/\.epub$/i, "");
  const groupId = `split-${await sha256Hex(source)}`;
  const volumes: SplitEpubVolume[] = [];
  let start = 0;
  for (let index = 0; index < groups.length; index += 1) {
    const hrefs = groups[index];
    const chapters = hrefs.map((entry) => entry.href);
    const assets = await collectAssets(zip, chapters);
    const volumeTitle = `${title} 卷${String(index + 1).padStart(2, "0")} · ${hrefs[0].label.slice(0, 30)}`;
    const output = new JSZip();
    output.file("mimetype", "application/epub+zip", { compression: "STORE" });
    output.file(
      "META-INF/container.xml",
      `<?xml version="1.0" encoding="utf-8"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile media-type="application/oebps-package+xml" full-path="${VOLUME_OPF}"/></rootfiles></container>`,
    );
    const manifest: string[] = [
      '<item id="nav" href="moyue-volume-nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    ];
    const spineRefs: string[] = [];
    hrefs.forEach((entry, itemIndex) => {
      const href = volumeHref(entry.href, opfDir);
      manifest.push(`<item id="c${itemIndex}" href="${escapeXml(href)}" media-type="application/xhtml+xml"/>`);
      spineRefs.push(`<itemref idref="c${itemIndex}"/>`);
    });
    assets.forEach((asset, assetIndex) => {
      const href = volumeHref(asset, opfDir);
      const extension = href.split(".").pop()?.toLowerCase() ?? "";
      manifest.push(`<item id="a${assetIndex}" href="${escapeXml(href)}" media-type="${MEDIA_TYPES[extension] ?? "application/octet-stream"}"/>`);
    });
    const opfOutput = `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">moyue-auto-${index}</dc:identifier><dc:title>${escapeXml(volumeTitle)}</dc:title>${creator ? `<dc:creator>${escapeXml(creator)}</dc:creator>` : ""}<dc:language>zh-CN</dc:language></metadata><manifest>${manifest.join("")}</manifest><spine>${spineRefs.join("")}</spine></package>`;
    output.file(VOLUME_OPF, opfOutput);
    const navItems = hrefs
      .map((entry) => {
        const href = volumeHref(entry.href, opfDir);
        return `<li><a href="${escapeXml(href)}">${escapeXml(entry.label)}</a></li>`;
      })
      .join("");
    output.file(
      VOLUME_NAV,
      `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol>${navItems}</ol></nav></body></html>`,
    );
    const outputPaths = [VOLUME_OPF, VOLUME_NAV];
    for (const path of [...chapters, ...assets]) {
      const data = await zip.file(path)?.async("uint8array");
      if (!data?.length) return [];
      const outputPath = `EPUB/${volumeHref(path, opfDir)}`;
      output.file(outputPath, data);
      outputPaths.push(outputPath);
    }
    const data = await output.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
    if (data.byteLength >= file.size || data.byteLength > BOOK_MAX_BYTES) return [];
    const packed = await JSZip.loadAsync(data);
    if (!outputPaths.every((path) => packed.file(path))) return [];
    volumes.push({
      name: `${baseName} 卷${String(index + 1).padStart(2, "0")}.epub`,
      data,
      identity: {
        sourceKey: `${groupId}-${start}-${chapters.length}`,
        groupId,
        groupTitle: title,
        volumeIndex: index + 1,
      },
    });
    start += chapters.length;
  }
  return volumes;
}
