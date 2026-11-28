import type { BookMeta } from "../types";
import { Modal } from "./Modal";

function volumeLabel(title: string, bookTitle: string): string {
  const prefix = `${title} 卷`;
  if (!bookTitle.startsWith(prefix)) return bookTitle;
  const separator = bookTitle.indexOf("·");
  return separator >= 0 ? bookTitle.slice(separator + 1).trim() : bookTitle;
}

interface VolumePickerProps {
  open: boolean;
  title: string;
  books: BookMeta[];
  onOpen: (book: BookMeta) => void;
  onClose: () => void;
  onManage: () => void;
}

export function VolumePicker({ open, title, books, onOpen, onClose, onManage }: VolumePickerProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      ariaLabel={`${title} 分卷`}
      className="volume-picker"
      layerClassName="modal-backdrop"
    >
      <header className="volume-picker__head">
        <div>
          <h3>{title}</h3>
          <button className="text-button" type="button" onClick={onManage}>管理各卷</button>
        </div>
        <button className="icon-button" onClick={onClose} aria-label="关闭分卷">
          ×
        </button>
      </header>
      <div className="volume-picker__list">
        {books.map((book, index) => (
          <button key={book.id} className="volume-picker__item" onClick={() => onOpen(book)}>
            <span className="volume-picker__number">{String(book.volumeIndex ?? index + 1).padStart(2, "0")}</span>
            <span className="volume-picker__title">{volumeLabel(title, book.title)}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
