# Remaining first-release work

Audit against PLAN.md after the integrated workspace UX pass (see `workspace-ux.md`), bounded offline English OCR, filesystem document lifecycle, and integrated text/PDF/Office document-processing,
explicit HTTP MCP, draft-recovery, and command-palette slices. This is a remaining-work list, not release
sign-off. Earlier account, provider/models.dev, durable chat, history, context,
rendering, search, document, and Docker evidence remains in their feature guides.

## Files and knowledge

- Consented, capability-gated PNG/JPG/JPEG vision inputs are implemented with
  sanitized pixels, metadata-only provenance, and an explicit image-token reserve;
  see [vision verification](vision.md). Real multimodal interpretation/provider
  compatibility remains unverified. Bounded image/textless-PDF English OCR,
  previews, PDF/DOCX/XLSX extraction, and exact-original backups with fresh OCR
  are implemented; see [OCR](ocr.md). Mixed PDF-page and Office embedded images
  are not OCRed.
- Stronger OS sandboxing/instantaneous per-process memory controls and broader
  complex-format fixtures. Linux children now have a 512 MiB polling RSS watchdog,
  close-before-release admission, and Compose 3 GiB/128-PID aggregate limits;
  see `parser-isolation.md`. This is not a native-code sandbox. Originals
  and derived text now use private UUID-keyed filesystem artifacts, versioned
  metadata, resumable legacy migration, and durable deletion/orphan recovery;
  see `file-storage.md`. Managed subprocess jobs provide persisted states, FIFO
  scheduling, cancellation/retry, shutdown/startup recovery, and input/output/time/heap
  limits. Full power-loss and offsite drills remain release gates.
- Larger retrieval capacity and representative complex document/table fixtures
  and multi-document answer-quality checks. Local private FTS5 indexing is now
  implemented with an explicit no-external-embeddings policy (`document-index.md`).
  Cold rebuilds remain synchronous within current small file/selection bounds.
- Per-answer frozen evidence, exact linked attribution, and source inspection are
  implemented; see `citations.md`. Larger archive/event payloads remain a gate:
  v2 archives now deduplicate repeated per-answer evidence (8 MB wire / 64 MB
  expanded limits), but durable event payloads and large unique/binary data remain
  bounded; see `backups.md`.
- Larger/streamed backups, long-transcript message paging and streaming deltas.
  Indexed summary pagination and on-demand loading support 1,000 stored chats with
  20 explicitly managed open views (`large-history.md`). Bounded paginated
  plain-text PDF conversation export is implemented; see `pdf-export.md`. Supported text, PDF, DOCX, XLSX, PNG/JPG/JPEG originals already round-trip
  through bounded v2 JSON backups; binary portability is not a missing feature.

## MCP and built-in execution

- Per-user OAuth is implemented and verified for the bounded DCR/same-origin
  profile: discovery/registration/PKCE/callback/session binding, refresh/revocation
  and cross-server token isolation, with cookie/remote-bearer fixtures and manual
  production-app/live-model proof (`mcp-oauth.md`). Third-party interoperability
  and broader provider profiles remain unverified.
- Shared built-in/MCP execution/approval and bounded model-driven tool loops are
  now implemented: per-chat selected definitions, per-call durable approval,
  session/configuration-bound dispatch, three-call/four-pass bounds and persisted
  history. See `model-tools.md` for final acceptance evidence and exact limits.
- Broader project/chat capability selection and policy beyond explicit result
  selection and connection-level tool allowlists.
- Non-text capabilities where supported and more representative third-party server
  interoperability. Approved scalar resource templates and frozen expanded-URI
  evidence are implemented (`mcp-resource-templates.md`); broader RFC6570
  operators are explicitly unsupported. No stdio/apps/legacy SSE are implied.
- Bounded model-tool edit/retry/Stop/restart semantics now preserve prior history
  and require fresh approval, never automatically replaying uncertain effects.
  Broader third-party side-effect interoperability remains a release gate; the
  existing explicit MCP ledger also prevents same-ID replay.

## Web

- Broader deployment URL/egress hardening. Explicit Parallel URL extraction is now
  implemented with public-only DNS-pinned header checks, bounded redirects,
  private/metadata blocking, separate consent and frozen source inspection
  (`url-reading.md`). Parallel's independent DNS/redirect/cache behavior remains
  a trusted-processor boundary, not an end-to-end pinning guarantee; local
  gateways require equivalent restrictions or isolated egress.
