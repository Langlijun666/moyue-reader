export type ThemeName =
  | "paper"
  | "night"
  | "sepia"
  | "jade"
  | "rose"
  | "ocean"
  | "dusk"
  | "forest"
  | "midnight"
  | "custom";

export type FontFamily = "serif" | "sans";

export type FontWeight = 300 | 400 | 500 | 700;

export type ReadingMode = "paginated" | "scroll";

export type PageEffect = "sweep" | "curl" | "slide" | "fade" | "zoom" | "none";

export type ShelfView = "sidebar" | "full";

export type LibrarySort = "recent" | "author" | "series" | "added";

export type BookFormat = "epub" | "txt" | "pdf";

export type ImportResult =
  | { status: "added" | "updated" | "skipped"; count: number; bookId: string }
  | { status: "failed"; message: string };

export interface VolumeIdentity {
  sourceKey: string;
  groupId: string;
  groupTitle: string;
  volumeIndex: number;
}

export type StoreSource = "online" | "gutenberg" | "wenku8";

export interface StoreBookLink {
  source: StoreSource;
  id: string;
  title?: string;
  revision?: string;
  part: number;
  total: number;
  group?: string;
}

export interface ReaderSettings {
  theme: ThemeName;
  fontSize: number;
  lineHeight: number;
  fontFamily: FontFamily;
  fontWeight: FontWeight;
  readingMode: ReadingMode;
  pageEffect: PageEffect;
  shelfView: ShelfView;
  margin: number;
  paragraphSpacing: number;
  columns: 1 | 2;
  vertical: boolean;
  customFontId?: string;
  customFontName?: string;
  customBackground: string;
  customText: string;
  customAccent: string;
  backgroundImageId?: string;
  backgroundImageName?: string;
  backgroundDim: number;
}

export interface BookMeta {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  cover?: string;
  fileName: string;
  size: number;
  series?: string;
  deletedAt?: number;
  description?: string;
  addedAt: number;
  lastOpenedAt: number;
  sourceKey?: string;
  storeLinks?: StoreBookLink[];
  groupId?: string;
  groupTitle?: string;
  volumeIndex?: number;
  volumeCount?: number;
}

export interface Progress {
  cfi: string;
  percent: number;
  chapter: string;
  updatedAt: number;
  txtLayout?: number;
}

export interface TocEntry {
  href: string;
  label: string;
  cfi?: string;
  children?: TocEntry[];
}

export interface SearchResult {
  id: string;
  sectionIndex: number;
  href: string;
  chapter: string;
  snippet: string;
  occurrence: number;
  query: string;
}

export interface BookRecord extends BookMeta {
  data: ArrayBuffer;
}
