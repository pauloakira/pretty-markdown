/*
 * The text under a highlight, for quoting it in the notes from the highlight's own toolbar.
 *
 * A highlight made in this app knows its text (pdf.js keeps the selection's text on it).
 * One read from the file doesn't: its text is read back from the page's text layer, as
 * the characters whose centres fall inside the highlight's boxes.
 */

/** A box on screen, in client pixels. */
export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** A character of the text layer and where it is on screen. */
export interface PlacedChar {
  readonly char: string;
  readonly box: Box;
}

/** Whether `box`'s centre is inside one of `areas`. */
export function centreInside(box: Box, areas: readonly Box[]): boolean {
  const x = (box.left + box.right) / 2;
  const y = (box.top + box.bottom) / 2;
  return areas.some((area) => x >= area.left && x <= area.right && y >= area.top && y <= area.bottom);
}

/**
 * Characters in reading order made into text: a space where the next character starts a
 * new line or sits apart from the last one (separate text-layer spans of one line often
 * have no space between them), and runs of whitespace made one space.
 */
export function joinChars(chars: readonly PlacedChar[]): string {
  let text = "";
  let last: Box | null = null;
  for (const { char, box } of chars) {
    if (last) {
      const height = Math.max(1, last.bottom - last.top);
      const newLine = box.top >= last.bottom - height / 2 || box.right <= last.left;
      const apart = box.left - last.right > height / 4;
      if (newLine || apart) text += " ";
    }
    text += char;
    last = box;
  }
  return text.replace(/\s+/g, " ").trim();
}

/** The characters of `textLayer` whose centres fall inside `areas` (client pixels). */
export function charsInside(textLayer: Element, areas: readonly Box[]): PlacedChar[] {
  if (areas.length === 0) return [];
  const outer: Box = {
    left: Math.min(...areas.map((a) => a.left)),
    top: Math.min(...areas.map((a) => a.top)),
    right: Math.max(...areas.map((a) => a.right)),
    bottom: Math.max(...areas.map((a) => a.bottom)),
  };
  const found: PlacedChar[] = [];
  const range = document.createRange();
  for (const span of textLayer.querySelectorAll("span")) {
    const node = span.firstChild;
    if (!(node instanceof Text) || node.data.length === 0) continue;
    const spanBox = span.getBoundingClientRect();
    if (spanBox.right < outer.left || spanBox.left > outer.right) continue;
    if (spanBox.bottom < outer.top || spanBox.top > outer.bottom) continue;
    for (let i = 0; i < node.data.length; i += 1) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const box = range.getBoundingClientRect();
      if (centreInside(box, areas)) found.push({ char: node.data[i], box });
    }
  }
  return found;
}
