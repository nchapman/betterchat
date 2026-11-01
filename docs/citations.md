# Per-answer evidence and citation inspection

Approved document, web, and MCP evidence is copied onto each assistant answer at
its first non-whitespace answer text. Reasoning-only or failed replacements retain
the previous answer's evidence; successful replacements receive the new request's
snapshot, or no evidence. Partial answers retain their source snapshots. Older
messages are not assigned guessed historical provenance.

The context sent to the model labels excerpts with per-answer anchors:
`#source-document-1`, `#source-web-1`, and `#source-mcp-1`. Numbering is local to
that source kind and answer, not a global document identifier. Only exact approved
anchors and unambiguous exact original web URLs become inspection buttons. Unknown
anchors remain inert; other safe external links keep their ordinary behavior.
Matching does not infer that a model's claim is supported or correct.

Each answer also offers **Sources (N)** regardless of whether the model wrote a
citation. The modal shows literal excerpts, query/provider/date where applicable,
filename/line/hash attribution, truncation notices, or the saved MCP receipt. It
never fetches a URL, checks live original availability, executes a tool, or changes
future context. Document originals may have been deleted and MCP connections may
no longer exist; the panel explicitly distinguishes the frozen copy from a live
resource. Web originals open only through an explicit external link, without a
referrer. Untrusted markup remains literal text; automatic image loading remains
blocked.

Later requests and source removal do not erase earlier answer evidence. Historical
evidence metadata is not automatically reinserted into model input. JSON exports
preserve it; Markdown exports include escaped source records and citation-target
labels (not live intra-document navigation). Backups preserve copies and remap
original document IDs without changing citation anchors, including when originals
have already been deleted.

## Verification

- `pnpm check`: **322 tests across 42 files**, formatting, lint, and three TypeScript
  projects passed. Production build passed.
- Built application: **38 cases per engine**, Chromium/Firefox/WebKit, **114 total**.
- Tests cover first-answer checkpoints, failed/blank/reasoning-only replacement,
  later source removal, cancellation, restart, backup/import, exact and ambiguous
  URL matching, safe rendering, and exports.
- Browser coverage deletes an original, removes selected evidence, sends another
  answer without sources, and inspects the older citation. It verifies copied
  excerpts, no new model request, preserved draft/scroll, 375px geometry, and return
  focus. A WebKit pointer-focus failure was observed before explicitly focusing
  the opener before `showModal`; the complete final matrix passed afterward.
- Manual Chrome against `http://127.0.0.1:11313/v1`, exact model
  `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL`, returned **Aurora mission budget: 84**
  with an `Aurora.pdf` citation. After reload, inspection selected
  `#source-document-1`, showed `Mission Aurora budget 84 code LANTERN`, extracted
  lines 1–2 and SHA-256
  `c4f39f33133956ea6c25f59bdde2ec1b8f16b67e1dd8c3ef97507a914a999350`.
  The 375px page did not overflow, scroll stayed **3314.5 → 3314.5**, citation focus
  returned, and the exact whitespace/Unicode draft survived.

## Storage boundary and review disposition

Review found one nonblocking concern: full evidence copies increase serialized
conversation/event size and can make an evidence-heavy account reach the existing
**8 MB account-backup limit** sooner. No limits were bypassed, no evidence was
silently dropped, and original-file deletion does not erase these copies. Version-2 archive deduplication now addresses repeated per-answer copies on the
wire; see [backups](backups.md) for the measured 20-chat/800-message roundtrip,
8 MB wire and 64 MB expanded bounds, and backward-compatible v1 imports.
Larger/streamed archives and long-history/event payload benchmarks remain release
work. Durable event snapshots are not deduplicated by the archive change.
