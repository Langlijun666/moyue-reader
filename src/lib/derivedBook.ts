import JSZip from "jszip";
import type { BookMeta, BookRecord, VolumeIdentity } from "../types";
import { getBook } from "./db";
import { sha256Hex } from "./epub";
import { LEGACY_VOLUME_GROUP_PREFIX } from "./legacyVolumes";

function volumeNumber(title: string): number {
  return Number(title.match(/\s卷\s*(\d+)/)?.[1] ?? 0);
}

// Compare the ordered documents and the OPF positions used by existing CFIs.
// ZIP timestamps, compression and the OPF/navigation file names can differ.
async function spineFingerprint(data: ArrayBuffer, split: boolean): Promise<string | undefined> {
  try {
    const zip = await JSZip.loadAsync(data);
    const parser = new DOMParser();
    const container = parser.parseFromString(await zip.file("META-INF/container.xml")!.async("text"), "application/xml");
    const opfPath = container.querySelector("rootfile")?.getAttribute("full-path");
    if (!opfPath) return;
    const opf = parser.parseFromString(await zip.file(opfPath)!.async("text"), "application/xml");
    const spine = opf.querySelector("package > spine");
    const identifier = opf.getElementsByTagNameNS("*", "identifier")[0]?.textContent ?? "";
    if (!spine?.parentElement || (split && !/^moyue-(?:auto|split)-\d+$/.test(identifier))) return;
    const items = new Map([...opf.querySelectorAll("manifest > item")].map(
      (item) => [item.getAttribute("id"), item.getAttribute("href")],
    ));
    const chapters: string[] = [];
    for (const ref of spine.querySelectorAll("itemref")) {
      const id = ref.getAttribute("idref");
      const href = items.get(id);
      if (!href || (!split && !/^chapters\/ch\d+\.xhtml$/.test(href))) return;
      const path = new URL(href, `https://book.invalid/${opfPath}`).pathname.slice(1);
      const item = zip.file(path) ?? zip.file(decodeURIComponent(path));
      if (!item) return;
      chapters.push(`${id}:${await sha256Hex(await item.async("arraybuffer"))}`);
    }
    if (chapters.length) {
      return JSON.stringify([[...spine.parentElement.children].indexOf(spine), chapters]);
    }
  } catch {
    // A corrupt or unrelated legacy file cannot establish an identity match.
  }
}

export async function findDerivedBook(
  library: BookMeta[],
  sourceKey: string,
  info: Pick<BookMeta, "title" | "author">,
  data: ArrayBuffer,
  volume?: VolumeIdentity,
): Promise<BookRecord | undefined> {
  const mapped = library.find((book) => book.sourceKey === sourceKey);
  const known = await getBook(mapped?.id ?? sourceKey);
  if (known) return known;

  const candidates = library.filter((book) =>
    !book.sourceKey && (!book.groupId || book.groupId.startsWith(LEGACY_VOLUME_GROUP_PREFIX)) &&
    book.format === "epub" && book.author === info.author &&
    (volume
      ? book.title.startsWith(`${volume.groupTitle} 卷`) && volumeNumber(book.title) === volume.volumeIndex
      : book.title === info.title),
  );
  if (!candidates.length) return;
  const fingerprint = await spineFingerprint(data, Boolean(volume));
  if (!fingerprint) return;
  for (const candidate of candidates) {
    const record = await getBook(candidate.id);
    if (record && await spineFingerprint(record.data, Boolean(volume)) === fingerprint) return record;
  }
}
