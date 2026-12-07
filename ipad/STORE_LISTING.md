# App Store listing

The text and settings for the iPad app's page in App Store Connect (Distribution → the
version → App Information). Each field is within Apple's length limit (in brackets).
Screenshots are in [`store-screenshots/`](store-screenshots/).

## App information

| Field | Value |
|---|---|
| Name (30) | Pretty Markdown |
| Subtitle (30) | Markdown, LaTeX math and PDFs |
| Primary category | Productivity |
| Secondary category | Education |
| Privacy policy URL | https://github.com/pauloakira/pretty-markdown/blob/develop/PRIVACY.md |
| Support URL | https://github.com/pauloakira/pretty-markdown/issues |
| Marketing URL | https://github.com/pauloakira/pretty-markdown |
| Copyright | 2026 Paulo Akira |
| Price | Free |
| Age rating | 4+ (answer "None" to every content question; no web browser, no user-generated content shared with others) |

## Screenshots (13" iPad, in this order)

Upload to the 13" iPad display size; App Store Connect scales them for smaller iPads.

1. [`1-markdown-math.png`](store-screenshots/1-markdown-math.png) (portrait): Markdown with LaTeX math, tabs in a group
2. [`2-pdf-notes.png`](store-screenshots/2-pdf-notes.png): a highlighted PDF with its notes beside it
3. [`3-edit-preview.png`](store-screenshots/3-edit-preview.png): the editor with live preview
4. [`4-pdf-contents-dark.png`](store-screenshots/4-pdf-contents-dark.png): the contents sidebar, dark mode

## App privacy (App Store Connect → App Privacy)

**Data collection: "No, we do not collect data from this app."** This matches
`PrivacyInfo.xcprivacy` and [PRIVACY.md](../PRIVACY.md).

## Promotional text (170)

<!-- field: promo -->
Read Markdown with real LaTeX math and PDFs side by side, in tabs. Highlight papers, quote them into your own Markdown notes, and keep everything in your own files.
<!-- /field -->

## Keywords (100, comma-separated, no spaces)

<!-- field: keywords -->
markdown,latex,math,pdf,reader,notes,highlight,katex,equations,research,papers,annotate,md,viewer
<!-- /field -->

## Description (4000)

<!-- field: description -->
Pretty Markdown is a reader for Markdown documents with LaTeX math, and for the PDFs that go with them. Open a file and it reads like a well-set book: clean typography, formulas that render properly, and fast scrolling.

REAL MATH, ROBUSTLY
• Inline and display math with $…$, $$…$$, \(…\) and \[…\]
• KaTeX draws instantly; MathJax takes over for anything KaTeX can't handle
• Macros defined with \gdef work across the whole document
• A broken formula shows a small error marker instead of breaking the page
• Copying a formula copies its LaTeX source

READ PDFs IN THE SAME APP
• PDFs open in tabs next to your Markdown, with zoom, pinch to zoom, fit to width, page navigation, working links and search
• Highlight in five colours: select text, or turn on highlight mode and drag a finger or Apple Pencil across a line
• Highlights are saved into the PDF itself, so other PDF apps see them too
• Undo and redo for highlights

NOTES THAT STAY YOURS
• Add any passage to your notes, or tap a highlight and choose Note
• Notes are a plain Markdown file next to the document, with a link back to the exact page
• Write your thoughts under each quote, and open the notes beside the PDF while you read

TABS, CONTENTS AND FIND
• Several documents open at once, like a browser, with named, coloured tab groups
• A contents sidebar from a PDF's bookmarks or a Markdown file's headings
• Find in page
• Your tabs, reading positions and settings come back the next time you open the app

EDIT WHEN YOU WANT TO
• A source editor with live preview, side by side
• Save, Save As, and export to PDF with sharp, vector math

MADE FOR iPAD
• Opens files in place from Files, iCloud Drive and other locations, and from the share sheet
• Touch-sized controls and Split View
• Keyboard shortcuts with a Magic Keyboard
• Light, dark or system theme; adjustable reading width and font size

PRIVATE BY DESIGN
No account, no ads, no tracking, no analytics. The app works offline and collects no data.
<!-- /field -->

## Review notes (App Review Information → Notes)

<!-- field: review_notes -->
No sign-in is needed. To try the app: tap "Open a document" and choose any .md or .pdf file in Files. A Markdown file with math such as $E = mc^2$ or $$\int_0^1 x^2\,dx$$ shows the LaTeX rendering. In a PDF, select text and tap a colour to highlight it, then tap the highlight and choose Note to add it to a Markdown notes file next to the PDF.
<!-- /field -->
