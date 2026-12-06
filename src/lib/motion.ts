import { useLayoutEffect, useState } from "react";
import { IS_ANDROID } from "./platform";

export function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function usePanelPresence(open: boolean) {
  const [present, setPresent] = useState(open);
  useLayoutEffect(() => {
    if (open || IS_ANDROID || prefersReducedMotion()) {
      setPresent(open);
      return;
    }
    if (!present) return;
    const timer = window.setTimeout(() => setPresent(false), 140);
    return () => window.clearTimeout(timer);
  }, [open, present]);

  return { mounted: open || present, closing: !open && present };
}
