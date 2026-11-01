# Private documents and reusable knowledge

Supported formats are UTF-8 text, Markdown, CSV, JSON/common source code, PDF,
DOCX, XLSX, and PNG/JPG/JPEG. CSV/code are reference text, never executed.
[Offline English OCR](ocr.md) supports images and textless PDF pages; per-answer
frozen citations and source inspection are implemented. This remains a bounded
Stage 4 implementation, **not release completion**. [Consented vision inputs](vision.md)
now send sanitized image pixels separately from OCR excerpts. [Local full-text
indexing](document-index.md) is implemented; larger archives and stronger
sandbox/RSS limits remain outstanding.
Originals and derived text use crash-recoverable filesystem storage.

## Use and consent

Open **Documents and knowledge** from the history sidebar (on mobile, open history
first). Upload a file, optionally associating it with the current chat's project.
The account-private library is reusable across its chats/projects; association is
organization, not sharing. Other accounts cannot download, retrieve, cancel, retry,
or delete its files.

Text files become ready immediately. PDF/Office/image uploads persist their originals
and enter the processing queue. The panel refreshes status while open. Closing the
panel or disconnecting does not cancel jobs. **Cancel processing** stops queued or
running extraction; **Retry processing** reuses the stored original after failure,
cancellation, or interruption. Failed status refreshes explicitly offer **Reload
documents**, rather than silently retrying authentication/network failures.

Choose up to five ready files and enter keywords. **Preview excerpts** uses local
SQLite FTS5 word/prefix matching, ignoring case and accents, ranked by distinct
matches—not semantic retrieval. An empty query selects the beginning; punctuation
alone matches nothing. See [index lifecycle and benchmarks](document-index.md). Inspect filenames, extracted-line
ranges, text, and original SHA-256, then explicitly approve **Use document excerpts**.
Previewing alone changes no context and contacts no model or embeddings service.

Excerpts are copied as untrusted **user-level** evidence, not system instructions.
They count toward estimated context limits and remain selected until replaced or
removed. The latest run freezes its evidence. Source selection checks revisions
and rejects active generations. A deleted source cannot be newly retrieved or
attached, but deletion does **not** erase already copied excerpts or answers.
Remove active context to stop future inclusion; delete the chat to remove its
retained evidence. Imported historical source IDs grant no file permissions.

The model receives filenames and extracted-line ranges. PDF text has page labels;
spreadsheets have sheet/row/cell labels. These are inspectable excerpts, not an
automatic guarantee that model-written citations are correct. The per-answer
Sources panel inspects frozen evidence; see [citations](citations.md). Extracted line numbers do not refer to the original visual layout.

## Format and resource limits

- Twenty originals per account. Text: 1–128,000 UTF-8 bytes. PDF/DOCX/XLSX/PNG/JPG/JPEG:
  1–2,000,000 bytes. Extensions and signatures are checked; filenames are at most
  160 characters, without path separators or control characters.
- PDF: maximum 50 pages, at most 10 textless OCR pages. Text-bearing pages use
  their text layer; mixed-page images are not OCRed. PDF.js evaluation is disabled.
  Bounded rendering supports OCR, not scripts/actions. Images are limited to
  4 million pixels and a 4,096-pixel edge; PDF render scale is at most 2 within
  pixel bounds. See [OCR safety invariants and limitations](ocr.md).
- DOCX: main-document paragraphs, tabs, breaks, and table paragraph text. Headers,
  footers, embedded objects, and layout are not reproduced. Office embedded images
  are not OCRed.
- XLSX: inline/shared strings and stored cell values, at most 10,000 cells.
  Formula values are explicitly labelled cached and may be stale; formulas are
  never calculated. Dates retain their underlying stored values. Non-worksheet
  sheets are labelled as omitted; chart-only workbooks have no supported text.
- External Office links are never followed; link display text can still be read.
  XML DOCTYPE/entities, encrypted ZIPs, macros, duplicate/traversal members, and
  unsafe parts are rejected. ZIP limits: 1,000 members, 8 MB total expansion,
  2 MB per XML part, and XML nesting depth 128.
- One extraction child at a time, FIFO by enqueue time; retry joins the queue's
  back. Each child has a 30-second whole-child deadline, a 128 MB V8 heap limit,
  a 260,000-byte stdout bound, and at most 128,000 UTF-8 bytes of extracted text. Exceeding
  these bounds fails rather than silently truncating a claimed complete reading.
