import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { createPdfDocument } from "./domain/entities/Document";
import { readExcerpts } from "./domain/values/NotesFile";
import {
  button,
  launch,
  makeContainer,
  NOTES,
  settle,
  shortcut,
  useAppHarness,
  type TestContainer,
} from "./test/appHarness";

/*
 * Add to notes from a PDF tab (docs/RESEARCH_READER.md, R1): the selected passage goes to
 * "Notes/<name>.notes.md" beside the PDF and is highlighted. The fake viewer stands in for
 * pdf.js; its `selection` is what the reader has selected.
 */

vi.mock("@tauri-apps/api/core", async () => (await import("./test/tauriMock")).tauriCore);
vi.mock("@tauri-apps/api/event", async () => (await import("./test/tauriMock")).tauriEvent);

useAppHarness();

const PDF = "/papers/quad/paper.pdf";
const NOTES_PATH = "/papers/quad/Notes/paper.notes.md";

async function openPdf(app: TestContainer) {
  await act(async () => app.tabManager.openDocument(createPdfDocument(PDF)));
  await settle();
  return app.pdfViewer.mounts[app.pdfViewer.mounts.length - 1];
}

const notice = () => document.querySelector(".notes-notice")?.textContent ?? null;

describe("Add to notes", () => {
  it("starts the notes file beside the PDF with the selected passage, and highlights it", async () => {
    const app = makeContainer();
    await launch(app);
    const viewer = await openPdf(app);
    viewer.selection = { page: 4, text: "Gauss–Legendre nodes are\nthe roots of P_n." };

    await act(async () => button("Add to notes").click());
    await settle();

    expect(readExcerpts(NOTES.get(NOTES_PATH) ?? "")).toEqual([
      {
        heading: "Unsorted",
        excerpt: {
          id: "888888",
          source: "../paper.pdf",
          page: 4,
          text: "Gauss–Legendre nodes are the roots of P_n.",
          color: "yellow",
          rect: [72, 668, 300, 680], // where the fake viewer put the highlight
        },
      },
    ]);
    expect(viewer.highlighted).toEqual(["yellow"]);
    expect(notice()).toBeNull(); // the quote shows in the Notes panel instead
  });

  it("adds with ⌘E too, without switching the PDF to edit mode", async () => {
    const app = makeContainer();
    await launch(app);
    const viewer = await openPdf(app);
    viewer.selection = { page: 1, text: "First." };

    await act(async () => shortcut("KeyE"));
    await settle();

    expect(readExcerpts(NOTES.get(NOTES_PATH) ?? "").map((f) => f.excerpt.text)).toEqual(["First."]);
    expect(app.tabManager.getSnapshot().tabs[0].viewState.mode).toBe("reader"); // not edit mode
  });

  it("asks for a selection when nothing is selected, and writes nothing", async () => {
    const app = makeContainer();
    await launch(app);
    await openPdf(app);

    await act(async () => button("Add to notes").click());
    await settle();

    expect(NOTES.has(NOTES_PATH)).toBe(false);
    expect(notice()).toContain("Select some text in the PDF first");
  });

  it("deleting a quoted highlight offers to remove its quote too", async () => {
    const app = makeContainer();
    await launch(app);
    const viewer = await openPdf(app);
    viewer.selection = { page: 3, text: "Keep or not." };
    await act(async () => button("Add to notes").click());
    await settle();
    viewer.selection = { page: 3, text: "Stays." };
    await act(async () => button("Add to notes").click());
    await settle();

    await act(async () => viewer.deleteHighlightItself(viewer.places[0]));
    await settle();
    expect(notice()).toContain("That highlight is quoted in paper.notes.md");
    await act(async () => button("Remove the quote").click());
    await settle();

    expect(readExcerpts(NOTES.get(NOTES_PATH) ?? "").map((f) => f.excerpt.text)).toEqual(["Stays."]);
    expect(notice()).toBeNull();
  });

  it("keeps the quote when asked, and says nothing for a highlight that isn't quoted", async () => {
    const app = makeContainer();
    await launch(app);
    const viewer = await openPdf(app);
    viewer.selection = { page: 3, text: "Still here." };
    await act(async () => button("Add to notes").click());
    await settle();

    await act(async () => viewer.deleteHighlightItself(viewer.places[0]));
    await settle();
    await act(async () => button("Keep").click());
    await settle();
    expect(readExcerpts(NOTES.get(NOTES_PATH) ?? "").map((f) => f.excerpt.text)).toEqual(["Still here."]);
    expect(notice()).toBeNull();

    await act(async () => viewer.deleteHighlightItself({ page: 3, rect: [72, 100, 300, 112] }));
    await settle();
    expect(notice()).toBeNull();
  });

  it("opens the Notes panel beside the page, with the new quote's note ready to write", async () => {
    const app = makeContainer();
    await launch(app);
    const viewer = await openPdf(app);
    viewer.selection = { page: 2, text: "Read me later." };
    await act(async () => button("Add to notes").click());
    await settle();

    const { tabs, activeTabId } = app.tabManager.getSnapshot();
    expect(tabs).toHaveLength(1);
    expect(tabs.find((t) => t.id === activeTabId)?.document.path).toBe(PDF);
    const card = document.querySelector(".notes-panel .excerpt-card");
    expect(card?.querySelector("blockquote.excerpt p")?.textContent).toBe("Read me later.");
    expect(card?.querySelector(".excerpt__source")?.textContent).toBe("↗ p. 2 · paper");
    expect(card?.classList.contains("excerpt-card--new")).toBe(true);
    expect(document.activeElement).toBe(card?.querySelector("textarea"));
  });

  it("Note in a highlight's toolbar quotes it in its colour and opens its note", async () => {
    const app = makeContainer();
    await launch(app);
    const viewer = await openPdf(app);
    const place = { page: 2, rect: [72, 600, 300, 640] as [number, number, number, number] };

    await act(async () =>
      viewer.noteOnHighlight({ passage: { page: 2, text: "A posteriori estimates." }, place, color: "green" }),
    );
    await settle();

    expect(readExcerpts(NOTES.get(NOTES_PATH) ?? "").map((f) => f.excerpt)).toEqual([
      {
        id: "888888",
        source: "../paper.pdf",
        page: 2,
        text: "A posteriori estimates.",
        color: "green",
        rect: place.rect,
      },
    ]);
    expect(viewer.highlighted).toEqual([]); // it was highlighted already
    const card = document.querySelector(".excerpt-card");
    expect(card?.classList.contains("excerpt-card--editing")).toBe(true);
    expect(document.activeElement).toBe(card?.querySelector("textarea"));
  });

  it("Note on a highlight quoted already opens that quote instead of quoting it twice", async () => {
    const app = makeContainer();
    await launch(app);
    const viewer = await openPdf(app);
    viewer.selection = { page: 3, text: "Quoted once." };
    await act(async () => button("Add to notes").click());
    await settle();
    await act(async () => document.querySelector<HTMLTextAreaElement>(".excerpt-card textarea")?.blur());
    await settle();

    await act(async () =>
      viewer.noteOnHighlight({ passage: { page: 3, text: "Quoted once." }, place: viewer.places[0], color: "yellow" }),
    );
    await settle();

    expect(readExcerpts(NOTES.get(NOTES_PATH) ?? "").map((f) => f.excerpt.text)).toEqual(["Quoted once."]);
    const card = document.querySelector(".excerpt-card");
    expect(card?.classList.contains("excerpt-card--editing")).toBe(true);
  });
});
