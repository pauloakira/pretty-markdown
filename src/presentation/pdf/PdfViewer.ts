import type { HighlightColor } from "../../domain/values/Highlight";
import type { OutlineItem } from "../../domain/values/Outline";
import type { HighlightPlace, PdfRect } from "../../domain/values/PdfRect";
import type { Result } from "../../domain/values/Result";
import type { FindListener, FindTarget } from "../find/FindTarget";
import type { PdfView, PdfZoom } from "../../domain/values/ViewState";

/** Options for mounting a PDF into a container element. */
export interface PdfMountOptions {
  /**
   * Where to open: page, offset within the page, zoom. Asked once the document is ready,
   * so a viewer replacing another (the file changed) opens where that one left off.
   */
  readonly initialView: () => PdfView;
  /** Called as the reader scrolls or zooms (often — callers should debounce persistence). */
  readonly onViewChange: (view: PdfView) => void;
  /** Called when a link to outside the document is clicked (open it in the browser). */
  readonly onExternalLink: (url: string) => void;
  /** The highlighter's colour to start with. */
  readonly highlightColor: HighlightColor;
  /**
   * Write the document, with the reader's highlights, back to its file. Called by the
   * viewer's autosave shortly after each change, and by `flush()`. A failure keeps the
   * changes pending, to be retried with the next change or flush.
   */
  readonly onSave: (bytes: Uint8Array) => Promise<Result<void>>;
  /**
   * The viewer switched tools by itself: the Highlight button next to a selection, or
   * double-clicking a highlight, enters highlight mode. Keeps the toolbar in step.
   */
  readonly onToolChange: (tool: PdfTool) => void;
  /** Whether there are highlight changes to undo or redo (for the toolbar's buttons). */
  readonly onHistoryChange: (history: EditHistory) => void;
  /**
   * The reader removed a highlight: deleted it, or undid making it. Not called for
   * `removeHighlight`. Lets the reader be offered to take its quote out of the notes too.
   */
  readonly onHighlightRemoved: (place: HighlightPlace) => void;
  /**
   * Whether the app shows its own actions by a selection (the selection popover). Then
   * the viewer offers no Highlight button of its own next to a selection, and reports
   * selections through `onSelectionChange`.
   */
  readonly selectionActions: boolean;
  /**
   * With `selectionActions`: the reader finished selecting text (released the pointer, or
   * changed the selection by keyboard), or the selection moved on screen (scrolling,
   * zooming); null once there's no selection (or while one is being dragged out, or in
   * highlight mode, where a selection is highlighted straight away).
   */
  readonly onSelectionChange?: (selection: SelectionPlace | null) => void;
  /**
   * The reader pressed Note in a highlight's toolbar (shown when a highlight is tapped or
   * clicked): quote that highlight in the notes and write a note on it.
   */
  readonly onHighlightNote?: (note: HighlightNote) => void;
}

/** A highlight to write a note on: its text, where it is, and its colour. */
export interface HighlightNote {
  readonly passage: SelectedPassage;
  readonly place: HighlightPlace;
  /** Null when the highlight's colour isn't one of the app's (made by another app). */
  readonly color: HighlightColor | null;
}

/** A selection and where it is on screen, to show actions beside it. */
export interface SelectionPlace {
  readonly passage: SelectedPassage;
  /** The selection's bounding box, in viewport (client) pixels. */
  readonly bounds: ScreenBox;
}

