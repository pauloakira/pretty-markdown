const NOT_TYPED_IN = ["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"];

/** Where typing goes: a text input, a textarea or editable content (CodeMirror). */
export function isTextField(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly;
  if (el instanceof HTMLInputElement) return !el.readOnly && !NOT_TYPED_IN.includes(el.type);
  return el instanceof HTMLElement && (el.isContentEditable || el.contentEditable === "true");
}
