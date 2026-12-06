/*
 * pdf.js adapter for the PdfViewer contract (src/presentation/pdf/PdfViewer.ts).
 *
 * Loaded on demand — only LazyPdfViewerFactory imports this module, dynamically — so
 * pdf.js and its CSS stay out of the main bundle. Uses the *legacy* build, which
 * transpiles newer JavaScript features: WKWebView's engine is the user's macOS Safari
 * version, which can lag behind what the modern build expects.
 */
import {
  AnnotationEditorParamsType,
  AnnotationEditorType,
  AnnotationMode,
  getDocument,
  GlobalWorkerOptions,
  InvalidPDFException,
  OutputScale,
  PasswordException,
  PermissionFlag,
  type AnnotationEditorUIManager,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type PageViewport,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import {
  EventBus,
  PDFFindController,
  PDFLinkService,
  PDFViewer,
  RenderingStates,
} from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import "pdfjs-dist/legacy/web/pdf_viewer.css";
import {
  highlightColorList,
  highlightColorOf,
  highlightHex,
  type HighlightColor,
} from "../../domain/values/Highlight";
import { classifyLink } from "../../domain/values/Link";
import { err, ok, type Result } from "../../domain/values/Result";
import type { OutlineItem } from "../../domain/values/Outline";
import { sameArea, type HighlightPlace } from "../../domain/values/PdfRect";
import { normalizePdfView, pinchedPdfZoom, type PdfView, type PdfZoom } from "../../domain/values/ViewState";
import type { FindListener } from "../../presentation/find/FindTarget";
import type {
  HighlightAvailability,
  PdfMountOptions,
  PdfSource,
  PdfTool,
  PdfViewerHandle,
  SelectedPassage,
} from "../../presentation/pdf/PdfViewer";
import { fitWidthScale, samplePages, typicalWidth } from "./pageWidth";
import { attachPinchZoom } from "./pinchZoom";
import { readOutline, type OutlineSource } from "./pdfOutline";
import { preRenderPages } from "./preRender";
import { attachDragHighlight } from "./dragHighlight";
import { attachTouchSelection } from "./touchSelection";
import { attachSelectionWatch } from "./selectionWatch";
import { attachRetile } from "../../presentation/webkit/retile";
import { viewportArea, type PageArea } from "./revealArea";
import { charsInside, joinChars, type Box } from "./highlightText";
import { isTextField } from "./textField";

GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * pdf.js reads a page's text with `for await (… of readableStream)` (getTextContent, used
 * by find), and WebKit (Safari 18, so our WKWebView on macOS and iPadOS) can't iterate a
 * ReadableStream that way: find silently matched nothing. Add the iterator where missing.
 * (The text layer streams text another way, so selection always worked.)
 */
type IterableStream = ReadableStream & { [Symbol.asyncIterator]?: () => AsyncIterator<unknown> };
const streamProto = ReadableStream.prototype as IterableStream;
if (typeof streamProto[Symbol.asyncIterator] !== "function") {
  streamProto[Symbol.asyncIterator] = async function* (this: ReadableStream) {
    const reader = this.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      reader.releaseLock();
    }
  };
}

/**
 * Draw pages at no less than 2× pixel density. On a standard (1×) display pdf.js drew
 * glyphs at one canvas pixel per screen pixel, and canvas text gets no font hinting, so
 * letters looked rough and uneven. Drawing at 2× and letting WebKit scale the canvas
 * down supersamples them. Retina screens are already 2×, so nothing changes there.
 * pdf.js reads its pixel ratio from this one getter (the viewer shares the class).
 */
const MIN_PIXEL_RATIO = 2;
Object.defineProperty(OutputScale, "pixelRatio", {
  configurable: true,
  get: () => Math.max(MIN_PIXEL_RATIO, globalThis.devicePixelRatio || 1),
});

/** Where the pdfjs-assets Vite plugin serves pdf.js's data files (see vite.config.ts). */
const assetUrl = (dir: string) => new URL(`/pdfjs/${dir}/`, window.location.href).href;

/** Room for the border/margin pdf.js leaves between pages (9px border + margins). */
const PAGE_GAP_PX = 20;

/**
 * How often scroll/zoom changes are reported, at most. Each report measures page boxes,
 * which forces a layout while pdf.js is rendering — so not every frame. Fast enough for
 * the toolbar's page number; the last change is always reported (trailing).
 */
const REPORT_INTERVAL_MS = 100;

/**
 * Pages drawn ahead of the viewport in the scroll direction (and behind it). pdf.js draws
 * only the visible pages plus one ahead; a momentum flick (trackpad, Magic Mouse) moves
 * ~9 pages/s at fit-width, so readers mostly saw pages that weren't drawn yet popping in.
 * Drawn pages join pdf.js's page buffer (≥ 10 pages, least-recently-used), so memory
 * stays bounded.
 */
const PRERENDER_AHEAD = 4;
const PRERENDER_BEHIND = 1;

/**
 * Largest page canvas on a touch device (iPad), in pixels. pdf.js caps iOS at 5.2 MP; a
 * fit-width book page on a 12.9" Retina iPad is ~5.8 MP, so every page was drawn twice: a
 * quarter-resolution copy plus a sharp "detail" canvas of the visible part, which pdf.js
 * redraws as the view moves, i.e. all through a scroll. 12 MP draws fit-width pages whole
 * in either orientation (landscape A4 is ~10 MP); zoomed further, the detail canvases
 * return. Measured in the simulator on a 323-page book: main-thread stalls per 1000 px
 * scrolled 162 → 75 ms. Memory: pdf.js keeps ~10 drawn pages (~220 MB at fit-width).
 * (iOS allows up to 16.7 MP per canvas; the Mac keeps pdf.js's 33 MP.)
 */
const TOUCH_MAX_CANVAS_PIXELS = 12 * 2 ** 20;

/** The slice of PDFViewer's (semi-internal) API the pre-renderer uses; pdfjs-dist is pinned. */
interface VisiblePage {
  readonly id: number;
  readonly view: { readonly renderingState: number };
}
interface VisiblePages {
  readonly first: VisiblePage;
  readonly last: VisiblePage;
  readonly views: readonly VisiblePage[];
  readonly ids: Set<number>;
}
interface ViewerInternals {
  _getVisiblePages(): VisiblePages;
  readonly renderingQueue: { renderHighestPriority(pages?: VisiblePages): void };
  getPageView(
    index: number,
  ): { readonly renderingState: number; readonly viewport: { readonly width: number; readonly scale: number } } | undefined;
  readonly pagesCount: number;
  readonly _pages: readonly {
    readonly id: number;
    readonly renderingState: number;
    readonly canvas?: HTMLCanvasElement | null;
    reset(): void;
  }[];
}

/** The slice of a page view `revealPassage` uses. */
interface RevealPageView {
  readonly div: HTMLElement;
  readonly viewport: PageViewport;
}

