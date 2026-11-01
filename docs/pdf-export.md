# PDF conversation export

**Chat → Export PDF** downloads a searchable, paginated text transcript through
`GET /api/v1/chat/conversations/:id/export?format=pdf`. Existing cookie/bearer
authentication and ownership checks apply before rendering. Responses use
`application/pdf`, an attachment filename containing only the conversation UUID,
and `Cache-Control: no-store`. Export reads a snapshot and does not modify chat,
context, drafts, or tool state.

## Content and fidelity

The transcript includes the title, message roles, visible text, provider reasoning,
outdated-answer labels, pending-run reasoning, and frozen copied source evidence.
It does not fetch current originals, URLs, or remote images. Source URLs and
HTML-like text are literal text, not PDF links, JavaScript, forms, or attachments.

This is **plain-text PDF**, not a screenshot of rich chat rendering. Markdown/math
syntax and source JSON remain text; images are not embedded. The bundled Noto Sans
font supports common Latin, Greek, and Cyrillic text. Missing glyphs and unsupported
control characters are written as explicit `[U+XXXX]` escapes, with a notice in
the PDF and UI. Tabs expand to spaces. Markdown/JSON remain the original-text
alternatives. Font provenance, SHA-256, and SIL license are in `assets/pdf/`.

## Resource boundaries

- At most 512,000 UTF-8 bytes of transcript input, 200 pages, and 8 MiB of PDF output.
- Two active renderer subprocesses globally; excess requests receive 429 with
  retry guidance and `Retry-After`. There is no waiting queue holding snapshots.
- Each subprocess has a 128 MiB V8 heap limit, empty inherited environment, and a
  10-second wall deadline. Cancellation/error kills it; its slot is retained
  until the process and pipes actually close. No partial PDF is returned on error.
- The client allows 20 seconds so the server's specific timeout guidance can arrive.
  Very slow transport can still hit the client deadline.
- Input/page/output errors recommend Markdown/JSON. These are ceilings, not a
  guarantee that every document below them fits the heap/time budget.

V8 heap limits are not OS/RSS isolation. [Per-account admission](resource-admission.md)
now limits exports to one in flight and 12 starts per rolling minute, retaining
leases until child close. One account cannot occupy both global slots. This is
not a complete production-ready public/multi-tenant abuse boundary. The deployment-level process/memory/network
sandbox remains an operator responsibility.

## Verification

- `pnpm check`: 353 tests across 46 files; production build passes.
- Chromium/Firefox/WebKit: 40 cases each (120 total), including an actual PDF
  download alongside JSON export without losing the chat workflow/draft.
- The route regression initially rejected PDF format. Tests now verify auth,
  owner isolation, headers, actual PDF parsing, literal untrusted text, Unicode
  escape notices, no active annotations/scripts, and unchanged conversation state.
- Real subprocess tests verify multilingual text, long unbroken words, multiple
  pages and the final sentinel, page/input limits, pre/in-flight cancellation,
  two-slot saturation and recovery, and refusal to return partial overflow output.
  Existing evidence/reasoning recovery tests cover the shared plain-text transcript.
- A client deadline regression first reproduced the generic native timeout;
  after the fix the server's 503/Markdown-JSON guidance is preserved past 10 seconds.
- Manual Chrome at 375×812 downloaded the saved live LFM `METADATA_OK` conversation
  through **Chat → Export PDF**. The download had no failure, the 337px dialog
  stayed within the viewport, and the transcript remained unchanged. PDF.js found
  the answer and provider reasoning with no annotations. Rendering the downloaded
  PDF produced a readable one-page document, visually inspected locally.
  Artifacts: `.playwright-mcp/pdf-export-mobile.png`, `live-model-export.pdf`,
  and `live-model-export.png` (not committed).

Reproduce the isolated production-image proof:

```sh
docker build -t betterchat-pdf:verify .
mise exec -- pnpm exec tsx scripts/verify-pdf-container.ts
```

The verified arm64 image ran as UID 1000 with networking disabled, read-only root,
512 MiB container memory, one CPU, and 128 PIDs. It generated a 9,624-byte one-page
PDF containing `Café Привет PDF_OFFLINE_OK [U+1F331]`, extracted that text, checked
for active content, and rendered nonblank pixels using the embedded font.

## Review disposition

Review found no blocking issues. The client deadline suggestion was reproduced
and fixed; the container check is documented above. Per-account concurrency/rate
control and its authenticated HTTP error contract are now verified separately in
`resource-admission.md`; broader operational limits remain release gates. A repeated suggestion about corrupted model-override records was
already triaged in `model-capabilities.md` and is unrelated to PDF export.
