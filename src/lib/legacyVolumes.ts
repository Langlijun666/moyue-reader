import JSZip from "jszip";
import type { BookMeta, BookRecord } from "../types";

type LegacyGroup = Pick<BookMeta, "groupId" | "groupTitle" | "volumeIndex">;

interface Candidate {
  book: BookRecord;
  title: string;
  index: number;
}

// The old importer wrote each volume immediately after the previous one.
// A gap separates imports made under the same source filename.
const BATCH_GAP_MS = 60_000;
export const LEGACY_VOLUME_GROUP_PREFIX = "legacy-split:";

async function generatedByLegacySplitter({ book, index }: Candidate): Promise<boolean> {
  try {
    const zip = await JSZip.loadAsync(book.data);
    const containerFile = zip.file("META-INF/container.xml");
    const packageFile = zip.file("EPUB/content.opf");
    if (!containerFile || !packageFile || !zip.file("EPUB/nav.xhtml")) return false;
    const parser = new DOMParser();
    const container = parser.parseFromString(await containerFile.async("text"), "application/xml");
    if (container.querySelector("rootfile")?.getAttribute("full-path") !== "EPUB/content.opf") return false;
    const opf = parser.parseFromString(await packageFile.async("text"), "application/xml");
    const metadata = opf.querySelector("package > metadata");
    const identifier = metadata?.getElementsByTagNameNS("*", "identifier")[0];
    const title = metadata?.getElementsByTagNameNS("*", "title")[0]?.textContent?.replace(/\s+/g, " ").trim();
    return identifier?.textContent === `moyue-auto-${index - 1}` && title === book.title;
  } catch {
    // The book can still be displayed as an independent shelf entry.
    return false;
  }
}

export async function findLegacyVolumeGroups(records: BookRecord[]): Promise<Map<string, LegacyGroup>> {
  const candidates = new Map<string, Candidate[]>();
  for (const book of records) {
    if (book.format !== "epub" || book.groupId || book.sourceKey || !Number.isFinite(book.addedAt)) continue;
    const title = /^(.+) 卷(\d{2,}) · .+$/.exec(book.title);
    const file = /^(.+)-卷(\d{2,})\.epub$/i.exec(book.fileName);
    if (!title || !file || title[2] !== file[2]) continue;
    const index = Number(title[2]);
    if (!Number.isSafeInteger(index) || index < 1) continue;
    const key = JSON.stringify([title[1], file[1]]);
    const group = candidates.get(key);
    const candidate = { book, title: title[1], index };
    if (group) group.push(candidate);
    else candidates.set(key, [candidate]);
  }

  const groups = new Map<string, LegacyGroup>();
  for (const candidatesForTitle of candidates.values()) {
    if (candidatesForTitle.length < 2) continue;
    const verified: Candidate[] = [];
    for (const candidate of candidatesForTitle) {
      if (await generatedByLegacySplitter(candidate)) verified.push(candidate);
    }
    verified.sort((a, b) => a.book.addedAt - b.book.addedAt || a.index - b.index);
    let start = 0;
    while (start < verified.length) {
      let end = start + 1;
      while (end < verified.length && verified[end].book.addedAt - verified[end - 1].book.addedAt <= BATCH_GAP_MS) {
        end += 1;
      }
      const batch = verified.slice(start, end);
      start = end;
      // Duplicate or out-of-order volume numbers make this batch ambiguous.
      if (batch.length < 2 || batch.some((volume, i) => i > 0 && volume.index <= batch[i - 1].index)) continue;
      const first = batch[0];
      const groupId = `${LEGACY_VOLUME_GROUP_PREFIX}${first.book.id}`;
      for (const volume of batch) {
        groups.set(volume.book.id, { groupId, groupTitle: first.title, volumeIndex: volume.index });
      }
    }
  }
  return groups;
}