/** Where a revealed passage goes: this fraction of the viewport from its top. */
const REVEAL_FROM_TOP = 0.3;
/** How long a revealed passage flashes (matches the `pdf-flash` animation in theme.css). */
const FLASH_MS = 1600;
/** Room around a flashed passage, in CSS pixels, so the outline doesn't touch the text. */
const FLASH_PAD_PX = 4;

/**
 * Outline an area of a page: `pdf-flash` fades out by itself, `pdf-mark` stays until
 * cleared. The outline goes in the scroll container, over the page, not in the page itself:
 * pdf.js empties a page's element whenever it resizes it (a zoom, the window settling),
 * which would take the outline too.
 */
function outlineArea(
  container: HTMLElement,
  page: HTMLElement,
  area: PageArea,
  kind: "pdf-flash" | "pdf-mark",
): HTMLElement {
  container.querySelector(`:scope > .${kind}`)?.remove();
  const box = container.getBoundingClientRect();
  const at = page.getBoundingClientRect();
  // In the container's scroll coordinates; the page's area starts inside its border.
  const left = at.left - box.left + container.scrollLeft + page.clientLeft + area.left;
  const top = at.top - box.top + container.scrollTop + page.clientTop + area.top;
  const outline = document.createElement("div");
  outline.className = kind;
  outline.setAttribute("aria-hidden", "true");
  Object.assign(outline.style, {
    left: `${left - FLASH_PAD_PX}px`,
    top: `${top - FLASH_PAD_PX}px`,
    width: `${area.width + 2 * FLASH_PAD_PX}px`,
    height: `${area.height + 2 * FLASH_PAD_PX}px`,
  });
  container.append(outline);
  return outline;
}

function flashArea(container: HTMLElement, page: HTMLElement, area: PageArea): void {
  const flash = outlineArea(container, page, area, "pdf-flash");
  window.setTimeout(() => flash.remove(), FLASH_MS);
}

/**
 * Quiet period after the last highlight change before it's saved into the file. Short
 * enough that a highlight is on disk almost at once; long enough that a burst of changes
 * (highlight, recolour, undo) becomes one write.
 */
const AUTOSAVE_MS = 1000;

/** Whether this document may be highlighted, and if not, why. */
async function highlightAvailability(pdf: PDFDocumentProxy): Promise<HighlightAvailability> {
  if (pdf.isPureXfa) {
    return { allowed: false, reason: "Highlighting isn't available for this kind of PDF form (XFA)." };
  }
  // pdf.js turns its editor off for these documents; say why instead of a dead button.
  const permissions = await pdf.getPermissions().catch(() => null);
  if (permissions && !permissions.has(PermissionFlag.MODIFY_CONTENTS)) {
    return { allowed: false, reason: "This PDF's permissions don't allow changes, so it can't be highlighted." };
  }
  // Saving into a signed PDF would make readers flag it as "modified after signing".
  const signatures = await pdf.getSignatures().catch(() => null);
  if (signatures && signatures.length > 0) {
    return { allowed: false, reason: "This PDF is digitally signed: highlighting it would invalidate the signature." };
  }
  return { allowed: true };
}

/** A `PDFViewer` option the viewer reads but its type declarations leave out. */
interface ExtraViewerOptions {
  enableHighlightFloatingButton: boolean;
}

/**
 * What this adapter uses of a pdf.js annotation editor (pdf.js doesn't export the class's
 * type). `annotationElementId` is set for a highlight that was in the file when it opened;
 * `deleted` marks such a highlight the reader deleted (it stays until the save drops it).
 */
interface PdfEditor {
  readonly id: string;
  readonly pageIndex: number;
  readonly editorType: string;
  readonly annotationElementId: string | null;
  readonly deleted?: boolean;
  readonly parent: object | null;
  isEmpty(): boolean;
  getPDFRect(): number[];
  remove(): void;
  updateParams(type: number, value: unknown): void;
}

/** pdf.js's UI manager, as far as making a highlight from the selection goes. */
interface TextHighlighter {
  highlightSelection: (...args: unknown[]) => void;
}

/** What the Note button needs from a highlight editor (pdf.js's HighlightEditor). */
interface HighlightEditorParts extends PdfEditor {
  /** Its colour, "#RRGGBB". */
  readonly color?: string;
  readonly pageTranslation?: number[];
  readonly pageDimensions?: number[];
  readonly _drawOutlines?: { serializeQuadPoints(translation: number[], dimensions: number[]): number[] | null };
  _focusEventsAllowed?: boolean;
  /** Makes the toolbar shown by a selected highlight (colour, delete). */
  addEditToolbar?: () => Promise<{ readonly div: HTMLElement } | null>;
}

/** A note with lines, for the Note button. */
const NOTE_ICON =
  '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" ' +
  'stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2.5h7l3 3v8H3z"/>' +
  '<path d="M10 2.5v3h3M5.5 8h5M5.5 10.5h3.5"/></svg>';

/** The editor registry of pdf.js's UI manager, which every new and removed editor passes. */
interface EditorRegistry {
  addEditor(editor: PdfEditor): void;
  removeEditor(editor: PdfEditor): void;
  getEditors(pageIndex: number): Iterable<PdfEditor>;
}

/** How long to wait for pdf.js to make a highlight from the selection before giving up. */
const HIGHLIGHT_WAIT_MS = 2000;

function isHighlight(editor: PdfEditor): boolean {
  return editor.editorType === "highlight" && !editor.isEmpty();
}

/** Where `editor` is: its page and the area it covers in PDF points (its /Rect). */
function placeOf(editor: PdfEditor): HighlightPlace {
  const [x1, y1, x2, y2] = editor.getPDFRect();
  return {
    page: editor.pageIndex + 1,
    rect: [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)],
  };
}

/** The annotation storage's change hooks (typed `null` in pdf.js's declarations). */
interface StorageHooks {
  onSetModified: (() => void) | null;
  onResetModified: (() => void) | null;
  onAnnotationEditor: (() => void) | null;
}

function describeLoadError(error: unknown): string {
  if (error instanceof PasswordException) {
    return "This PDF is password-protected. Opening protected PDFs isn't supported yet.";
  }
  if (error instanceof InvalidPDFException) {
    return "This file is damaged or isn't a valid PDF.";
  }
  return `Couldn't open this PDF: ${error instanceof Error ? error.message : String(error)}`;
}

// ---- Kept documents ---------------------------------------------------------------
//
// Switching back to a PDF tab used to re-read and re-parse the whole file (256 ms for a
// 969-page book). The parsed documents of the last few PDFs shown are kept instead, least
// recently used first, and destroyed when they fall out, when their file changes, or when
// their tab closes. A document with highlight edits isn't kept: its file now has them, so
// it's read again (pdf.js's in-memory edits belong to the viewer that made them).

/** How many parsed documents to keep (docs/PDF_PLAN.md §5). */
const KEEP_DOCUMENTS = 3;

interface KeptDocument {
  readonly key: string;
  readonly task: PDFDocumentLoadingTask;
  readonly pdf: PDFDocumentProxy;
}

const kept: KeptDocument[] = [];