- The child receives no server environment variables. It is **not an OS sandbox**:
  it retains the server UID/filesystem/network privileges, and the V8 heap bound
  is not an RSS/cgroup limit. Stronger containment and broader hostile/complex
  fixture testing remain release-hardening requirements. Do not deploy this
  unfinished release as an untrusted public upload service.
- Retrieval returns at most eight 1,800-character excerpts for a 200-character
  query. Unicode pairs are not split; omission is explicit. Only extracted text,
  not images/layout or an entire oversized original, is represented.

## Persistence, recovery, and portability

Original bytes remain immutable under `uploads/documents/`; extracted text lives
under `derived/documents/`. SQLite retains ownership, job state, checksums, and
storage/extraction versions, not inline document payloads. Private UUID-keyed files
are flushed before metadata commits; legacy payload migration is resumable,
deletions use durable cleanup records, and startup reconciles recognized orphans.
See [filesystem lifecycle and upgrade precautions](file-storage.md). A database-only
backup is insufficient; preserve the complete stopped-instance data directory.

Repeated uploads with the same account, name, project, and checksum return the
existing file, including its failure status. Reload after an uncertain response;
retry processing explicitly rather than uploading a duplicate. No files are
silently removed to make room.

Startup marks formerly processing files interrupted; never-started queued files
resume. Graceful shutdown interrupts active work but preserves the queued backlog.
Cancellation/deletion cannot be undone by late worker results. Disabled accounts
cannot enqueue work; in-flight completion can settle safely. Storage errors pause
the queue and emit a fixed, content-free diagnostic rather than causing an
unhandled rejection or a busy retry loop. Repair storage and restart/wake the
service; processing rows are recovered on startup.

Downloads are authenticated `application/octet-stream` attachments with `nosniff`.
Text previews use escaped React text, not raw HTML. Ready validated images use
an authenticated-download object URL, revoked on close/replacement/unmount. Downloads are available even before
successful extraction. Deleting a file removes its original and derived text
from the library; historical chat copies follow the retention policy above.

Version-2 compact JSON backups include exact binary originals as base64 and
deduplicate repeated evidence; version-1 imports remain supported. Imports validate
canonical encoding, signatures, byte counts, checksums, and ownership references,
remap IDs atomically, and **discard binary derived text in favor of fresh queued
extraction**. Saved chat excerpts remain historical imported data. Exports require
ready documents and finished responses; retry/delete unsuccessful documents first.
The 8 MB wire / 64 MB expanded archive limits include binary encoding overhead. Old UTF-8-only backups
remain supported. Larger/streamed archives remain work; see [backups](backups.md)
and [stopped-instance operator backup/restore](operations.md).

## API

All routes require an ordinary account session under `/api/v1/chat`; cookie writes
require CSRF. Temporary-password sessions are blocked.

- `GET /documents`: private metadata and processing state; no original payload.
- `POST /documents`: multipart `file` and optional nonempty owned `projectId`;
  returns metadata, with `queued` for new binary files and `ready` for text.
- `GET /documents/:id/content`: exact original bytes as a safe attachment.
- `POST /documents/:id/cancel`: cancel queued/processing work.
- `POST /documents/:id/retry`: enqueue failed/cancelled/interrupted extraction.
- `DELETE /documents/:id`: delete original/derived record, not saved chat copies.
- `POST /documents/retrieve`: `{documentIds, query}`; nonready files return 409.
- `POST /conversations/:id/documents`: `{revision, selection}`, where selection is
  `{documentIds, query}` or `null`. The server builds evidence from owned records,
  never arbitrary client excerpts.

Multipart bodies allow 2,000,000 bytes plus 6,000 envelope bytes. Text files retain
the smaller per-file limit. Ordinary chat routes retain their smaller body limits.

## Verification and review

Current OCR proof: 343 tests across 45 files, production build, and 39 browser
cases per engine (117 total) pass. Container, manual live-model evidence, and
pending follow-up review are recorded in [OCR](ocr.md).

### Historical rich-document and filesystem validation

At the filesystem milestone, `pnpm check` passed formatting, lint, three TypeScript projects, and 240 tests
across 33 files. The production browser suite runs 31 cases per engine in Chromium, Firefox, and
WebKit. The rich-document flow uploads all three real formats over remote bearer
transport, waits for processing, approves excerpts, checks the model request,
compares original download bytes, exports/imports binaries with remapped IDs,
verifies forged derived text is ignored, and retries/deletes a malformed PDF.

