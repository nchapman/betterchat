# Remaining first-release work

Audit against PLAN.md after the text-document/operator-backup slice (`07ebbb1`) and
the integrated explicit HTTP MCP slice. This is a remaining-work list, not release
sign-off. Earlier account, provider/models.dev, durable chat, history, context,
rendering, search, document, and Docker evidence remains in their feature guides.

## Files and knowledge

- PDF, DOCX, XLSX extraction; scanned-PDF/image OCR; image inputs for capable models.
- Isolated workers/jobs with progress, cancellation/retry/restart recovery and
  parser resource limits. Current UTF-8 decoding is small and synchronous.
- Larger/indexed retrieval and supported embedding policy; representative complex
  document/table fixtures and multi-document answer-quality checks.
- General citation/source side panel and linked attribution, not only inspectable
  copied filename/line/hash excerpts and model-written citations.
- Binary/file-inclusive archive extensions beyond supported UTF-8 originals,
  larger/streamed backups, large-history limits/performance, PDF conversation export.

## MCP and built-in execution

- Per-user OAuth authorization, discovery/registration/PKCE/callback/session binding,
  refresh/revocation and cross-server token isolation with representative fixtures.
- Shared built-in/MCP execution/approval infrastructure and bounded model-driven
  tool loops. Current MCP is one explicitly approved human-selected invocation.
- Broader project/chat capability selection and policy beyond explicit result
  selection and connection-level tool allowlists.
- Resource templates, non-text capabilities where supported, more representative
  third-party server interoperability. No stdio/apps/legacy SSE are implied.
- Full edit/retry/disconnect/restart semantics around automatic side-effecting
  model tools; current explicit MCP ledger prevents same-ID replay.

## Web

- Parallel extraction and arbitrary URL reading, with DNS/IP/redirect SSRF policy,
  metadata/private-network blocking, bounded content, and source inspection.
- Authenticated live Parallel/Brave provider validation. Protocol fixtures are
  verified; direct provider credentials were absent in the execution environment.
- Inline citation association, broader execution integration, provider-retention
  agreements and deployment-specific configuration verification.

## Core experience and compatibility

- Recoverable attachment selections and richer draft portability. Text composer/edit
  drafts and uncertain submission IDs now survive reloads, scoped by backend URL,
  server identity, account, and conversation; see `drafts.md`.
- Safe diagrams, explicit reasoning presentation, broader model
  capability overrides/policies, and member endpoint-configuration policy.
- Complete accessibility, keyboard/mobile-keyboard, theme/reduced-motion and
  long-transcript performance gates. Existing scrolling and mobile geometry are
  not substitutes for the complete acceptance matrix.
- Hosted-model verification and model-specific multimodal/tool compatibility.
  The live local GGUF model and optional models.dev matching/discovery are already
  validated; do not replace exact endpoint IDs with guessed catalog entries.

## Security and operations

- TLS/reverse-proxy Secure-cookie and disconnect behavior, and streaming-drain/crash
  recovery. The current core-flow suite now passes in Chromium/Firefox/WebKit,
  including remote-origin auth/streams/text uploads/tools; see `command-palette.md`.
  OAuth and future binary/multimodal flows still need their own browser coverage.
- Cross-resource authorization sweep, parser/tool/OAuth/URL hardening, redacted
  diagnostics/log audit, deletion/retention review, simultaneous-stream benchmarks.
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