function takeKept(key: string): KeptDocument | null {
  const index = kept.findIndex((entry) => entry.key === key);
  return index === -1 ? null : kept.splice(index, 1)[0];
}

function keep(entry: KeptDocument): void {
  const stale = takeKept(entry.key); // the same file shown twice at once: keep the newer
  if (stale) void stale.task.destroy();
  kept.push(entry);
  while (kept.length > KEEP_DOCUMENTS) void kept.shift()?.task.destroy();
}

/** Drop the kept document for `key`, e.g. because its file changed on disk. */
export function forgetDocument(key: string): void {
  const entry = takeKept(key);
  if (entry) void entry.task.destroy();
}

/** Drop kept documents whose key isn't in `keys` (their tabs were closed). */
export function retainDocuments(keys: ReadonlySet<string>): void {
  for (const entry of [...kept]) {
    if (!keys.has(entry.key)) forgetDocument(entry.key);
  }
}

/** Load a source's bytes and parse them. */
async function openDocument(source: PdfSource): Promise<Result<KeptDocument>> {
  const data = await source.load();
  if (!data.ok) return data;
  const task = getDocument({
    data: data.value,
    cMapUrl: assetUrl("cmaps"),
    cMapPacked: true,
    standardFontDataUrl: assetUrl("standard_fonts"),
    wasmUrl: assetUrl("wasm"),
    iccUrl: assetUrl("iccs"),
    // GPU-backed page canvases on the Mac, CPU-backed ones (pdf.js's API default) on a touch
    // device (iPad). Each was measured on its platform:
    // - Mac: CPU-backed canvases stuttered and pages flickered as they were redrawn.
    // - iPad: GPU-backed ones froze the page for ~75 ms after each page was drawn and, in
    //   landscape, left stale bands on screen; CPU-backed ones halved the stalls (18 → 9 ms
    //   per 1000 px scrolled) with no stale bands.
    enableHWA: navigator.maxTouchPoints === 0,
    // No `isEvalSupported` switch needed: pdf.js 6 never compiles PDF functions with eval,
    // and PDF JavaScript stays off because the viewer has no scripting manager.
  });

  try {
    return ok({ key: source.key, task, pdf: await task.promise });
  } catch (error) {
    void task.destroy();
    return err(describeLoadError(error));
  }
}

