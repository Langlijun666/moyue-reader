import type { PageEffect } from "../types";

export type PageDirection = "prev" | "next";

export interface PageMotion {
  cancel(): void;
  finished: Promise<void>;
}

function groupAnimations(animations: Animation[]): PageMotion | undefined {
  if (!animations.length) return;
  return {
    cancel: () => animations.forEach((animation) => animation.cancel()),
    finished: Promise.all(animations.map((animation) => animation.finished)).then(() => {}, () => {}),
  };
}

// Capture only the outgoing viewport. epub.js needs animation frames (including
// during chapter loads), so navigation must run AFTER the synchronous update.
export function capturePageCurl(viewer: HTMLElement, direction: PageDirection, paper: string) {
  if (!document.startViewTransition || !CSS.supports("view-transition-name", "reader-page")) return;
  const root = document.documentElement;
  let active = true;
  let backing: HTMLElement | undefined;
  const reader = viewer.closest<HTMLElement>(".reader--custom-bg");
  if (reader?.style.backgroundImage) {
    // The wallpaper belongs to the reader, outside the captured element. Paint
    // the same crop behind the transparent EPUB for the single capture frame.
    const outer = reader.getBoundingClientRect();
    const inner = viewer.getBoundingClientRect();
    backing = document.createElement("div");
    backing.ariaHidden = "true";
    Object.assign(backing.style, {
      position: "absolute", pointerEvents: "none", background: getComputedStyle(reader).background,
      left: `${outer.left - inner.left}px`, top: `${outer.top - inner.top}px`,
      width: `${outer.width}px`, height: `${outer.height}px`,
    });
    viewer.prepend(backing);
  }

  root.dataset.readerTurn = direction;
  root.style.setProperty("--turn-paper", paper);
  viewer.dataset.capturePage = "";
  const endCapture = () => {
    if (!active) return;
    delete viewer.dataset.capturePage;
    backing?.remove();
  };
  const cleanup = () => {
    if (!active) return;
    endCapture();
    active = false;
    delete root.dataset.readerTurn;
    delete root.dataset.turnPlaying;
    root.style.removeProperty("--turn-paper");
  };
  try {
    const transition = document.startViewTransition(endCapture);
    return {
      ready: transition.ready.then(() => active, () => false),
      play() { if (active) root.dataset.turnPlaying = ""; },
      cancel() { transition.skipTransition(); cleanup(); },
      finished: transition.finished.then(cleanup, cleanup),
    };
  } catch {
    cleanup();
    return;
  }
}

export function animateArrival(viewer: HTMLElement, effect: PageEffect, direction: PageDirection): PageMotion | undefined {
  if (effect === "none") return;
  const next = direction === "next";
  let animation: Animation;
  switch (effect) {
    case "slide":
      animation = viewer.animate([
        { transform: `translateX(${next ? 24 : -24}px)` }, { transform: "none" },
      ], { duration: 130, easing: "cubic-bezier(.16,.76,.24,1)" });
      break;
    case "fade":
      animation = viewer.animate([{ opacity: 0.73 }, { opacity: 1 }], { duration: 105, easing: "ease-out" });
      break;
    case "zoom": {
      // epub.js measures the container and view rectangles to save the reading
      // position. Scaling either introduces a larger error with every column.
      // Scale only the visible ink and its highlights around the screen center.
      const page = viewer.getBoundingClientRect();
      const animations: Animation[] = [];
      for (const layer of viewer.querySelectorAll(".epub-view > iframe, .epub-view > svg")) {
        const rect = layer.getBoundingClientRect();
        if (!rect.width || !rect.height || rect.right <= page.left || rect.left >= page.right ||
            rect.bottom <= page.top || rect.top >= page.bottom) continue;
        const origin = `${page.left + page.width / 2 - rect.left}px ${page.top + page.height / 2 - rect.top}px`;
        animations.push(layer.animate([
          { transformOrigin: origin, transform: `scale(${next ? 0.987 : 1.013})`, opacity: 0.88 },
          { transformOrigin: origin, transform: "none", opacity: 1 },
        ], { duration: 155, easing: "cubic-bezier(.2,.68,.25,1)" }));
      }
      return groupAnimations(animations);
    }
    default:
      // Older WebViews can still give a directional cue without copying an EPUB.
      animation = viewer.animate([
        { transform: `translateX(${next ? 60 : -60}%)`, opacity: 0 },
        { opacity: 0.75, offset: 0.32 },
        { transform: `translateX(${next ? -60 : 60}%)`, opacity: 0 },
      ], { pseudoElement: "::after", duration: 195, easing: "ease-in-out" });
  }
  return groupAnimations([animation]);
}
