import { useEffect, useLayoutEffect, useState, type RefObject } from "react";

/** Space kept between the active tab and the strip's edge when scrolling it into view. */
const REVEAL_MARGIN = 32;

/**
 * Hidden width below which an edge doesn't count as overflowing. Tabs shrunk to fit
 * round to a strip a pixel or two wider than its box (1280 in 1278 on an iPad), which
 * otherwise kept the end fade on over the last tab.
 */
const OVERFLOW_SLACK = 2;

function edgesOf(list: HTMLElement): StripOverflow {
  const max = list.scrollWidth - list.clientWidth;
  return {
    start: list.scrollLeft > OVERFLOW_SLACK,
    end: list.scrollLeft < max - OVERFLOW_SLACK,
    scrolls: max > OVERFLOW_SLACK,
  };
}

function same(a: StripOverflow, b: StripOverflow): boolean {
  return a.start === b.start && a.end === b.end && a.scrolls === b.scrolls;
}

interface StripOverflow {
  /** There are tabs scrolled out of view on the left / right. */
  start: boolean;
  end: boolean;
  /**
   * The tabs really don't fit, so the strip must scroll. When they fit, the strip is
   * kept from scrolling at all (see `.tabbar__list--fits`).
   */
  scrolls: boolean;
}

/**
 * Behavior for the horizontally-scrolling tab strip, whose scrollbar is hidden:
 * - a vertical mouse wheel scrolls it sideways (trackpads already scroll horizontally);
 * - the active tab is scrolled into view whenever it changes (or the tabs do);
 * - reports which edges have hidden tabs, so they can be faded, and whether the strip
 *   needs to scroll at all.
 *
 * `layoutKey` should change whenever the strip's contents may have changed size
 * (e.g. the workspace snapshot).
 */
export function useTabStrip(
  listRef: RefObject<HTMLElement | null>,
  activeTabId: string | null,
  layoutKey: unknown,
): StripOverflow {
  const [overflow, setOverflow] = useState<StripOverflow>({
    start: false,
    end: false,
    scrolls: false,
  });

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;

    const measure = () => {
      const next = edgesOf(list);
      setOverflow((prev) => (same(prev, next) ? prev : next));
    };
    const onWheel = (e: WheelEvent) => {
      if (list.scrollWidth <= list.clientWidth) return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return; // already horizontal
      e.preventDefault();
      list.scrollLeft += e.deltaY;
    };

    measure();
    list.addEventListener("scroll", measure, { passive: true });
    list.addEventListener("wheel", onWheel, { passive: false });
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => {
      list.removeEventListener("scroll", measure);
      list.removeEventListener("wheel", onWheel);
      observer.disconnect();
    };
  }, [listRef]);

  // Keep the active tab visible. Manual scrollLeft math rather than scrollIntoView, which
  // doesn't reliably move nested overflow containers in WKWebView.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || activeTabId === null) return;
    const tab = list.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeTabId)}"]`);
    if (tab) {
      const strip = list.getBoundingClientRect();
      const r = tab.getBoundingClientRect();
      if (r.left < strip.left + REVEAL_MARGIN) {
        list.scrollLeft -= strip.left + REVEAL_MARGIN - r.left;
      } else if (r.right > strip.right - REVEAL_MARGIN) {
        list.scrollLeft += r.right - (strip.right - REVEAL_MARGIN);
      }
    }
    // Contents changed size: re-check the fades even if nothing scrolled.
    const next = edgesOf(list);
    setOverflow((prev) => (same(prev, next) ? prev : next));
  }, [listRef, activeTabId, layoutKey]);

  return overflow;
}
