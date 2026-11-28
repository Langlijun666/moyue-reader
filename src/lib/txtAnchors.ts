import { EpubCFI } from "epubjs";
import { parseSourceChapters, renderTxtChapter, TXT_LAYOUT } from "./txt";

interface TxtAnchor {
  cfi: string;
  chapter: string;
  txtLayout?: number;
  text?: string;
  createdAt?: number;
  updatedAt?: number;
}

type Chapter = ReturnType<typeof parseSourceChapters>[number];
interface Position {
  chapter: number;
  paragraph: number;
}

const LIGHT_NOVEL_LAYOUT_DATE = 1_795_088_531_000;

function chapterBase(index: number): string {
  // TXT EPUB packages have metadata, manifest and then the spine (element 3).
  return `/6/${(index + 1) * 2}[chapter-${index + 1}]`;
}

function normalizeText(text: string): string {
  return text.replace(/\s/g, "");
}

export function createTxtAnchorResolver(text: string, title: string) {
  const modern = parseSourceChapters(text, title);
  const positions = new Map<number, Position>();
  modern.forEach((chapter, index) => {
    if (chapter.heading) positions.set(chapter.heading.index, { chapter: index, paragraph: -1 });
    chapter.paragraphs.forEach(({ index: line }, paragraph) => {
      positions.set(line, { chapter: index, paragraph });
    });
  });
  const parser = new DOMParser();
  const legacy = new Map<number, Chapter[]>();
  const documents = new Map<string, Document>();

  function getDocument(chapter: Chapter, key: string): Document {
    const cached = documents.get(key);
    if (cached) return cached;
    const document = parser.parseFromString(renderTxtChapter(chapter), "application/xhtml+xml");
    documents.set(key, document);
    return document;
  }

  function sourcePoint(chapter: Chapter, document: Document, node: Node, offset: number) {
    const element = (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)
      ?.closest("h1, p");
    if (!element) return;
    const paragraph = [...document.querySelectorAll("body > p")].indexOf(element);
    const line = paragraph < 0 ? chapter.heading ?? chapter.paragraphs[0] : chapter.paragraphs[paragraph];
    if (!line) return;
    const point = positions.get(line.index);
    if (!point) return;
    const range = document.createRange();
    range.setStart(element, 0);
    range.setEnd(node, offset);
    return { ...point, offset: paragraph < 0 && !chapter.heading ? 0 : range.toString().length };
  }

  function migrate(anchor: TxtAnchor, layout: 1 | 2) {
    const chapters = legacy.get(layout) ?? parseSourceChapters(text, title, layout);
    legacy.set(layout, chapters);
    const cfi = new EpubCFI(anchor.cfi);
    const old = chapters[cfi.spinePos];
    if (!old) return;
    const from = getDocument(old, `${layout}:${cfi.spinePos}`);
    const range = cfi.toRange(from);
    if (!range) return;
    const quote = anchor.text && normalizeText(anchor.text);
    const matchesQuote = (value: string) => {
      const normalized = normalizeText(value);
      return anchor.text?.length === 400 ? normalized.startsWith(quote ?? "") : normalized === quote;
    };
    if (quote && !matchesQuote(range.toString())) return;
    if (!quote && anchor.chapter && anchor.chapter !== "正文" && old.title !== anchor.chapter) return;
    const start = sourcePoint(old, from, range.startContainer, range.startOffset);
    const end = sourcePoint(old, from, range.endContainer, range.endOffset);
    if (!start || !end || start.chapter !== end.chapter) return;
    const chapter = modern[start.chapter];
    const to = getDocument(chapter, `new:${start.chapter}`);
    const paragraphs = to.querySelectorAll("body > p");
    const nodeAt = (point: Position) =>
      (point.paragraph === -1 ? to.querySelector("body > h1") : paragraphs[point.paragraph])?.firstChild;
    const startNode = nodeAt(start);
    const endNode = nodeAt(end);
    if (!startNode || !endNode) return;
    const mapped = to.createRange();
    mapped.setStart(startNode, Math.min(start.offset, startNode.textContent?.length ?? 0));
    mapped.setEnd(endNode, Math.min(end.offset, endNode.textContent?.length ?? 0));
    if (quote && !matchesQuote(mapped.toString())) return;
    return { cfi: new EpubCFI(mapped, chapterBase(start.chapter)).toString(), chapter: chapter.title, txtLayout: TXT_LAYOUT };
  }

  return (anchor: TxtAnchor, allowChapterFallback = false) => {
    if (anchor.txtLayout === TXT_LAYOUT) return { cfi: anchor.cfi, chapter: anchor.chapter, txtLayout: TXT_LAYOUT };
    const recordedAt = anchor.createdAt ?? anchor.updatedAt ?? Infinity;
    const layouts = recordedAt < LIGHT_NOVEL_LAYOUT_DATE ? [1, 2] as const : [2, 1] as const;
    for (const layout of layouts) {
      try {
        const migrated = migrate(anchor, layout);
        if (migrated) return migrated;
      } catch {
        // Old CFIs can refer to removed chapters or invalid offsets.
      }
    }
    if (allowChapterFallback && anchor.chapter) {
      const matching = modern.flatMap((chapter, index) => chapter.title === anchor.chapter ? [index] : []);
      if (matching.length === 1) {
        const index = matching[0];
        const heading = getDocument(modern[index], `new:${index}`).querySelector("body > h1");
        if (heading) {
          return { cfi: new EpubCFI(heading, chapterBase(index)).toString(), chapter: anchor.chapter, txtLayout: TXT_LAYOUT };
        }
      }
    }
  };
}
