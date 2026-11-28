import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icons";
import { GutenbergStore } from "./GutenbergStore";
import { BookStore } from "./BookStore";
import { Wenku8Store } from "./Wenku8Store";
import type { StoreImportProps } from "../lib/storeDownloads";

interface OnlineLibraryProps extends StoreImportProps {
  open: boolean;
  onClose: () => void;
}

type StoreSource = "online" | "gutenberg" | "wenku8";

const SOURCES: { id: StoreSource; label: string }[] = [
  { id: "online", label: "线上书城" },
  { id: "gutenberg", label: "公版书" },
  { id: "wenku8", label: "轻小说文库" },
];

export function OnlineLibrary({ open, onClose, onImport, onOpenBook }: OnlineLibraryProps) {
  const [source, setSource] = useState<StoreSource>("online");
  const [visited, setVisited] = useState<StoreSource[]>([]);
  const current = useRef({ open, source, onOpenBook });
  current.current = { open, source, onOpenBook };

  useEffect(() => {
    if (open) setVisited((previous) => previous.includes(source) ? previous : [...previous, source]);
  }, [open, source]);

  const openFrom = (requested: StoreSource) => (id: string) => {
    const state = current.current;
    if (state.open && state.source === requested) state.onOpenBook(id);
  };

  return (
    <section className="online-store" role="dialog" aria-label="书城" hidden={!open} style={open ? undefined : { display: "none" }}>
      <header className="online-store__head">
        <div className="store-source" role="tablist" aria-label="书城来源">
          {SOURCES.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={source === item.id}
              className={source === item.id ? "is-active" : ""}
              onClick={() => setSource(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="返回书架">
          <Icon name="x" size={18} />
        </button>
      </header>

      {visited.map((id) => {
        const props = { onImport, onOpenBook: openFrom(id) };
        return (
          <div key={id} hidden={source !== id} style={{ display: source === id ? "contents" : "none" }}>
            {id === "online" ? <BookStore {...props} /> :
              id === "gutenberg" ? <GutenbergStore {...props} /> : <Wenku8Store {...props} />}
          </div>
        );
      })}
    </section>
  );
}
