import { useLayoutEffect, useRef, type ReactNode, type TouchEvent } from "react";
import { IS_ANDROID } from "../lib/platform";
import { usePanelPresence } from "../lib/motion";

interface ModalProps {
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  layerClassName?: string;
  className?: string;
  children: ReactNode;
}

interface ModalEntry {
  dialog: HTMLElement;
  returnFocus: HTMLElement | null;
}

const openDialogs: ModalEntry[] = [];
const topDialog = () => openDialogs[openDialogs.length - 1];

function updateDialogStack() {
  const top = topDialog()?.dialog ?? null;
  for (const { dialog } of openDialogs) {
    dialog.inert = top !== dialog && !dialog.contains(top);
  }
}

function isVisible(element: HTMLElement): boolean {
  return element.isConnected && element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === "visible" && !element.closest("[inert]");
}

function tabStops(dialog: HTMLElement): HTMLElement[] {
  return [...dialog.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]")].filter(
    (element) => element.tabIndex >= 0 && !element.matches(":disabled") && isVisible(element),
  );
}

function focusDialog(dialog: HTMLElement) {
  const initial = dialog.querySelector<HTMLElement>("[data-modal-autofocus]");
  (initial && !initial.matches(":disabled") && isVisible(initial) ? initial : tabStops(dialog)[0] ?? dialog).focus();
}

export function Modal({
  open,
  onClose,
  ariaLabel,
  layerClassName = "modal-backdrop",
  className,
  children,
}: ModalProps) {
  const sheetRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  const dragRef = useRef({ active: false, startY: 0, dy: 0 });
  const { mounted, closing } = usePanelPresence(open);

  useLayoutEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useLayoutEffect(() => {
    const dialog = sheetRef.current;
    if (!open || !dialog) return;
    const previous = document.activeElement;
    const entry: ModalEntry = { dialog, returnFocus: previous instanceof HTMLElement ? previous : null };
    openDialogs.push(entry);
    updateDialogStack();
    focusDialog(dialog);

    const guardFocus = (event: FocusEvent) => {
      if (topDialog() === entry && event.target instanceof Node && !dialog.contains(event.target)) focusDialog(dialog);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (topDialog() !== entry || event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
      } else if (event.key === "Tab") {
        const stops = tabStops(dialog);
        const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
        const active = document.activeElement;
        if (!stops.length || active === edge || !stops.some((element) => element === active)) {
          event.preventDefault();
          (stops[event.shiftKey ? stops.length - 1 : 0] ?? dialog).focus();
        }
      }
    };
    document.addEventListener("focusin", guardFocus);
    document.addEventListener("keydown", onKeyDown, true);

    return () => {
      document.removeEventListener("focusin", guardFocus);
      document.removeEventListener("keydown", onKeyDown, true);
      const wasTop = topDialog() === entry;
      const index = openDialogs.indexOf(entry);
      const next = openDialogs[index + 1];
      if (next?.returnFocus && dialog.contains(next.returnFocus)) next.returnFocus = entry.returnFocus;
      openDialogs.splice(index, 1);
      dialog.inert = false;
      updateDialogStack();
      if (!wasTop) return;
      const underlying = topDialog()?.dialog;
      if (entry.returnFocus && isVisible(entry.returnFocus) && (!underlying || underlying.contains(entry.returnFocus))) {
        entry.returnFocus.focus({ preventScroll: true });
      }
      if (underlying && !underlying.contains(document.activeElement)) focusDialog(underlying);
    };
  }, [open]);

  if (!mounted) return null;

  const finishDrag = (close: boolean) => {
    const sheet = sheetRef.current;
    if (!sheet) return;
    sheet.style.transition = "transform 200ms ease, opacity 200ms ease";
    if (close) {
      sheet.style.transform = "translateY(100%)";
      sheet.style.opacity = "0";
      window.setTimeout(onClose, 190);
    } else {
      sheet.style.transform = "translateY(0)";
      sheet.style.opacity = "1";
    }
  };

  const startDrag = (event: TouchEvent<HTMLDivElement>) => {
    if (!IS_ANDROID) return;
    const touch = event.touches[0];
    if (!touch || !sheetRef.current) return;
    dragRef.current = { active: true, startY: touch.clientY, dy: 0 };
    sheetRef.current.style.transition = "none";
    sheetRef.current.style.animation = "none";
  };

  const moveDrag = (event: TouchEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag.active) return;
    const touch = event.touches[0];
    if (!touch) return;
    drag.dy = Math.max(0, touch.clientY - drag.startY);
    if (sheetRef.current) {
      sheetRef.current.style.transform = `translateY(${drag.dy}px)`;
    }
  };

  const endDrag = () => {
    const drag = dragRef.current;
    if (!drag.active) return;
    drag.active = false;
    finishDrag(drag.dy > 90);
  };

  return (
    <div
      className={`modal-layer ${layerClassName}`}
      data-closing={closing}
      data-desktop-motion={!IS_ANDROID}
      inert={closing}
      onMouseDown={(event) => {
        if (topDialog()?.dialog === sheetRef.current) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <section
        ref={sheetRef}
        className={className}
        role="dialog"
        aria-label={ariaLabel}
        aria-modal="true"
        tabIndex={-1}
        onKeyDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div
          className="modal-grip"
          aria-hidden="true"
          onTouchStart={startDrag}
          onTouchMove={moveDrag}
          onTouchEnd={endDrag}
          onTouchCancel={() => {
            dragRef.current.active = false;
            finishDrag(false);
          }}
        />
        {children}
      </section>
    </div>
  );
}
