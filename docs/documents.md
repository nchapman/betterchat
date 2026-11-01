# Private text documents and reusable knowledge

This slice supports bounded UTF-8 text, Markdown, CSV, JSON, and common source-code
files. It does **not** complete Stage 4: PDF, DOCX/XLSX, OCR, image input, binary
archives, asynchronous processing workers, and a general citation side panel are
still pending. CSV/code are supplied as source text, not executed or evaluated.

## Use

Open **Documents and knowledge** from the chat sidebar. Upload a supported file,
optionally associating it with the current chat's project. The library is private
to the account and reusable across its chats/projects; associating a project is
organization, not a separate sharing boundary. Other accounts cannot list,
download, retrieve, select, or delete these files.

Choose up to five files and enter keywords. **Preview excerpts** uses local
substring matching of case-folded word terms, ranked by the number of distinct
terms present. It is not semantic retrieval. An empty query selects the beginning
of the chosen files. Inspect filenames, line ranges, text, and original-file
SHA-256, then explicitly approve **Use document excerpts**. Previewing alone does
not modify context or send anything to a model. There are no embedding calls.

Selected excerpts are copied into conversation context as untrusted **user-level**
evidence, not system instructions. They count toward the input estimate and
configured overflow checks. Future sends include the same selected excerpts until
replaced or removed; retrieval is not silently rerun for every prompt. The latest
run freezes its evidence for inspection, and **Context and instructions** shows
what is currently selected. The app supplies source names/ranges to the model;
model-generated attribution is not guaranteed to be correct or automatically
linked to a citation viewer.

Source selection uses optimistic revisions, rejects active runs, and refreshes
a stream-advanced revision without silently replacing another client's changed
selection. A deleted source cannot be newly retrieved/attached. Deleting an
original removes it from the library and retrieval, **not already copied excerpts
or prior assistant answers**. Remove active document context to stop inclusion;
delete the chat to remove its retained transcript/evidence. Imported detached
source IDs are historical metadata and never grant file permissions.

## Storage, bounds, and safety

- Twenty original files per account; each is 1–128,000 bytes. Supported filename
  extensions are explicitly allow-listed; filenames are at most 160 characters
  and cannot contain path separators or control characters.
- Strict UTF-8 decoding; empty, binary/control-character, unsupported-extension,
  oversized, and malformed uploads fail before storage. No parser subprocesses,
  code execution, macros, remote URLs, or hidden external requests.
- Originals are immutable and stored directly in SQLite with account/project
  ownership, byte count, creation time, and SHA-256. UTF-8 BOM and CRLF bytes are
  preserved. The bounded text slice needs no separate file/job consistency layer.
- Retrieval accepts at most five file IDs and a 200-character query; returns at
  most eight 1,800-character chunks. Unicode pairs are never split. Omission is
  explicit. Empty/no-match queries cannot accidentally attach invisible evidence.
- Previews use escaped React text, never raw HTML. Downloads are authenticated,
  `text/plain` attachments with `nosniff`, including uploaded HTML/source files.
- Originals and evidence are included in version-1 account JSON backups. File
  bytes/checksums and project references are validated; imported document and
  project IDs are remapped, including active/latest-run evidence when the original
  is present. Import is atomic and retains existing replay safety. The 8 MB
  archive cap remains; old backups without documents still import.
- New server-created files use a private 077 umask. Existing installations should
  review their volume permissions; the umask does not retroactively chmod files.
  See [operator backup/restore and Docker verification](operations.md).

Upload is not an idempotent command: after an uncertain response, reload the
library before uploading again. The UI provides this recovery guidance. There
is no automatic retry or deletion of old files to make room.

## API

All routes require an ordinary account session under `/api/v1/chat`; cookie writes
require CSRF. Temporary-password sessions are blocked.

- `GET /documents`: private metadata only.
- `POST /documents`: multipart `file` and optional nonempty owned `projectId`.
- `GET /documents/:id/content`: original UTF-8 bytes as an attachment.
- `DELETE /documents/:id`: remove original/library entry, not copied chat evidence.
- `POST /documents/retrieve`: `{documentIds, query}` → bounded source preview.
- `POST /conversations/:id/documents`: `{revision, selection}`; selection is
  `{documentIds, query}` or `null`. The server reconstructs evidence from immutable
  owned originals; arbitrary client-provided excerpts are not accepted here.

The multipart body limit is 128,000 bytes plus 6,000 bytes of envelope allowance;
other ordinary chat routes retain their smaller request limits.

## Verification

- `pnpm check`: **155 tests across 25 files**, formatting/lint, and three TypeScript
  projects including operator scripts. `pnpm test:e2e`: **26 Chromium tests**.
- Real SQLite/API tests cover ownership, CSRF, project isolation, exact BOM/CRLF
  downloads, unsafe markup, binary/unsupported/oversized rejection, multi-file
  retrieval, preview-before-consent, stale/running selections, context overflow
  before mutation, frozen evidence, deletion, counts, Unicode chunks, and atomic
  checksum-validated backup/import with remapped IDs and replayed receipts.
- The browser flow uploads two files over remote bearer transport, previews both,
  approves excerpts, checks evidence in the model request, inspects the run,
  verifies exact download bytes, deletes an original, removes active context, and
  reports unsupported PDF usefully.
- Review regressions reproduced an extra trailing excerpt newline/line number and
  an empty-project upload returning 500. Both failed before fixes and pass now.
  Downloads now follow the deferred object-URL cleanup pattern used for backups.
- Manual **375px Chrome** uploaded `betterchat-manual-orbital.txt` (174 bytes),
  inspected lines 1–4 and its checksum, selected excerpts, and inspected a
  **207-token estimated** input before sending. The real local endpoint
  `http://127.0.0.1:11313/v1`, model
  `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL`, answered **72 million credits (line 2)**
  and **ORCHID (line 3)** with the correct filename. The response and evidence
  persisted after reload. Viewport and document widths both measured 375px.
  A literal-space browser locator initially timed out because the model emitted
  narrow nonbreaking spaces (U+202F) in `72 million credits`. A subsequent reload
  inspected the actual DOM paragraph and asserted normalized whitespace matched;
  the stored/exported transcript also passed the content assertion. This was a
  validation-locator issue, not lost transcript data.
- The manual original download compared byte-for-byte with the upload; both had
  SHA-256 `b73537eed1541a1c9169d1edfe88ad0adab6f6d05971d0ab33259a0ba39ce76e`.
  A browser-exported account backup contained the identical original and the
  successful live-model transcript, checked with assertions against the artifact.
- Bounded retrieval measurement: Node v24.21.0, darwin/arm64, five 128,000-byte
  files (640 KB/query), a 200-character query, 50 samples: **17.62ms mean / 18.44ms
  p95** after case-folding each chunk once. This is a local single-process sample,
  not a concurrent-load or broader release-performance guarantee.

Review triage: preserve detached historical evidence rather than dropping it on
import; its UUID is not a download capability, and all file access is owner-checked.
Defer broader success-response parsing polish. Previously documented web-search
suggestions remain outside this slice; see [search review triage](web-search.md).
