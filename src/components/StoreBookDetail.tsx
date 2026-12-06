import { useEffect, useState } from "react";
import { loadBookDetail, openStorePage } from "../lib/onlineStore";
import { storeCover, storeShelfLabel, storeSourceLabel, type StoreEntry, type StoreShelfStatus } from "../lib/storeCatalog";
import type { StoreDownloadJob } from "../lib/useStoreDownloads";
import { Icon } from "./Icons";
import { Modal } from "./Modal";
import { StoreJobStatus } from "./StoreDownloadPanel";
import type { ShelfSerialControls } from "./FullShelf";

interface StoreBookDetailProps {
  book: StoreEntry;
  shelf?: StoreShelfStatus;
  serial?: ShelfSerialControls;
  onLinkLegacy?: () => void;
  saved: boolean;
  wishlistError: boolean;
  busy: boolean;
  job?: StoreDownloadJob;
  onClose: () => void;
  onToggleSaved: (entry: StoreEntry) => void;
  onRead: () => void;
  onDownload: (entry: StoreEntry, openAfter: boolean) => void;
  onCancel: (job: StoreDownloadJob) => void;
  onRetry: (job: StoreDownloadJob) => void;
  onDismiss: (job: StoreDownloadJob) => void;
}

export function StoreBookDetail({
  book, shelf, serial, onLinkLegacy, saved, wishlistError, busy, job, onClose, onToggleSaved, onRead, onDownload, onCancel, onRetry, onDismiss,
}: StoreBookDetailProps) {
  const [detail, setDetail] = useState(book);
  const [loading, setLoading] = useState(book.source === "online");
  const [error, setError] = useState(false);

  useEffect(() => {
    if (book.source !== "online") return;
    let ignore = false;
    void loadBookDetail(book).then(
      (entry) => { if (!ignore) setDetail({ ...entry, id: book.id, source: book.source }); },
      () => { if (!ignore) setError(true); },
    ).finally(() => { if (!ignore) setLoading(false); });
    return () => { ignore = true; };
  }, [book]);

  const cover = storeCover(detail);
  const ready = shelf && shelf.imported === shelf.total;
  const intro = detail.source === "online" ? detail.intro : detail.source === "wenku8" ? detail.summary : undefined;

  return (
    <Modal open onClose={onClose} ariaLabel={`${detail.title} 详情`} layerClassName="store-sheet" className="store-sheet__panel">
        <button type="button" className="icon-button store-sheet__close" aria-label="关闭详情" onClick={onClose}><Icon name="x" size={18} /></button>
        <div className="store-sheet__cover">
          {cover ? <img src={cover} alt="" referrerPolicy="no-referrer" /> : <span>{detail.title}</span>}
        </div>
        <div className="store-sheet__body">
          <span className="eyebrow">{storeSourceLabel(detail.source)}</span>
          <h2>{detail.title}</h2>
          <p className="store-sheet__author">{detail.author || "作者未知"}</p>
          {detail.source === "online" ? (
            <p className="store-sheet__meta">
              {detail.chapterCount ? `目录 ${detail.chapterCount >= 1000 ? "1000+" : detail.chapterCount} 章`
                : loading ? "目录读取中…" : "目录未知"}
              {detail.status ? ` · ${detail.status}` : ""}
              {detail.latest ? ` · 最新 ${detail.latest}` : ""}
            </p>
          ) : null}
          {detail.source === "wenku8" && detail.updated ? <p className="store-sheet__meta">更新 {detail.updated}</p> : null}
          {error ? <p className="store-sheet__error">简介暂时无法加载。</p> : null}
          {intro ? <p className="store-sheet__intro">{intro}</p> : null}
          {shelf ? <p className="store-sheet__notice">{storeShelfLabel(shelf)}</p> : null}
          {shelf && !ready && detail.source !== "gutenberg" ? (
            <p className="store-sheet__notice">下载齐分卷后，可以开启追更。</p>
          ) : null}
          {!shelf && onLinkLegacy ? (
            <p className="store-sheet__notice">书架中已有同名旧版。关联时会联网核对正文，匹配后在原书上开启追更。</p>
          ) : null}
          <div className="store-sheet__actions">
            {shelf ? <button type="button" className="button button--primary" onClick={onRead}>
              <Icon name="book" size={16} />{ready ? "打开阅读" : "阅读已入库的卷"}
            </button> : null}
            {!shelf ? <button type="button" className="button button--primary" disabled={busy}
              onClick={() => onDownload(detail, true)}>
              <Icon name="download" size={16} />{detail.source === "wenku8" ? "下载 EPUB 并阅读" : "下载并阅读"}
            </button> : null}
            {!ready && job?.phase !== "partial" ? <button type="button" className="button button--ghost" disabled={busy}
              onClick={() => onDownload(detail, false)}>{shelf ? "继续下载" : "只放进书架"}</button> : null}
            {!shelf && onLinkLegacy ? (
              <button type="button" className="button button--ghost" disabled={busy} onClick={onLinkLegacy}>
                <Icon name="bookmark" size={15} />关联书架旧版
              </button>
            ) : null}
            {serial ? <>
              <button type="button" className="button button--ghost" aria-pressed={serial.following}
                onClick={serial.onToggle}>{serial.following ? "取消追更" : "开启追更"}</button>
              {serial.following && <button type="button" className="button button--ghost"
                disabled={busy || serial.checking} onClick={serial.updateLabel ? serial.onUpdate : serial.onCheck}>
                {serial.updating ? "正在更新…" : serial.checking ? "正在检查…" :
                  serial.updateLabel === "书源有更新" ? "获取更新" : serial.updateLabel ?? "检查章节更新"}
              </button>}
            </> : null}
            <button type="button" className="button button--ghost" aria-pressed={saved} onClick={() => onToggleSaved(detail)}>
              <Icon name="bookmark" size={15} />{saved ? "取消想读" : "加入想读"}
            </button>
            {detail.source === "online" ? <button type="button" className="button button--ghost desktop-only"
              onClick={() => void openStorePage(detail.url)}>在原站打开</button> : null}
          </div>
          {wishlistError ? <p className="store-sheet__error" role="alert">未能保存想读列表，请重试。</p> : null}
          {serial?.error && serial.error !== job?.error ? <p className="store-sheet__error" role="status">{serial.error}</p> : null}
          {busy && job?.phase !== "active" && !ready ? <p className="store-sheet__notice">此书源还有其他下载任务。</p> : null}
          {job ? <StoreJobStatus job={job} onCancel={onCancel} onRetry={onRetry} onDismiss={onDismiss} canRetry={!busy} /> : null}
        </div>
    </Modal>
  );
}
