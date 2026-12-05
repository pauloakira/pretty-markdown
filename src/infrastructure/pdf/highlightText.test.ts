import { describe, expect, it } from "vitest";
import { centreInside, joinChars, type PlacedChar } from "./highlightText";

/** Characters laid out on one line from `left`, 10 px wide each, on line `line`. */
function line(text: string, left: number, lineNo = 0): PlacedChar[] {
  const top = lineNo * 20;
  return [...text].map((char, i) => ({
    char,
    box: { left: left + i * 10, right: left + (i + 1) * 10, top, bottom: top + 16 },
  }));
}

describe("joinChars", () => {
  it("keeps the characters of one run as they are", () => {
    expect(joinChars(line("operator learning", 0))).toBe("operator learning");
  });

  it("joins adjacent spans of one line without a space", () => {
    expect(joinChars([...line("opera", 0), ...line("tor", 50)])).toBe("operator");
  });

  it("puts a space between words set apart on a line", () => {
    expect(joinChars([...line("neural", 0), ...line("operators", 80)])).toBe("neural operators");
  });

  it("puts a space at a line break", () => {
    expect(joinChars([...line("often", 300), ...line("causing", 0, 1)])).toBe("often causing");
  });

  it("makes runs of whitespace one space and trims", () => {
    expect(joinChars(line("  a   b  ", 0))).toBe("a b");
  });

  it("is empty for no characters", () => {
    expect(joinChars([])).toBe("");
  });
});

describe("centreInside", () => {
  const areas = [{ left: 0, top: 0, right: 100, bottom: 20 }];

  it("takes a character whose centre is inside", () => {
    expect(centreInside({ left: 90, top: 2, right: 110, bottom: 18 }, areas)).toBe(true);
  });

  it("leaves one whose centre is outside, even if it overlaps", () => {
    expect(centreInside({ left: 95, top: 2, right: 115, bottom: 18 }, areas)).toBe(false);
  });
});
