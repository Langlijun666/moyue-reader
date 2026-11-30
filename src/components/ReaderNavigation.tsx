import { Icon, type IconName } from "./Icons";

interface ReaderActionProps {
  icon: IconName;
  label: string;
  text: string;
  expanded: boolean;
  onClick: () => void;
  title?: string;
  disabled?: boolean;
  shortcuts?: string;
}

export function ReaderAction({ icon, label, text, expanded, onClick, title, disabled, shortcuts }: ReaderActionProps) {
  return (
    <button
      type="button"
      className="reader-action"
      aria-label={label}
      aria-expanded={expanded}
      aria-keyshortcuts={shortcuts}
      title={title ?? label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} size={18} />
      <span>{text}</span>
    </button>
  );
}

interface ReaderNavigationProps {
  onBack: () => void;
  tocOpen: boolean;
  onToc: () => void;
  tocDisabled?: boolean;
  searchOpen: boolean;
  onSearch: () => void;
  desktopTools?: boolean;
}

export function ReaderNavigation({
  onBack, tocOpen, onToc, tocDisabled, searchOpen, onSearch, desktopTools,
}: ReaderNavigationProps) {
  return (
    <nav className="reader-nav" aria-label="阅读导航">
      <button type="button" className="icon-button icon-button--quiet" onClick={onBack} aria-label="回到书架" title="回到书架">
        <Icon name="arrow-left" size={20} />
      </button>
      <div className={desktopTools ? "reader-nav__tools desktop-only" : "reader-nav__tools"}>
        <ReaderAction
          icon="list"
          label="目录"
          text="目录"
          expanded={tocOpen}
          onClick={onToc}
          disabled={tocDisabled}
          title={tocDisabled ? "这个 PDF 没有目录" : undefined}
        />
        <ReaderAction
          icon="search"
          label="全文搜索"
          text="搜索"
          expanded={searchOpen}
          onClick={onSearch}
          title="全文搜索 (Ctrl+F)"
          shortcuts="Control+F Meta+F"
        />
      </div>
    </nav>
  );
}