Real parser and SQLite/API tests cover formats, shared strings, chart sheets,
external relationships, hostile ZIP/XML limits, output limits, cancellation,
ownership/CSRF, replayed uploads, FIFO retry, startup/shutdown recovery, storage
failure, deletion/late completion, backup re-extraction, and existing text behavior.
Chart-sheet and queue/storage regressions were observed failing before fixes.

Manual **375px Chrome** uploaded `aurora.pdf` (612 bytes), `borealis.docx` (828),
and `solstice.xlsx` (1,426), inspected their excerpts, and compared all downloaded
originals byte-for-byte. After explicit consent, the live endpoint
`http://127.0.0.1:11313/v1` with model
`unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL` returned:

- Aurora: **84**, **LANTERN**, citing `aurora.pdf`.
- Borealis: **96**, **CEDAR**, citing `borealis.docx`.
- Solstice: **108**, **IRIS**, citing `solstice.xlsx`.
- Correct total: **288**, without double-counting the cached formula value.

The first request failed under stale manual-test global settings (512 output
tokens and unrelated instructions). Explicit conversation instructions and a
2,048-token output budget produced the successful retry. The answer and evidence
survived reload; a browser-exported JSON backup preserved originals and transcript.
Viewport/document widths were both 375px. The earlier missing-control timeout was
a closed mobile sidebar after New chat; reopening history exposed Documents and
knowledge normally. Manual cancellation reached `cancelled`, retry reached `ready`,
and a malformed PDF failed, retried, and was deleted without another upload.

The updated production Docker image also extracted all three fixtures as UID 1000
with `--network none`, using only production dependencies. This verifies packaging
of the new parsers, not broader TLS/crash/disaster-recovery release gates.

Source-mode parser timing on Node v24.21.0, darwin/arm64, ten sequential samples
per format (including a fresh child each time): a 124,482-byte PDF averaged
211.84 ms (p95 214.99 ms); the 828-byte DOCX averaged 64.37 ms (p95 66.03 ms);
the 1,426-byte XLSX averaged 66.38 ms (p95 80.44 ms). Parent event-loop maximum
delay was 9.29 ms during the run. Other verification was running concurrently;
this is a bounded local sample, not a production load/RSS guarantee. The mobile
answer screenshot is `.playwright-mcp/rich-documents-mobile.png`.

The filesystem slice additionally upgraded the existing manual account after a
hash-verified stopped-instance safety backup. All four legacy originals retained
their hashes, all inline payloads were cleared, and original/derived files were 0600. At 375px, fresh previews read migrated PDF/DOCX/XLSX evidence and exact browser
downloads matched the pre-migration originals. A new Markdown audit file was
uploaded to disk and explicitly attached; the same local model returned
**SAPPHIRE-73**, `betterchat-filesystem-audit.md`, and total **288**. The dialog
intentionally remains open after approving evidence; close it before composing.

A local filesystem retrieval sample (Node v24.21.0, darwin/arm64) used five text
files totaling 639,000 bytes, five warm-ups, and 50 measured reads: mean **8.37 ms**,
p95 **9.30 ms**. This includes original/derived checksum validation and returns
bounded excerpts; it is not a concurrent-load or startup-scale guarantee.

Filesystem failure regressions distinguish damaged originals from capacity,
permission/read-only, and transient I/O faults without leaking paths or content.
Derived-write faults pause the queue and preserve the backlog; retry succeeds after
repair. Startup retries deferred deletion/orphan cleanup and rebuilds damaged
artifacts without substituting them for missing originals. A full-directory restore
test covers real text/PDF files, exact bytes, evidence, private modes, and ownership.

Fresh discovery confirmed the exact local GGUF ID. models.dev returned 235
providers, without that exact ID; metadata remains optional, not guessed.

Review triage: fixed chart-sheet/link compatibility, FIFO retry, graceful backlog
recovery, unhandled storage failures, and misleading no-text errors. Strengthened
adversarial fixtures so limits are tested against otherwise-readable documents.
Declined automatic retry of failed status refreshes in favor of the visible Reload
control. OS sandbox/RSS enforcement and richer sanitized parser diagnostics remain
explicit hardening work. The repeated stale-edit crash/typecheck finding is invalid:
a validated string message ID differs from `undefined`, short-circuiting before
`lastUser.text`; strict typechecks pass. The repeated starvation claim overlooks
the new FIFO enqueue timestamp and regression test. No further review loop is
needed solely to clear those repeated suggestions.