- Authenticated live Parallel/Brave provider validation. Protocol fixtures are
  verified; direct provider credentials were absent in the execution environment.
- Broader execution integration, provider-retention
  agreements and deployment-specific configuration verification.

## Core experience and compatibility

- Recoverable attachment selections and richer draft portability. Text composer/edit
  drafts and uncertain submission IDs now survive reloads, scoped by backend URL,
  server identity, account, and conversation; see `drafts.md`.
- Broader tool/reasoning/parameter runtime policies and member endpoint configuration.
  Exact-model image/tool/reasoning declarations and owner overrides are implemented;
  see `model-capabilities.md`. Vision now requires an explicit positive image
  declaration plus separate pixel consent. Bounded approved model tools are now
  implemented (`model-tools.md`); broader runtime policies remain unfinished.
  Explicit provider reasoning now has separate collapsed display, durable
  checkpoints, exports, and context omission; see `reasoning.md`. Safe explicit
  previews support a bounded flowchart/sequence subset; see `diagrams.md`.
- Complete accessibility, keyboard/mobile-keyboard, and long-transcript performance
  gates. Light/dark/system themes, reduced-motion handling, and keyboard/pointer
  sidebar resizing are implemented; see `appearance.md`. Existing scrolling and
  mobile geometry are not substitutes for the complete acceptance matrix.
- Searchable full-catalog selection, scoped favorites/recents, and manual model IDs
  are implemented and manually validated with the live GGUF model; see `model-picker.md`.
  Exact-model metadata overrides are implemented; runtime policies remain separate
  outstanding work.
- Hosted-model verification and model-specific multimodal/tool compatibility.
  The live local GGUF model and optional models.dev matching/discovery are already
  validated; do not replace exact endpoint IDs with guessed catalog entries.

## Security and operations

- Broader production TLS/proxy acceptance and streaming-drain/crash/power-loss
  recovery. Actual CA-verified HTTPS, Secure-cookie/CSRF/Origin/HSTS preservation,
  incremental UTF-8 flush, durable viewer disconnect/reconnect without a second
  invocation, and SQLite-persisted Stop cancellation are verified (`tls-proxy.md`);
  that test does not reopen the database or simulate power loss. The current core-flow suite now passes in Chromium/Firefox/WebKit,
  including remote-origin auth/streams/text uploads/tools; see `command-palette.md`.
  PDF/Office uploads, processing, evidence, and binary restoration now also pass
  all three engines. Current history and consented-vision coverage brings the matrix
  to 45 cases per engine (135 total), including URL-reading consent/provenance,
  OAuth and bounded model-tool approval flows. Current full checks pass 699 tests
  across 71 files (one Linux-only watchdog test skipped on macOS) and build;
  the rebuilt production image passes the separate Linux parser/RSS proof.
- Broader request-rate controls and deployment abuse boundaries. Per-account PDF
  and vision concurrency/rate budgets, child-close lease retention, and early
  stale/busy preflight checks are implemented (`resource-admission.md`).
- Cross-resource authorization sweep, parser/tool/OAuth/URL hardening, redacted
  diagnostics/log audit, deletion/retention review, simultaneous-stream benchmarks,
  and archive import admission/rate controls with maximum-state RSS measurements.
- Per-connection quarantine/repair for corrupted configuration records (including
  model metadata declarations); validated writes do not provide corruption recovery.
- Existing-volume permission migration/inspection. New files use 0600 and new
  application directories 0700; Docker's pre-created volume root remains 0755.
- Cross-host/offsite disaster recovery, crash/power-loss consistency, full fresh
  install walkthrough covering all eventual features, and complete public API,
  host-model/proxy/capability documentation.

Actual completed operations gates include non-root image build, owner setup/login,
container replacement, stopped-volume restore, identity/session preservation,
encryption-key roundtrip, actual Docker healthy events and graceful idle stop.
See `operations.md`; those are not blocked and should not be redone without a
relevant change.

## Blockers versus unfinished work

Missing paid search credentials prevent authenticated live-provider proof. They do
not block implementation, protocol fixtures, local model work, MCP/OAuth fixtures,
other file formats, browser tests, or release hardening. The remaining items above
are unfinished work—not evidence of an impossible roadmap or a reason to declare
completion.
