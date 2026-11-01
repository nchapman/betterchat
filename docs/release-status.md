# First-release acceptance audit

**Status: incomplete; not production-ready.** This audit distinguishes implemented
and verified slices from the full requirements in `PLAN.md`. A passing current
suite is not evidence that unimplemented features exist.

## Goal criteria

| Criterion                                                                     | Status                                 | Evidence and boundary                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All roadmap deliverables implemented and verified                             | **Not met**                            | Required OAuth/automatic tools, richer file formats/OCR/images, URL extraction, diagrams/citation integration, capability policies, and release gates remain below.                                                                                                        |
| Behavior tests and manual Playwright exercise for meaningful completed slices | **Verified for current slices**        | `pnpm check`: 188 tests; `pnpm test:e2e:all`: 30 cases per engine, 90 total. Feature guides record manual local-model/UI exercises. This does not cover features not yet implemented.                                                                                      |
| Live local model and models.dev integration                                   | **Verified**                           | Manual palette-created chat returned `PALETTE_OK` from the exact GGUF model. Fresh `/v1/models` found 5 models; models.dev returned 235 providers, with no exact GGUF match. Unknown capabilities remain explicit. See `command-palette.md` and `provider-connections.md`. |
| Incremental commits, clean tree, explicit blockers                            | **Verified at the reported milestone** | History includes search `922ccae`, files/operations `07ebbb1`, MCP `53326dc`, drafts `ce0aeb3`, plus the palette/browser commit reported in the final command output. `git status --porcelain` is the authoritative final cleanliness check.                               |

## Roadmap-stage audit

| Stage                 | Implemented/verified                                                                                                                                                                                                          | Still required                                                                                                                                                                                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 — Compatibility     | Integrated assistant-ui/Hono/AI SDK streaming, live local GGUF, models.dev optional metadata, SQLite/container packaging, authenticated remote-origin flows including UTF-8 uploads, explicit HTTP MCP fixture                | Hosted-model proof, authenticated live Parallel/Brave and extraction, representative OAuth                                                                                                                                                                             |
| 1 — Foundation        | SQLite migrations, owner bootstrap/recovery, password/member lifecycle, revocable cookie/bearer sessions, CSRF/origin checks, encrypted provider/MCP secrets, Docker persistence/health/stopped restore                       | Complete deployment/security acceptance with eventual file/tool capabilities and TLS/proxy behavior                                                                                                                                                                    |
| 2 — Core chat         | Server-owned linear conversations, checkpoints/reconnect/retry/Stop/latest-edit, saved providers/model selection, Markdown/math/code actions, local drafts and uncertain request recovery, three-engine current-flow coverage | Capability overrides/policies, explicit reasoning UI, safe diagrams, richer attachments, complete themes/accessibility/mobile-keyboard/performance acceptance                                                                                                          |
| 3 — Workspace/context | Private projects/history/FTS, command palette, instructions/defaults, bounded context estimates and explicit compaction, usage, text exports, additive backups, selected evidence accounting                                  | PDF export, large-history performance, larger/binary archives and full general-tool accounting                                                                                                                                                                         |
| 4 — Files             | Private UTF-8 originals, safe downloads, bounded multi-file excerpts, explicit context consent, line/hash evidence, cleanup and backup/import                                                                                 | PDF/DOCX/XLSX, scanned-document/image OCR, image model inputs, isolated workers/jobs, larger/indexed retrieval, general source/citation panel, binary portability                                                                                                      |
| 5 — Web/MCP           | Parallel/Brave protocol adapters and explicit excerpts, HTTP MCP tools/resources/prompts, encrypted headers, explicit approval, bounded durable records, cancellation/interruption, replay tombstones                         | OAuth, model-driven bounded loops, common built-in/MCP execution, broader project/chat capability policy, resource templates/non-text support as applicable, arbitrary URL/Parallel extraction with SSRF enforcement, inline citation association                      |
| 6 — Release           | Docker build/nonroot install, replacement/persistence, healthy event, stopped-volume backup/restore, owner recovery, private new-file permissions, graceful idle stop, Chromium/Firefox/WebKit current-suite coverage         | TLS/reverse-proxy Secure-cookie tests, streaming drain/crash/power-loss drills, parser/OAuth/URL hardening, full authorization/log/deletion audits, simultaneous-stream/long-history benchmarks, offsite recovery, final complete-feature install walkthrough/API docs |

The more detailed work list is `remaining-roadmap.md`. Existing evidence is in
`accounts.md`, `provider-connections.md`, `history.md`, `projects.md`, `context.md`,
`rendering.md`, `documents.md`, `web-search.md`, `mcp.md`, `drafts.md`,
`command-palette.md`, `backups.md`, and `operations.md`.

## External blockers, narrowly stated

A fresh command checked environment presence without printing values:

```text
.env not found
PARALLEL_API_KEY: absent
BRAVE_SEARCH_API_KEY: absent
```

This prevents authenticated live search-provider proof in the available execution
environment. Deterministic HTTP fixtures are verified. It does **not** block OAuth
fixtures, tools, richer files, URL implementation, or release hardening. Docker,
all three browser engines, the local model, and models.dev were available.

No claim is made that the remaining implementation is impossible or that the
approach is exhausted. The first goal criterion remains unmet.
