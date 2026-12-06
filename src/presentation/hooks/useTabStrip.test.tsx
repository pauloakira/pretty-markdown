import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTabStrip } from "./useTabStrip";

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

/** A strip whose content is `scrollWidth` wide in a `clientWidth` box, scrolled to `scrollLeft`. */
function strip(scrollWidth: number, clientWidth: number, scrollLeft = 0): HTMLElement {
  const list = document.createElement("div");
  Object.defineProperty(list, "scrollWidth", { value: scrollWidth });
  Object.defineProperty(list, "clientWidth", { value: clientWidth });
  list.scrollLeft = scrollLeft;
  return list;
}

function edges(list: HTMLElement) {
  let result: ReturnType<typeof useTabStrip> | null = null;
  function Probe() {
    result = useTabStrip({ current: list }, null, 0);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe />));
  act(() => root.unmount());
  return result;
}

describe("useTabStrip's faded edges", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("fades the end while tabs are hidden past it", () => {
    expect(edges(strip(1600, 1278))).toEqual({ start: false, end: true, scrolls: true });
  });

  it("fades the start once the strip is scrolled", () => {
    expect(edges(strip(1600, 1278, 322))).toEqual({ start: true, end: false, scrolls: true });
  });

  it("ignores the pixel or two that shrunk tabs round to", () => {
    // Seen on an iPad: 1280 of tabs in a 1278 strip kept a fade over the last tab.
    expect(edges(strip(1280, 1278))).toEqual({ start: false, end: false, scrolls: false });
  });

  it("doesn't scroll when the tabs fit", () => {
    // A scrolling strip is a native scroll layer on iPadOS, which sometimes went blank.
    expect(edges(strip(1278, 1278))).toEqual({ start: false, end: false, scrolls: false });
  });
});