export interface ScreenBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface EditHistory {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

/**
 * What a pointer does over the pages. "select" selects text (and offers a Highlight
 * button next to a selection); "highlight" highlights every selection straight away.
 */
export type PdfTool = "select" | "highlight";

/** Text selected in a PDF. */
export interface SelectedPassage {
  /** 1-based number of the page the selection starts on. */
  readonly page: number;
  readonly text: string;
}

/** A passage to show the reader: its page, and the area on it when that's known. */
export interface PassageTarget {
  /** 1-based page number. */
  readonly page: number;
  readonly rect?: PdfRect;
}

/** Whether this document can be highlighted, and if not, why (for the toolbar tooltip). */
export type HighlightAvailability =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

/** What the mounted document reports about itself. */
export interface PdfInfo {
  readonly pageCount: number;
  /** The title from the PDF's metadata, if it has one. */
  readonly title: string | null;
}

/** A PDF shown in a container: controls for the toolbar and keyboard, plus teardown. */
export interface PdfViewerHandle {
  readonly info: PdfInfo;
  readonly highlighting: HighlightAvailability;
  /** Where the reader is now. */
  view(): PdfView;
  /** The scale actually in effect (resolves "page-width" to a number). */
  currentScale(): number;
  setZoom(zoom: PdfZoom): void;
  goToPage(page: number): void;
  /**
   * The PDF's bookmarks (its table of contents), each with its position: the page index
   * plus the fraction of the page above it. Empty when the PDF has none.
   */
  outline(): Promise<readonly OutlineItem[]>;
  /** Scroll so that `position` (as in `outline()`) is at the top. */
  goTo(position: number): void;
  /**
   * Bring a passage into view, a little below the top, and flash it, e.g. after following
   * a quote's link. Without an area, goes to the top of its page.
   */
  revealPassage(target: PassageTarget): void;
  /**
   * Outline a passage where it is, without scrolling (a quote in the Notes panel is
   * hovered), or clear the outline with null. Nothing shows for a passage with no area.
   */
  markPassage(target: PassageTarget | null): void;
  setTool(tool: PdfTool): void;
  /** The colour for new highlights. (pdf.js's toolbar on a highlight recolours that one.) */
  setHighlightColor(color: HighlightColor): void;
  /**
   * The text selected in this document now, with the page the selection starts on, or
   * null if nothing is selected here (e.g. to add it to the notes).
   */
  selectedPassage(): SelectedPassage | null;
  /**
   * Highlight the current selection in the highlighter colour, as pdf.js's Highlight
   * button does, but staying with the current tool. Resolves to where the new highlight
   * is, or null if this PDF can't be highlighted or nothing is selected.
   */
  highlightSelection(): Promise<HighlightPlace | null>;
  /**
   * Recolour the highlight at `place` (its quote was recoloured in the notes), if it's one
   * made or edited since the document opened. False if there's none such.
   */
  recolorHighlight(place: HighlightPlace, color: HighlightColor): boolean;
  /**
   * Remove the highlight at `place` (e.g. its quote was taken out of the notes), if it's
   * one made or edited since the document opened. False if there's none such.
   */
  removeHighlight(place: HighlightPlace): boolean;
  /** Undo or redo the last highlight change (adding, recolouring, deleting). */
  undo(): void;
  redo(): void;
  /** Search this document from the find bar; results go to `listener`. */
  find(listener: FindListener): FindTarget;
  /** Save any highlights not saved yet, now. Resolves once the save has finished. */
  flush(): Promise<void>;
  /** Release the document, its worker resources and the container's contents. Call
   * `flush()` first: unsaved highlights are lost. */
  destroy(): void;
}

/** A PDF to show: a key (its path) and how to read its bytes when they're needed. */
export interface PdfSource {
  readonly key: string;
  /** Read the file. Not called when the parsed document is still kept from before. */
  load(): Promise<Result<Uint8Array>>;
}

/**
 * Renders PDFs. The presentation layer owns this contract; the pdf.js adapter in
 * infrastructure implements it (loaded on demand) and the composition root provides it,
 * so React never imports pdf.js and tests can use a fake.
 *
 * `container` must be an empty, absolutely positioned element that scrolls.
 *
 * The parsed documents of the few most recently shown PDFs are kept after their viewer is
 * destroyed, so switching back to a tab skips reading and parsing the file
 * (docs/PDF_PLAN.md §5).
 */
export interface PdfViewerFactory {
  mount(
    container: HTMLDivElement,
    source: PdfSource,
    options: PdfMountOptions,
  ): Promise<Result<PdfViewerHandle>>;
  /** Drop the kept document for `key` (its file changed on disk). */
  forget(key: string): void;
  /** Keep documents only for these keys (the PDFs still open in tabs). */
  retain(keys: ReadonlySet<string>): void;
}
