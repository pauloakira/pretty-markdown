import { describe, expect, it } from "vitest";
import { isTextField } from "./textField";

function el(tag: string, props: Record<string, unknown> = {}): HTMLElement {
  return Object.assign(document.createElement(tag), props);
}

describe("isTextField", () => {
  it("counts a note's textarea and text inputs", () => {
    expect(isTextField(el("textarea"))).toBe(true);
    expect(isTextField(el("input"))).toBe(true);
    expect(isTextField(el("input", { type: "search" }))).toBe(true);
  });

  it("counts editable content (the Markdown editor)", () => {
    expect(isTextField(el("div", { contentEditable: "true" }))).toBe(true);
  });

  it("leaves out buttons, checkboxes, read-only fields and plain elements", () => {
    expect(isTextField(el("button"))).toBe(false);
    expect(isTextField(el("input", { type: "checkbox" }))).toBe(false);
    expect(isTextField(el("textarea", { readOnly: true }))).toBe(false);
    expect(isTextField(el("div"))).toBe(false);
    expect(isTextField(null)).toBe(false);
  });
});