/** Show `source` in `container` (an empty, absolutely positioned scroller). */
export async function mountPdfJs(
  container: HTMLDivElement,
  source: PdfSource,
  options: PdfMountOptions,
): Promise<Result<PdfViewerHandle>> {
  let shown = takeKept(source.key);
  if (!shown) {
    const opened = await openDocument(source);
    if (!opened.ok) return opened;
    shown = opened.value;
  }
  const { pdf } = shown;

  const highlighting = await highlightAvailability(pdf);

  const viewerEl = document.createElement("div");
  viewerEl.className = "pdfViewer";
  container.replaceChildren(viewerEl);

  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus });
  // Find in the document: pdf.js searches page after page in the background and reports
  // the match count as it goes (`updatefindmatchescount`), highlighting matches in the
  // text layer and scrolling to the current one.
  const findController = new PDFFindController({ linkService, eventBus, updateMatchesCountOnProgress: true });
  const viewerOptions: ConstructorParameters<typeof PDFViewer>[0] & ExtraViewerOptions = {
    container,
    viewer: viewerEl,
    eventBus,
    linkService,
    findController,
    annotationMode: AnnotationMode.ENABLE, // links, but no form filling
    // The highlight editor: idle ("NONE") until the highlight tool is picked, but a text
    // selection always offers a Highlight button. Off entirely when not allowed.
    annotationEditorMode: highlighting.allowed ? AnnotationEditorType.NONE : AnnotationEditorType.DISABLE,
    annotationEditorHighlightColors: highlightColorList(options.highlightColor),
    // The app's selection popover offers Highlight instead, where it's shown (the Mac).
    enableHighlightFloatingButton: !options.selectionActions,
    maxCanvasPixels: navigator.maxTouchPoints > 0 ? TOUCH_MAX_CANVAS_PIXELS : undefined,
  };
  const viewer = new PDFViewer(viewerOptions);
  linkService.setViewer(viewer);

  // The editor's UI manager arrives through the event bus while the document loads.
  let uiManager: AnnotationEditorUIManager | null = null;
  const onUiManager = (event: { uiManager: AnnotationEditorUIManager }) => {
    uiManager = event.uiManager;
    watchEditors(event.uiManager as unknown as EditorRegistry);
    rememberSelectedText(event.uiManager as unknown as TextHighlighter);
    leaveTextFieldsAlone(event.uiManager);
  };

  // pdf.js listens for its editing shortcuts on the whole window and only spares one-line
  // text inputs, so in a note (a textarea) or the Markdown
  // editor it took Backspace/Delete ("delete the highlight"), ⌘A and ⌘Z/⌘⇧Z and cancelled
  // them. It skips its shortcuts while an editor "handles the keyboard": say so whenever
  // the focus is in a text field.
  const leaveTextFieldsAlone = (manager: AnnotationEditorUIManager) => {
    const proto = Object.getPrototypeOf(manager) as object;
    const own = Object.getOwnPropertyDescriptor(proto, "isEditorHandlingKeyboard")?.get;
    if (!own) return;
    Object.defineProperty(manager, "isEditorHandlingKeyboard", {
      configurable: true,
      get: () => isTextField(document.activeElement) || (own.call(manager) as boolean),
    });
  };

  // The text of each highlight made here, for Note. pdf.js keeps it privately (the label
  // it puts on the highlight is replaced by "Highlight editor"), so it's read from the
  // selection as pdf.js highlights it: every way of making one goes through
  // `highlightSelection` (the toolbar, the floating button, a drag on the iPad).
  const highlightTexts = new WeakMap<PdfEditor, string>();
  let selectedText: string | null = null;
  const rememberSelectedText = (manager: TextHighlighter) => {
    const highlight = manager.highlightSelection.bind(manager);
    manager.highlightSelection = (...args) => {
      selectedText = document.getSelection()?.toString() ?? null;
      return highlight(...args);
    };
  };

  // Highlights coming and going, seen where pdf.js registers its editors (it has no event
  // for either). A new highlight completes `highlightSelection()`; a highlight the reader
  // removed (deleted, or undid making) is reported, for its quote in the notes.
  //
  // pdf.js also unregisters the editors it made for the file's own highlights when
  // highlight mode ends; those aren't removals. A removal of one of those is marked
  // `deleted` first, and new highlights are only unregistered when removed.
  let onNewHighlight: ((editor: PdfEditor) => void) | null = null;
  let removingQuietly = false;
  const watchEditors = (registry: EditorRegistry) => {
    const addEditor = registry.addEditor.bind(registry);
    const removeEditor = registry.removeEditor.bind(registry);
    registry.addEditor = (editor) => {
      addEditor(editor);
      if (editor.editorType === "highlight") {
        if (selectedText !== null && editor.annotationElementId === null && !highlightTexts.has(editor)) {
          highlightTexts.set(editor, selectedText);
          selectedText = null;
        }
        addNoteButton(editor as HighlightEditorParts);
      }
      if (onNewHighlight && editor.annotationElementId === null && isHighlight(editor)) onNewHighlight(editor);
    };
    registry.removeEditor = (editor) => {
      const removed =
        !removingQuietly && isHighlight(editor) && (editor.annotationElementId === null || editor.deleted === true);
      const place = removed ? placeOf(editor) : null; // while it's still on its page
      removeEditor(editor);
      if (place) options.onHighlightRemoved(place);
    };
  };
  eventBus.on("annotationeditoruimanager", onUiManager);

  // A Note button in each highlight's own toolbar (colour · Note · delete), shown when a
  // highlight is tapped or clicked: quotes the highlight in the notes, to write a note on
  // it. Adding a note no longer needs a selection (a long-press on the iPad).
  const withNoteButton = new WeakSet<HighlightEditorParts>();
  const addNoteButton = (editor: HighlightEditorParts) => {
    const onNote = options.onHighlightNote;
    const make = editor.addEditToolbar?.bind(editor);
    if (!onNote || !make || withNoteButton.has(editor)) return;
    withNoteButton.add(editor);
    editor.addEditToolbar = async () => {
      const toolbar = await make();
      const buttons = toolbar?.div.querySelector(".buttons");
      if (!buttons || buttons.querySelector(".noteButton")) return toolbar;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "noteButton";
      button.title = "Write a note on this highlight";
      button.setAttribute("aria-label", "Note");
      button.innerHTML = `${NOTE_ICON}<span>Note</span>`;
      // As pdf.js does for its own buttons: focus here mustn't count as leaving the highlight.
      button.addEventListener("focusin", () => (editor._focusEventsAllowed = false));
      button.addEventListener("focusout", () => (editor._focusEventsAllowed = true));
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        const note = noteOn(editor);
        uiManager?.unselectAll();
        if (note) onNote(note);
      });
      const divider = document.createElement("div");
      divider.className = "divider";
      const remove = buttons.querySelector(".deleteButton");
      buttons.insertBefore(button, remove);
      buttons.insertBefore(divider, remove);
      return toolbar;
    };
  };
  // The highlight's text, place and colour, or null if it has no text (a freehand one).
  const noteOn = (editor: HighlightEditorParts) => {
    const text = (highlightTexts.get(editor) ?? "").replace(/\s+/g, " ").trim() || textUnder(editor);
    if (text === "") return null;
    const place = placeOf(editor);
    return {
      passage: { page: place.page, text },
      place,
      color: editor.color ? highlightColorOf(editor.color) : null,
    };
  };
  // A highlight read from the file has no text of its own: read it from the text layer.
  const textUnder = (editor: HighlightEditorParts): string => {
    try {
      const pageView = viewer.getPageView(editor.pageIndex) as
        | { div: HTMLElement; viewport: PageViewport }
        | undefined;
      const textLayer = pageView?.div.querySelector(".textLayer");
      const quads =
        editor.pageTranslation && editor.pageDimensions
          ? editor._drawOutlines?.serializeQuadPoints(editor.pageTranslation, editor.pageDimensions)
          : null;
      if (!pageView || !textLayer || !quads) return "";
      const origin = textLayer.getBoundingClientRect();
      const areas: Box[] = [];
      for (let i = 0; i + 7 < quads.length; i += 8) {
        // Each quad: top-left, top-right, bottom-left, bottom-right, in PDF points.
        const [x1, y1] = pageView.viewport.convertToViewportPoint(quads[i], quads[i + 1]);
        const [x2, y2] = pageView.viewport.convertToViewportPoint(quads[i + 6], quads[i + 7]);
        areas.push({
          left: origin.left + Math.min(x1, x2),
          top: origin.top + Math.min(y1, y2),
          right: origin.left + Math.max(x1, x2),
          bottom: origin.top + Math.max(y1, y2),
        });
      }
      return joinChars(charsInside(textLayer, areas));
    } catch {
      return ""; // pdf.js internals moved: no Note for this one, rather than an error
    }
  };

  // Highlight mode on a touch screen (iPad): drag a finger or the Pencil across text to
  // highlight it, and scroll with two fingers (dragHighlight.ts). Native panning and
  // long-press text selection are off meanwhile (CSS on `pdf-touch-highlighting`).
  const touchScreen = navigator.maxTouchPoints > 0;
  let touchHighlighting = false;
  const applyTouchHighlighting = (on: boolean) => {
    if (!touchScreen || on === touchHighlighting) return;
    touchHighlighting = on;
    container.classList.toggle("pdf-touch-highlighting", on);
  };

  // pdf.js's editor asks its host app to change modes through the event bus: the
  // Highlight button next to a selection asks for highlight mode and creates the highlight
  // once it's in; double-clicking a highlight asks to edit it. pdf.js's own viewer app
  // answers these; here we do, for the modes this app offers (highlighting only).
  const OFFERED_MODES: readonly number[] = [AnnotationEditorType.NONE, AnnotationEditorType.HIGHLIGHT];
  // The mode the reader last asked for (the toolbar, the Pencil, or pdf.js's Highlight
  // button). pdf.js can apply a request late: entering highlight mode first redraws the
  // pages that already have highlights and switches only once they've drawn, and a
  // request to leave it meanwhile is dropped (pdf.js still thinks it's off). The late
  // switch then turned highlighting on by itself, e.g. while scrolling with the Pencil.
  let wantedMode: number = AnnotationEditorType.NONE;
  const requestMode = (mode: number) => {
    wantedMode = mode;
    viewer.annotationEditorMode = { mode };
  };
  const onModeRequest = (event: { mode: number; editId?: string | null; mustEnterInEditMode?: boolean }) => {
    if (!OFFERED_MODES.includes(event.mode)) return;
    wantedMode = event.mode;
    viewer.annotationEditorMode = {
      mode: event.mode,
      editId: event.editId ?? null,
      mustEnterInEditMode: event.mustEnterInEditMode ?? false,
    };
  };
  let editorMode: number = AnnotationEditorType.NONE;
  const onModeChanged = (event: { mode: number }) => {
    if (event.mode !== wantedMode) {
      // A late switch the reader has since taken back: undo it (pdf.js now knows the mode).
      viewer.annotationEditorMode = { mode: wantedMode };
      return;
    }
    editorMode = event.mode;
    selectionWatch?.refresh();
    const tool: PdfTool = event.mode === AnnotationEditorType.HIGHLIGHT ? "highlight" : "select";
    applyTouchHighlighting(tool === "highlight");
    options.onToolChange(tool);
  };
  // No freehand highlights. pdf.js draws one when a press lands on empty space instead of
  // text: its text layer covers the page, and a press on the layer itself (between lines,
  // past the text), on its images, or on the editor layer starts a freehand stroke. On a
  // touch screen that happened by accident (a stroke starting just off the text).
  //
  // Such presses are stopped in every mode, not just highlight mode: on the iPad, after
  // highlight mode was turned off, a page could keep pdf.js's stroke listener, with the
  // editor fully back to "none" (seen on the device with the Pencil). Highlights follow
  // text, so a press there does nothing but deselect; text selection still starts (the
  // press isn't cancelled, only kept from pdf.js).
  const EMPTY_SPACE = ".textLayer, .endOfContent, .textLayerImages, .textLayerImagePlaceholder, .annotationEditorLayer";
  const onEmptyPress = (event: PointerEvent) => {
    const target = event.target as Element | null;
    const onImage = target?.getAttribute("role") === "img" && target.closest(".textLayer");
    if (!target || !(target.matches(EMPTY_SPACE) || onImage)) return;
    event.stopPropagation();
    if (editorMode === AnnotationEditorType.HIGHLIGHT) uiManager?.unselectAll(); // what the press is still for
  };
  container.addEventListener("pointerdown", onEmptyPress, true);

  // Undo / redo, for the toolbar (the iPad has no ⌘Z without a keyboard).
  const onEditingStates = (event: { details: { hasSomethingToUndo?: boolean; hasSomethingToRedo?: boolean } }) =>
    options.onHistoryChange({
      canUndo: event.details.hasSomethingToUndo === true,
      canRedo: event.details.hasSomethingToRedo === true,
    });
  eventBus.on("editingstateschanged", onEditingStates);

  eventBus.on("showannotationeditorui", onModeRequest);
  eventBus.on("switchannotationeditormode", onModeRequest);
  eventBus.on("annotationeditormodechanged", onModeChanged);

  // iPadOS clears the text selection when it turns a tap on the floating Highlight button
  // into mouse events, just before the button's click handler runs, so pdf.js found
  // nothing to highlight. Remember the selection when the button is pressed and put it
  // back for the click (capture phase: before pdf.js's own handler on the button).
  let pressedSelection: Range | null = null;
  const isHighlightButton = (target: EventTarget | null) =>
    target instanceof Element && target.closest(".editToolbar .highlightButton") !== null;
  const onButtonPress = (event: Event) => {
    if (!isHighlightButton(event.target)) return;
    const selection = document.getSelection();
    pressedSelection =
      selection && !selection.isCollapsed && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null;
  };
  const onButtonClick = (event: Event) => {
    if (!pressedSelection || !isHighlightButton(event.target)) return;
    const selection = document.getSelection();
    if (selection?.isCollapsed) {
      selection.removeAllRanges();
      selection.addRange(pressedSelection);
    }
    pressedSelection = null;
  };
  container.addEventListener("pointerdown", onButtonPress, true);
  container.addEventListener("click", onButtonClick, true);

  // Drag to highlight by touch (see applyTouchHighlighting above).
  const detachDragHighlight = attachDragHighlight(container, {
    isActive: () => touchHighlighting,
    color: () => highlightHex(highlightColor),
    commit: (range) => {
      if (!uiManager) return;
      // pdf.js highlights the document's selection: make the stroke the selection. The
      // text layer is unselectable in this mode, so lift that for the moment.
      container.classList.add("pdf-drag-committing");
      const selection = document.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      uiManager.highlightSelection("drag");
      container.classList.remove("pdf-drag-committing");
    },
  });

  // A finished selection, for the app's selection popover (not in highlight mode, where
  // pdf.js highlights a selection straight away).
  const onSelectionChange = options.onSelectionChange;
  const selectionWatch =
    options.selectionActions && onSelectionChange
      ? attachSelectionWatch(container, {
          read: () => selectedPassage(container),
          isActive: () => editorMode !== AnnotationEditorType.HIGHLIGHT,
          onChange: onSelectionChange,
        })
      : null;

  // Touch selection lands where the finger is (iPadOS's own doesn't, over pdf.js's text
  // layer): long-press picks the word under the finger, handles move where dragged.
  const detachTouchSelection = attachTouchSelection(container);

  // The highlighter colour. pdf.js takes the default from the first colour in the list
  // above, but only once per page load (it's static), so set it explicitly as well, once
  // the editor types exist (they register with the first editor layer).
  //
  // pdf.js applies a colour to the selected highlights if there are any, and makes it the
  // default for new ones otherwise. The toolbar's colour means "for new highlights" (pdf.js's
  // own toolbar next to a highlight recolours it), so deselect first.
  let highlightColor: HighlightColor = options.highlightColor;
  const applyHighlightColor = () => {
    if (!uiManager) return;
    uiManager.unselectAll();
    uiManager.updateParams(AnnotationEditorParamsType.HIGHLIGHT_COLOR, highlightHex(highlightColor));
  };
  const onFirstEditorLayer = () => {
    eventBus.off("annotationeditorlayerrendered", onFirstEditorLayer);
    applyHighlightColor();
  };
  eventBus.on("annotationeditorlayerrendered", onFirstEditorLayer);

  const pagesInit = new Promise<void>((resolve) => eventBus.on("pagesinit", () => resolve(), { once: true }));
  viewer.setDocument(pdf);
  linkService.setDocument(pdf, null);
  findController.setDocument(pdf);
  await pagesInit;

  const startView = normalizePdfView(options.initialView());
  let zoom: PdfZoom = startView.zoom;
  const internals = viewer as unknown as ViewerInternals;

  // The typical page width in points, for "Fit width" (pageWidth.ts): until pdf.js has
  // loaded a page it assumes it's the size of the first one, often a smaller cover.
  const sampledWidths = await Promise.all(
    samplePages(pdf.numPages, startView.page).map((n) =>
      pdf.getPage(n).then(
        (page) => page.getViewport({ scale: 1 }).width,
        () => 0,
      ),
    ),
  );
  const pageWidth = typicalWidth(sampledWidths);

  /** Top and height of page `index` (0-based) in the container's scroll coordinates. */
  const pageBox = (index: number) => {
    const div = viewer.getPageView(index)?.div as HTMLElement | undefined;
    if (!div) return null;
    const top = div.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    return { top, height: div.offsetHeight };
  };

  // The last position measured. Used when the container can't be measured: once React
  // has detached it (a tab switch records the final view after the DOM is gone) or while
  // it has no size, every page measures 0 and the walk below would land on the last page.
  let lastView = startView;

  const view = (): PdfView => {
    if (!container.isConnected || container.clientHeight === 0) return lastView;
    const count = viewer.pagesCount;
    const scrollTop = container.scrollTop;
    // The page at the top of the viewport. Probe a little below the edge so the gap above a
    // page (where "go to page" parks the viewport) counts as that page, not the one before.
    const probe = scrollTop + PAGE_GAP_PX;
    // Start from pdf.js's idea of the current page and walk to the one under the probe.
    let index = Math.min(Math.max(viewer.currentPageNumber - 1, 0), count - 1);
    let box = pageBox(index);
    while (box && index > 0 && probe < box.top) box = pageBox(--index);
    while (box && index < count - 1 && probe >= box.top + box.height) box = pageBox(++index);
    let pageOffset = box && box.height > 0 ? (scrollTop - box.top) / box.height : 0;
    // Scrolled to the very end, the last page is on screen even when an earlier one is at
    // the top (zoomed out, several pages fit): it's the current page then. Saving the top
    // of the last page also restores to the end, which is where a saved page beyond a
    // shortened PDF lands too.
    const maxScroll = container.scrollHeight - container.clientHeight;
    if (maxScroll > 0 && scrollTop >= maxScroll - 1 && index < count - 1) {
      index = count - 1;
      pageOffset = 0;
    }
    lastView = normalizePdfView({ page: index + 1, pageOffset, zoom });
    return lastView;
  };

  // pdf.js's "page-width" fits the current page as it knows it; scale that to the typical
  // page when the two differ.
  const fitWidth = () => {
    viewer.currentScaleValue = "page-width";
    const current = internals.getPageView(viewer.currentPageNumber - 1)?.viewport;
    const currentWidth = current && current.scale > 0 ? current.width / current.scale : 0;
    if (pageWidth && currentWidth > 0 && Math.abs(currentWidth - pageWidth) > pageWidth * 0.01) {
      viewer.currentScale = (viewer.currentScale * currentWidth) / pageWidth;
    }
  };
  const applyScale = () => {
    if (zoom === "page-width") fitWidth();
    else viewer.currentScaleValue = String(zoom);
  };

  // Restore the initial view: zoom first (it changes page sizes), then the position. Both
  // need a laid-out container (fit-width divides by its width), so if it has no size yet
  // (a hidden window), wait for the first real size instead of fitting to zero.
  const applyInitialView = () => {
    applyScale();
    const initial = startView;
    const target = pageBox(Math.min(initial.page, viewer.pagesCount) - 1);
    if (target) container.scrollTop = target.top + initial.pageOffset * target.height;
  };
  let initialPending = container.clientWidth === 0;
  if (!initialPending) applyInitialView();

  // Report the view as the reader scrolls/zooms, coalesced to at most one report per
  // tick. A timer rather than requestAnimationFrame: rAF stops in a hidden or minimized
  // window, which left the toolbar and the saved position stale.
  let timer = 0;
  const reportView = () => {
    if (timer) return;
    timer = window.setTimeout(() => {
      timer = 0;
      options.onViewChange(view());
    }, REPORT_INTERVAL_MS);
  };
  eventBus.on("updateviewarea", reportView);
  eventBus.on("scalechanging", reportView);
  // Our own scroll listener too: pdf.js tracks scrolling with requestAnimationFrame, which
  // stops in a hidden window, and the last scroll before a tab switch must be recorded.
  container.addEventListener("scroll", reportView, { passive: true });

  // Pre-draw pages around the viewport, favouring the scroll direction, whenever pdf.js
  // has nothing more urgent: after each page finishes drawing, and as the reader scrolls.
  // Pages are queued through pdf.js's own rendering queue, so its cancellation, pausing
  // and page buffer keep working; we just hand it a wider set of "pages to draw".
  let lastScrollTop = container.scrollTop;
  let scrollingDown = true;
  let preRenderTimer = 0;
  const preRender = () => {
    preRenderTimer = 0;
    const top = container.scrollTop;
    if (top !== lastScrollTop) scrollingDown = top > lastScrollTop;
    lastScrollTop = top;

    const visible = internals._getVisiblePages();
    if (visible.views.length === 0) return;
    const count = internals.pagesCount;
    const first = visible.first.id;
    const last = visible.last.id;
    // Leave the visible pages, and anything already drawing, to pdf.js.
    const drawingNearby = (from: number, to: number) => {
      for (let id = Math.max(1, from); id <= Math.min(count, to); id += 1) {
        if (internals.getPageView(id - 1)?.renderingState === RenderingStates.RUNNING) return true;
      }
      return false;
    };
    if (visible.views.some((v) => v.view.renderingState !== RenderingStates.FINISHED)) return;
    if (drawingNearby(first - PRERENDER_AHEAD, last + PRERENDER_AHEAD)) return;

    const pages: VisiblePage[] = [];
    for (const id of preRenderPages(first, last, count, scrollingDown, PRERENDER_AHEAD, PRERENDER_BEHIND)) {
      const view = internals.getPageView(id - 1);
      // Not drawn yet, or paused mid-draw when something more urgent came up (pdf.js's
      // queue resumes those).
      const pending = view?.renderingState === RenderingStates.INITIAL || view?.renderingState === RenderingStates.PAUSED;
      if (view && pending) pages.push({ id, view });
    }
    if (pages.length === 0) return;
    internals.renderingQueue.renderHighestPriority({
      first: pages[0],
      last: pages[0],
      views: pages,
      ids: new Set(pages.map((p) => p.id)),
    });
  };
  const schedulePreRender = () => {
    if (!preRenderTimer) preRenderTimer = window.setTimeout(preRender, REPORT_INTERVAL_MS);
  };
  eventBus.on("pagerendered", schedulePreRender);
  container.addEventListener("scroll", schedulePreRender, { passive: true });

  // Keep drawn pages to the visible ones plus the pre-drawing window, and only the visible
  // ones right after a zoom change. pdf.js keeps up to 10 drawn pages, and on a zoom change
  // it keeps each one's old canvas (stretched) until that page is redrawn: with whole
  // Retina pages (~36 MB each in landscape) the iPad ran short of graphics memory, leaving
  // stale strips on screen, worst after "Fit width". Freed pages are redrawn when needed.
  const trimDrawnPages = (visibleOnly: boolean) => {
    const visible = internals._getVisiblePages();
    if (visible.views.length === 0) return;
    const ahead = visibleOnly ? 0 : PRERENDER_AHEAD;
    const behind = visibleOnly ? 0 : PRERENDER_BEHIND;
    const from = visible.first.id - (scrollingDown ? behind : ahead);
    const to = visible.last.id + (scrollingDown ? ahead : behind);
    for (const page of internals._pages) {
      // A page waiting to be redrawn after a zoom change still shows (and holds) its old canvas.
      const drawn = page.renderingState !== RenderingStates.INITIAL || page.canvas;
      if (drawn && (page.id < from || page.id > to)) page.reset();
    }
  };
  const onPageRendered = () => trimDrawnPages(false);
  const onScaleChanging = () => trimDrawnPages(true);
  eventBus.on("pagerendered", onPageRendered);
  eventBus.on("scalechanging", onScaleChanging);

  // "Fit width" has to be re-fitted when the window (so the container) resizes.
  let retiling = false;
  const resizeObserver = new ResizeObserver(() => {
    if (container.clientWidth === 0 || retiling) return;
    if (initialPending) {
      initialPending = false;
      applyInitialView();
    } else if (zoom === "page-width") {
      fitWidth();
    }
  });
  resizeObserver.observe(container);

  // Pinch to zoom (pinchZoom.ts). pdf.js resizes the pages at once and redraws them sharp
  // a moment after the last change; the pinch's zoom is a number until it ends, when it
  // may snap back to "Fit width".
  const PINCH_REDRAW_DELAY_MS = 400;
  const detachPinch = attachPinchZoom(container, {
    scale: () => viewer.currentScale,
    zoomTo(scale, [x, y], pan) {
      const factor = scale / viewer.currentScale;
      // pdf.js measures the origin from the container's offsetTop/offsetLeft, not from
      // the window: translate the client point into those terms.
      const rect = container.getBoundingClientRect();
      const origin = [x - rect.left + container.offsetLeft, y - rect.top + container.offsetTop];
      zoom = scale;
      if (Math.abs(factor - 1) < 0.005) {
        // No zoom to speak of: just follow the fingers.
        if (pan[0] || pan[1]) {
          container.scrollLeft -= pan[0];
          container.scrollTop -= pan[1];
        }
        return;
      }
      viewer.updateScale({ scaleFactor: factor, origin, pan: [...pan], drawingDelay: PINCH_REDRAW_DELAY_MS });
    },
    end() {
      const snapped = pinchedPdfZoom(viewer.currentScale, fitWidthScale(container.clientWidth, pageWidth));
      zoom = snapped;
      if (snapped === "page-width") fitWidth();
      reportView();
    },
    pans: () => !touchHighlighting,
  });

  // iPad: keep WebKit drawing the scroller across its full width (retile.ts).
  const detachRetile = attachRetile(container, { onRetiling: (on) => (retiling = on) });

  // Links that leave the document go to the app (to open in the browser); never let one
  // navigate the app's own web view. In-document links ("#...") are left to pdf.js.
  const onClick = (event: MouseEvent) => {
    const anchor = (event.target as Element | null)?.closest?.("a[href]");
    const href = anchor?.getAttribute("href");
    if (!href) return;
    const link = classifyLink(href);
    if (link.kind === "fragment") return;
    event.preventDefault();
    event.stopPropagation();
    if (link.kind === "external") options.onExternalLink(link.url);
  };
  container.addEventListener("click", onClick, true);

  // ---- Find ------------------------------------------------------------------------
  let findListener: FindListener | null = null;
  let findQuery = "";
  const onFindCount = (event: { matchesCount: { current: number; total: number } }) => {
    const { current, total } = event.matchesCount;
    findListener?.({ count: total, index: total > 0 && current > 0 ? current - 1 : -1 });
  };
  eventBus.on("updatefindmatchescount", onFindCount);
  eventBus.on("updatefindcontrolstate", onFindCount);
  const dispatchFind = (type: "" | "again", findPrevious: boolean) =>
    eventBus.dispatch("find", {
      source: null,
      type,
      query: findQuery,
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious,
      matchDiacritics: false,
    });
  const clearFind = () => eventBus.dispatch("findbarclose", { source: null });

  // ---- Autosave -------------------------------------------------------------------
  //
  // Highlights live in pdf.js's annotation storage until saved. Every change (from a hook,
  // an editor event, or just a pointer/key up over the pages: cheap, since a save with
  // nothing new is skipped) schedules a save. A save writes the whole document via
  // `saveDocument()`, an incremental update: the original bytes plus the changes. The
  // storage's hash tells whether anything changed since the last successful save, which
  // also covers removing the last new highlight (pdf.js then marks the storage
  // *un*modified, though the file still has that highlight).
  const storage = pdf.annotationStorage;
  const storageHooks = storage as unknown as StorageHooks;
  let savedHash = storage.serializable.hash;
  let saveTimer = 0;
  let saving: Promise<void> | null = null;

  const saveNow = async (): Promise<void> => {
    const hash = storage.serializable.hash;
    if (hash === savedHash) return;
    let bytes: Uint8Array;
    try {
      bytes = await pdf.saveDocument();
    } catch (error) {
      console.error("Couldn't prepare the highlights for saving:", error);
      return;
    }
    const result = await options.onSave(bytes);
    if (!result.ok) return; // the reader shows the error; retried on the next change
    savedHash = hash;
    // A change made while this save was running is newer than what was written.
    if (storage.serializable.hash === hash) storage.resetModified();
    else scheduleSave();
  };
  const runSave = (): Promise<void> => {
    window.clearTimeout(saveTimer);
    saveTimer = 0;
    // One save at a time; a request during a save runs right after it.
    const next = (saving ?? Promise.resolve()).then(saveNow);
    saving = next.finally(() => {
      if (saving === next) saving = null;
    });
    return next;
  };
  const scheduleSave = () => {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void runSave(), AUTOSAVE_MS);
  };
  // pdf.js clears the selection once it has turned it into a highlight, but on iPadOS the
  // still-running selection gesture then puts back a selection reaching to the end of the
  // page. Clear it again for a moment after each highlight is created, if it's in the
  // pages: a caret elsewhere (the note just opened in the Notes panel) must stay, or
  // WebKit has nowhere to type.
  const strayTimers: number[] = [];
  const clearStraySelection = () => {
    const selection = document.getSelection();
    if (selection && selection.rangeCount > 0 && container.contains(selection.getRangeAt(0).commonAncestorContainer)) {
      selection.removeAllRanges();
    }
  };
  const onEditorAdded = () => {
    scheduleSave();
    for (const ms of [30, 150, 400]) {
      strayTimers.push(window.setTimeout(clearStraySelection, ms));
    }
  };
  if (highlighting.allowed) {
    storageHooks.onSetModified = scheduleSave;
    storageHooks.onResetModified = scheduleSave;
    storageHooks.onAnnotationEditor = onEditorAdded;
    eventBus.on("switchannotationeditorparams", scheduleSave);
    eventBus.on("editingstateschanged", scheduleSave);
    container.addEventListener("pointerup", scheduleSave);
    container.addEventListener("keyup", scheduleSave);
  }

  const metadata = await pdf.getMetadata().catch(() => null);
  const rawTitle = (metadata?.info as { Title?: unknown } | undefined)?.Title;
  const title = typeof rawTitle === "string" && rawTitle.trim() ? rawTitle.trim() : null;

  // The bookmarks, read on first request (most readers never open the contents).
  let outline: Promise<readonly OutlineItem[]> | null = null;

  return ok({
    info: { pageCount: pdf.numPages, title },
    highlighting,
    view,
    currentScale: () => viewer.currentScale,
    setZoom(next) {
      zoom = next;
      applyScale();
    },
    goToPage(page) {
      viewer.currentPageNumber = Math.min(Math.max(1, Math.round(page)), viewer.pagesCount);
    },
    outline() {
      outline ??= readOutline(pdf as unknown as OutlineSource);
      return outline;
    },
    goTo(position) {
      const index = Math.min(Math.max(0, Math.floor(position)), viewer.pagesCount - 1);
      const box = pageBox(index);
      if (box) container.scrollTop = box.top + (position - index) * box.height;
    },
    revealPassage(target) {
      const index = Math.min(Math.max(1, Math.round(target.page)), viewer.pagesCount) - 1;
      const box = pageBox(index);
      const pageView = viewer.getPageView(index) as RevealPageView | undefined;
      if (!box || !pageView || !target.rect) {
        viewer.currentPageNumber = index + 1;
        return;
      }
      const area = viewportArea(pageView.viewport, target.rect);
      // A third of the way down, so the lines before it are in view too.
      const top = box.top + pageView.div.clientTop + area.top;
      container.scrollTop = Math.max(0, top - container.clientHeight * REVEAL_FROM_TOP);
      flashArea(container, pageView.div, area);
    },
    markPassage(target) {
      container.querySelector(":scope > .pdf-mark")?.remove();
      if (!target?.rect) return;
      const index = Math.round(target.page) - 1;
      if (index < 0 || index >= viewer.pagesCount) return;
      const pageView = viewer.getPageView(index) as RevealPageView | undefined;
      if (!pageView) return;
      outlineArea(container, pageView.div, viewportArea(pageView.viewport, target.rect), "pdf-mark");
    },
    setTool(tool: PdfTool) {
      if (!highlighting.allowed) return;
      requestMode(tool === "highlight" ? AnnotationEditorType.HIGHLIGHT : AnnotationEditorType.NONE);
      if (tool === "highlight") applyHighlightColor();
    },
    setHighlightColor(color) {
      highlightColor = color;
      applyHighlightColor();
    },
    selectedPassage: () => selectedPassage(container),
    highlightSelection() {
      if (!highlighting.allowed || !uiManager) return Promise.resolve(null);
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed) return Promise.resolve(null);
      applyHighlightColor();
      // pdf.js makes the highlight now, or once it's in highlight mode (below).
      const made = new Promise<HighlightPlace | null>((resolve) => {
        const timer = window.setTimeout(() => {
          onNewHighlight = null;
          resolve(null);
        }, HIGHLIGHT_WAIT_MS);
        onNewHighlight = (editor) => {
          onNewHighlight = null;
          window.clearTimeout(timer);
          resolve(placeOf(editor));
        };
      });
      // From the select tool pdf.js switches to highlight mode, then highlights once it's
      // in. Switch back afterwards: adding to the notes shouldn't change the tool.
      if (editorMode === AnnotationEditorType.NONE) {
        const back = (event: { mode: number }) => {
          if (event.mode !== AnnotationEditorType.HIGHLIGHT) return;
          eventBus.off("annotationeditormodechanged", back);
          // After pdf.js's own listener has made the highlight.
          window.setTimeout(() => requestMode(AnnotationEditorType.NONE), 0);
        };
        eventBus.on("annotationeditormodechanged", back);
      }
      uiManager.highlightSelection("main_toolbar");
      return made;
    },
    recolorHighlight(place, color) {
      if (!uiManager) return false;
      let recoloured = false;
      for (const editor of [...(uiManager as unknown as EditorRegistry).getEditors(place.page - 1)]) {
        if (!isHighlight(editor) || editor.deleted === true) continue;
        if (editor.annotationElementId !== null && editor.parent === null) continue;
        if (!sameArea(placeOf(editor).rect, place.rect)) continue;
        editor.updateParams(AnnotationEditorParamsType.HIGHLIGHT_COLOR, highlightHex(color));
        recoloured = true;
      }
      if (recoloured) scheduleSave();
      return recoloured;
    },
    removeHighlight(place) {
      if (!uiManager) return false;
      let removed = false;
      for (const editor of [...(uiManager as unknown as EditorRegistry).getEditors(place.page - 1)]) {
        if (!isHighlight(editor) || editor.deleted === true) continue;
        // One of the file's own highlights is only deleted from the file through its page.
        if (editor.annotationElementId !== null && editor.parent === null) continue;
        if (!sameArea(placeOf(editor).rect, place.rect)) continue;
        removingQuietly = true;
        try {
          editor.remove();
        } finally {
          removingQuietly = false;
        }
        removed = true;
      }
      if (removed) scheduleSave();
      return removed;
    },
    flush() {
      return highlighting.allowed ? runSave() : Promise.resolve();
    },
    undo() {
      uiManager?.undo();
    },
    redo() {
      uiManager?.redo();
    },
    find(listener) {
      findListener = listener;
      return {
        search(query) {
          findQuery = query;
          if (!query) {
            clearFind();
            listener({ count: 0, index: -1 });
            return;
          }
          dispatchFind("", false);
        },
        next() {
          if (findQuery) dispatchFind("again", false);
        },
        previous() {
          if (findQuery) dispatchFind("again", true);
        },
        clear() {
          findQuery = "";
          clearFind();
          if (findListener === listener) findListener = null;
        },
      };
    },
    destroy() {
      window.clearTimeout(saveTimer);
      for (const timer of strayTimers) window.clearTimeout(timer);
      storageHooks.onSetModified = null;
      storageHooks.onResetModified = null;
      storageHooks.onAnnotationEditor = null;
      onNewHighlight = null;
      eventBus.off("switchannotationeditorparams", scheduleSave);
      eventBus.off("editingstateschanged", scheduleSave);
      eventBus.off("annotationeditoruimanager", onUiManager);
      container.removeEventListener("pointerdown", onButtonPress, true);
      detachTouchSelection();
      selectionWatch?.detach();
      detachDragHighlight();
      applyTouchHighlighting(false);
      container.removeEventListener("click", onButtonClick, true);
      eventBus.off("showannotationeditorui", onModeRequest);
      eventBus.off("editingstateschanged", onEditingStates);
      container.removeEventListener("pointerdown", onEmptyPress, true);
      eventBus.off("switchannotationeditormode", onModeRequest);
      eventBus.off("annotationeditormodechanged", onModeChanged);
      eventBus.off("annotationeditorlayerrendered", onFirstEditorLayer);
      container.removeEventListener("pointerup", scheduleSave);
      container.removeEventListener("keyup", scheduleSave);
      window.clearTimeout(timer);
      window.clearTimeout(preRenderTimer);
      container.removeEventListener("scroll", schedulePreRender);
      eventBus.off("pagerendered", schedulePreRender);
      eventBus.off("pagerendered", onPageRendered);
      eventBus.off("scalechanging", onScaleChanging);
      resizeObserver.disconnect();
      detachPinch();
      detachRetile();
      container.removeEventListener("click", onClick, true);
      container.removeEventListener("scroll", reportView);
      eventBus.off("updateviewarea", reportView);
      eventBus.off("updatefindmatchescount", onFindCount);
      eventBus.off("updatefindcontrolstate", onFindCount);
      eventBus.off("scalechanging", reportView);
      viewer.setDocument(null as unknown as PDFDocumentProxy);
      linkService.setDocument(null);
      findController.setDocument(null as unknown as PDFDocumentProxy);
      if (storage.size === 0) keep(shown);
      else void shown.task.destroy();
      container.replaceChildren();
    },
  });
}

/**
 * The text selected in `container` now, with the page the selection starts on, or null if
 * nothing is selected there.
 */
function selectedPassage(container: HTMLElement): SelectedPassage | null {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return null;
  const start = range.startContainer;
  const element = start instanceof Element ? start : start.parentElement;
  const page = Number(element?.closest<HTMLElement>(".page[data-page-number]")?.dataset.pageNumber);
  const text = selection.toString();
  if (!Number.isInteger(page) || page < 1 || text.trim() === "") return null;
  return { page, text };
}
