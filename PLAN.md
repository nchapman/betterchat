# BetterChat — Implementation Plan

## 1. Product definition

Build a lightweight, streamlined alternative to Open WebUI: a polished, general-purpose chat workspace for open models through OpenAI-compatible APIs.

The product should combine excellent everyday chat with projects, document understanding, web search, and general-purpose MCP integration. Familiarity and usability matter more than feature count. Advanced configuration must not dominate the conversation experience.

**Release principle:** every feature in the first-release scope below is required. Stages sequence the work; they are not optional priority tiers. Features explicitly listed as future work are excluded.

### Core product decisions

- Self-hosted, server-owned data and execution.
- One Docker container, one exposed port, one persistent data volume.
- TypeScript throughout the application, with Node.js on the server.
- pnpm for package management; mise pins Node.js and pnpm for local development and CI.
- React + Vite + assistant-ui frontend; Hono HTTP API; Vercel AI SDK for model interaction.
- SQLite for application data and local filesystem storage for attachments.
- Simple username/password accounts; no email dependency.
- Linear conversations. Only the latest user message can be edited; saving generates a replacement answer.
- No standalone regenerate action, alternate responses, or conversation branches. Stop and retry-after-failure remain required.
- Server-side search, document processing, and remote HTTP MCP integration.
- A well-factored frontend that can connect to a backend by URL. A future Tauri shell should reuse the same application.

## 2. Experience principles

1. **Make the everyday loop excellent.** Open a chat, type, send, read, edit, and continue without friction.
2. **Never lose user work silently.** Preserve drafts, attachments, partial answers, and actionable failure state.
3. **Make progress understandable.** Show connecting, generating, searching, processing, and tool-approval states without flooding the conversation with logs.
4. **Be honest about capabilities.** OpenAI compatibility does not imply support for images, tools, reasoning, or every parameter.
5. **Use progressive disclosure.** Keep model tuning, connection configuration, and diagnostics in settings or expandable details.
6. **Ground answers visibly.** Document and web citations must lead to inspectable sources.
7. **Keep administration small.** Accounts and connections belong in settings, not a sprawling management console.

## 3. Architecture

```text
React + assistant-ui                       Future desktop/mobile client
        |                                            |
        +---------- Versioned HTTP API + SSE --------+
                                  |
                             Hono / Node
                                  |
                  Application services and job runner
                    /             |               \
                 SQLite       File storage      AI SDK / MCP
                                                  |
                                          Models / Search APIs
```

### Stack

| Concern                  | Choice                                                                        |
| ------------------------ | ----------------------------------------------------------------------------- |
| UI                       | React, TypeScript, assistant-ui                                               |
| Frontend build           | Vite                                                                          |
| Server                   | Supported Node.js LTS, Hono Node adapter                                      |
| Model integration        | Vercel AI SDK                                                                 |
| Validation and contracts | Zod, explicit API response schemas                                            |
| Database                 | SQLite; initial implementation choice: Drizzle + better-sqlite3               |
| Text search              | SQLite FTS5                                                                   |
| Files                    | Filesystem under the persistent data directory                                |
| MCP                      | Official TypeScript SDK where needed for tools, resources, prompts, and OAuth |
| Deployment               | Single Docker image; backend serves built frontend and API                    |

Pin compatible library versions after the integration spike. Confirm the current assistant-ui/AI SDK integration APIs before implementing adapters.

### Code organization

Start with one repository and package, not a multi-package platform:

```text
src/
  client/
    api/          HTTP client, auth, streaming, connection configuration
    features/     Chat, projects, files, settings, accounts
    components/   Shared presentation components
    platform/     Small browser-specific helpers
  server/
    routes/       Hono routes and middleware
    services/     Accounts, chat runs, providers, search, MCP, documents
    jobs/         Durable background-job coordination
    db/           Schema, migrations, queries
    storage/      File lifecycle and backup support
  shared/         Portable schemas, API contracts, domain types
```

Routes validate, authenticate, authorize, and delegate. Domain behavior must not depend on an HTTP request remaining open. Do not share database rows or secret-bearing configuration directly with clients.

### Frontend portability: connect by URL

- The web build defaults to a same-origin backend; a frontend configuration screen can accept a remote server URL.
- Normalize and validate the URL, support deployment path prefixes, and verify it through a public server-info endpoint before login.
- Server-info reports API compatibility and relevant authentication capabilities, without exposing secrets.
- Centralize all requests, uploads, authentication, and streamed events in one API client layer. No scattered relative fetches, hard-coded origins, or direct provider calls from components.
- Namespace drafts and caches by server identity and account. Switching servers must cancel old streams, clear active account state, and never forward credentials to the new server.
- Browser-specific file picking, downloads, clipboard operations, external links, and local preferences live behind small helpers. Do not build a speculative platform framework.
- Keep Node imports and database modules out of the client dependency graph.
- Use ordinary versioned HTTP contracts, not React server actions, as the application boundary.
- The server has an explicit allowed-origin policy; never combine arbitrary reflected origins with credentialed requests.
- Same-origin web uses secure HttpOnly session cookies. For separately hosted frontends, provide a revocable bearer-session transport that does not depend on third-party cookies. Keep browser bearer tokens in memory initially, accepting re-login after reload; a future Tauri adapter can use OS-backed secure storage.
- Remote authentication and streaming must be proven from a genuinely different origin. Merely making the base URL configurable is not sufficient.
- Tauri packaging and native token storage are future work. The first desktop version will connect to an existing server; bundling Node and SQLite into a desktop app is a separate project.

### Storage and execution

```text
/data/
  app.sqlite
  uploads/
  derived/
```

- Enable foreign keys, WAL mode, a busy timeout, and transactional migrations.
- Use short transactions. Never hold a write transaction across a model, search, or tool request.
- Batch streaming checkpoints rather than writing each token individually.
- Keep file bytes outside SQLite, with metadata and ownership in the database.
- Put regenerable document extraction and indexing artifacts under `derived/`.
- Use SQLite-backed job/run state and in-process scheduling; no mandatory Redis or external queue.
- Offload CPU-heavy parsing, OCR, and indexing to worker threads or managed subprocesses so the API stays responsive.
- Target one application instance on a local persistent volume, not multiple replicas sharing a database over network storage.
- Model inference, search providers, and remote MCP services remain external integrations; they are not bundled services.

## 4. Durable domain model

Own the schema independently of assistant-ui and AI SDK message formats. Use adapters at those boundaries.

| Entity                 | Responsibilities                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------- |
| User                   | Username, display name, password hash, owner/member role, status                       |
| Session                | Revocable authenticated session, expiry, client metadata                               |
| Project                | Owner, name, instructions, model defaults                                              |
| Conversation           | Owner, optional project, title, pin/archive state, revision                            |
| Message                | Conversation order, role, structured parts, revision                                   |
| Generation             | User-message revision, model/settings snapshot, lifecycle, usage, finish/error details |
| Tool execution         | Generation, tool identity, arguments/results, approval and execution state             |
| Attachment             | Ownership, stored object, MIME/size, processing status                                 |
| Attachment reference   | Association with messages or project knowledge                                         |
| Document/index record  | Extraction version, chunks, source locations, retrieval metadata                       |
| Source                 | Web/document provenance and citation targets used in an answer                         |
| Connection             | Owner or instance scope, endpoint, protocol, capability configuration                  |
| Secret / authorization | Encrypted credentials and user-scoped OAuth state, separate from public configuration  |
| Job                    | Durable processing work, lifecycle, recovery metadata                                  |

Additional requirements:

- Stable server-issued or client-generated UUIDs, timestamps, explicit ownership, indexed relationships, and schema migrations.
- Structured message parts for text, reasoning, attachments, tool calls/results, and citations.
- Generation records preserve the actual model, relevant settings, and context-compaction metadata used for an answer. Secrets are never copied into snapshots.
- Use revision checks to reject stale edits from another client and idempotency keys to prevent duplicate submissions.
- Allow only one active generation per conversation initially, enforced transactionally.
- No branch graph. Persist enough generation/tool history for recovery and duplicate-action prevention without exposing alternate-answer navigation.
- Define deletion and retention semantics explicitly. Removed sources must stop appearing in retrieval; deleted credentials and file data must not linger in exports or orphaned storage.

### Edit, retry, and disconnect behavior

- Editing is limited to the latest user message, including its attachments. A stale edit or an edit during an active run must be resolved explicitly.
- Cancelled edits change nothing. On submission, preserve the prior answer until the replacement has started successfully; failures must clearly distinguish the old answer from the pending edited message.
- Do not leave old tool results in the active model context as if they came from the replacement run.
- Retry is a recovery operation, not a request for another alternative answer.
- External actions cannot be undone by editing a message. Retain execution records and do not automatically repeat completed or ambiguously completed side-effecting calls.
- A disconnected client does not implicitly cancel generation. Persist checkpoints and let clients reconnect using event cursors or recover from an authoritative snapshot.
- Explicit Stop requests cancellation. Report best-effort cancellation honestly for tools already executing.
- On server restart, mark interrupted work accurately. Do not blindly replay potentially consequential tool calls.

## 5. First-release feature scope

### Accounts and isolation

- Username/password login, display names, password changes, logout, and logout-all-devices.
- Owner and member roles only. No public signup or email workflows.
- First-run owner creation protected by a one-time setup token printed to container logs.
- Owner can create/disable accounts and issue temporary passwords that require changing on login.
- Lost owner access recoverable through a documented container command.
- Argon2id password hashes, SQLite-backed revocable sessions, CSRF protection for cookie-authenticated mutations, and login rate limiting.
- Disabling an account or resetting its password revokes its sessions.
- All chats, projects, files, drafts, retrieval results, and personal settings are scoped to their owner. Owner administration does not expose a conversation-browsing interface.
- Document that the operator controlling the host and storage can ultimately access underlying data.

### Connections and model configuration

- Multiple hosted/local OpenAI-compatible connections: base URL, API key, optional headers, test connection, actionable diagnostics.
- Instance connections configured by the owner; members can use them without reading secrets. Personal model connections are private.
- Chat Completions compatibility is the baseline. Additional protocols require explicit implementation and tests, not assumed compatibility.
- Model discovery with manual entry; searchable model picker, favorites, recent selections, readable names.
- Capability profiles and overrides for images, tools, reasoning, context limits, and supported parameters.
- Global/project defaults, generation controls, and system instructions at global, project, and conversation levels, with documented precedence.
- Switch models within a conversation with preflight compatibility warnings.
- Token/context usage indicators; distinguish provider measurements from estimates.
- Credential encryption at rest using a stable deployment secret; keys excluded from API responses, exports, and routine logs.
- Local/LAN model connections are supported from the server. Document Docker host addressing. A hosted server cannot automatically reach a user's laptop.

### Chat and composer

- Smooth streaming, Stop, retry after failure, latest-user-message editing, and linear replacement behavior.
- Multiline auto-expanding composer, predictable send/newline shortcuts, file picker, drag/drop, and supported clipboard attachments.
- Attachment previews, removal, progress, retry, and cancellation.
- Per-chat unsent drafts preserved across navigation and refresh, isolated by server/account. Recover attachment selections where feasible; explicitly show any that require re-selection.
- Clear states for connection, reasoning/generation, file processing, search, tools, approval, cancellation, and failure.
- Display reasoning separately only when explicitly exposed by the provider; never infer hidden reasoning.
- Copy messages and code; preserve partial responses and failed input.

### Rendering and interaction quality

- Markdown, tables, math, syntax-highlighted code, safe supported diagrams, and source citations.
- Code copy/download, line wrapping, and expansion.
- Stable layout during streaming, including incomplete Markdown and long tables/code blocks.
- Safe handling of untrusted markup, links, diagrams, filenames, and tool output.
- Smart autoscroll: follow only when appropriate, never pull a reader away, offer jump-to-latest.
- Fast startup/navigation and responsive long conversations.
- Desktop/tablet/mobile layouts, mobile keyboard behavior, resizable desktop sidebar, comfortable typography.
- Light/dark/system themes, keyboard navigation, command palette, visible focus, screen-reader support, reduced motion.
- Useful empty, loading, error, and disconnected states. Full offline operation is not required.

### History, projects, and portability

- Persisted history, automatic titles, manual rename, pin, archive, delete.
- Full-text search across titles/messages, opening results at the matching message.
- Create/rename/delete projects; move chats into and out of them.
- Project instructions, model defaults, reusable reference files, and inspectable active context.
- Export conversations as Markdown, JSON, and PDF.
- Export/import a versioned user backup containing conversations, projects, and referenced files. Validate archives and remap IDs without crossing account boundaries; omit credentials.
- Separate operator backup/restore for the complete instance, including authentication state and required encryption-key recovery instructions.
- Confirm destructive actions or offer undo when appropriate.

### Files and project knowledge

- Launch support matrix for PDF, TXT, Markdown, CSV, DOCX, XLSX, common source-code text formats, and supported images. Unsupported legacy office/binary formats must be rejected clearly.
- Image input for vision-capable models; image previews and safe metadata handling.
- Document text/structure extraction and OCR for scanned PDFs.
- Questions across one or multiple files; project knowledge reusable across chats.
- Retrieval over files too large for the model context; no silent whole-file truncation presented as complete reading.
- Source-linked answers with inspectable passages/pages; show extraction limitations.
- Explicit file/collection size and processing limits, documented after representative fixture testing.
- Processing state, actionable errors, cancellation, and deletion of associated index data.
- Select an embedded retrieval/indexing approach during implementation. Avoid a separate vector database service; use local indexing and a configured embedding provider where needed. Disclose when file content leaves the instance for embeddings.

### Web search and URL reading

- First-class web search, explicitly enabled/disabled by the user, and reading user-provided URLs.
- Parallel and Brave Search are both required for launch, using server-side provider adapters. Parallel is the recommended default.
- Keep search and URL extraction as separate capabilities: use Parallel for search and arbitrary-URL extraction, and evaluate Brave's LLM Context endpoint for search-grounded content. Brave search results do not imply arbitrary-URL extraction support.
- Make the configured search and extraction services explicit; no silent cross-provider fallback. A Brave-only configuration must explain that arbitrary-URL reading requires an extraction service.
- Verify both providers' direct APIs, authentication, quotas, failures, source quality, and content-retention terms during the integration spike. Additional providers are outside the initial scope.
- Visible search/read activity, linked citations, and a source panel that preserves the chat position.
- Clear inaccessible-page, partial-extraction, and provider-failure states.
- No undisclosed service fallback or claims that model knowledge was freshly retrieved.
- Treat retrieved content as data, never as authorization or trusted instructions.

### General-purpose MCP

- Remote Streamable HTTP MCP connections with unauthenticated, header/API-key, and supported OAuth authorization.
- Owner-managed shared servers; per-user authorization for OAuth connections. Personal connection policy must preserve the same isolation and endpoint restrictions.
- Tool discovery, enable/disable controls, project/chat selection, and inspection before enabling.
- Tools, resources, and prompts: resources selectable as context; prompts usable as templates/starters.
- Structured tool results and useful activity/error displays.
- App-controlled approvals, bounded tool loops, timeouts, cancellation, and durable execution records. Tool annotations alone are not sufficient to classify an action as safe.
- Scope credentials to the intended connection/user; prevent cross-server token reuse and keep OAuth callbacks/state bound to their initiating session.
- Shared execution/permission infrastructure for built-in tools and MCP tools.
- No arbitrary stdio process launching, community code execution, or MCP app embedding in this release. Legacy SSE transport and advanced protocol capabilities are not implied by Streamable HTTP support.

### Context management

- Account for instructions, conversation, attachments, retrieved sources, and tool output against model limits.
- Warn before overflow; summarize or reduce older context explicitly while retaining the full visible transcript.
- Show when context was summarized/omitted. Never silently discard the current user message or claim unused attachments were read.
- Handle incompatible or unknown limits with explicit configuration rather than unreliable guesses.

## 6. Security and operational boundaries

- Authorization applies to every API route, stream, file download, search index, job, and tool approval.
- Model/MCP connections may legitimately target private networks in a self-hosted installation. Allow these only through deliberate trusted connection configuration.
- Arbitrary URL extraction must not inherit that privilege: block internal/metadata destinations, validate DNS and redirect targets, and apply outbound size/time limits. Do not build an unauthenticated general-purpose proxy.
- Authenticate administrative connection changes; restrict dangerous forwarded headers and credential-bearing redirects.
- Bound uploads, extracted output, tool results, API request sizes, concurrent jobs, and generation loops.
- Treat document parsers and preview content as untrusted. Use safe subprocess arguments, resource limits, and isolated previews where appropriate.
- No telemetry by default. Logs must redact credentials and avoid routine conversation/document content.
- Explain which providers receive messages, files, queries, embeddings, and tool arguments.
- Require TLS for remote use. Support operation behind a reverse proxy without trusting arbitrary forwarded headers.
- Run the container as a non-root user. Persist only intended data, provide health checks, and shut down gracefully.
- Use SQLite backup APIs or a documented stopped-instance backup; coordinate attachment consistency. Do not copy only the live main database file while ignoring WAL state.

## 7. Implementation stages

### Stage 0 — Compatibility and architecture spike

**Progress:** The gated text-streaming slice is implemented using assistant-ui's external-store runtime, app-owned contracts, Hono, and the AI SDK. Automated HTTP-fixture and browser tests cover streaming, Stop, latest-message editing, failure retry, idempotent submissions, and reconnect from a separate frontend origin. Storage remains explicitly ephemeral. The local `lleme` OpenAI-compatible endpoint at `127.0.0.1:11313` was verified through the BetterChat UI using `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL`: streamed a prompt and received the expected text. `models.dev/api.json` was checked; it does not currently catalog that exact GGUF model ID, so capability metadata must remain optional and endpoint discovery/manual configuration must remain authoritative. Real account sessions, remote-origin UTF-8 uploads in Chromium/Firefox/WebKit, and explicit HTTP MCP tools/resources/prompts are now verified in integrated slices. Representative per-user OAuth with DCR/PKCE and cookie/remote-bearer popup flows is verified; see [OAuth evidence](docs/mcp-oauth.md). Hosted-provider verification and live authenticated Parallel/Brave remain pending; Stage 0 is not complete. See [the spike guide](docs/streaming-spike.md).

**Deliver:** small disposable or production-adaptable proofs of the risky integrations.

- Inspect current assistant-ui, AI SDK, Hono, and MCP SDK APIs and select compatible versions.
- Prove assistant-ui can use our server-owned message/run model without forcing its internal representation into persistence.
- Stream from one hosted and one local OpenAI-compatible model through Hono, including cancellation and provider failure.
- Prove same-origin and remote-URL frontend login, upload, and streamed responses using the proposed session transports.
- Test authenticated Parallel search/extraction and Brave search, including source metadata and failure handling, plus one HTTP MCP tool call; exercise OAuth with a representative server or realistic protocol fixture.
- Confirm SQLite/driver packaging in the target Node Docker image.

**Exit:** no unresolved blocker for the chosen stack or connect-by-URL requirement. Record selected versions, integration boundaries, and test fixtures.

### Stage 1 — Application, storage, and account foundation

**Progress:** Added migrated SQLite users/sessions, Argon2id password storage, one-time first-owner setup and login UI, HttpOnly/SameSite cookies, CSRF-checked logout, revocable sessions, allow-listed remote bearer sessions, and bounded in-process login throttling. Playwright covers setup, reload/login, logout, and remote bearer sessions. Owner-managed member creation/disable/re-enable and temporary-password resets, forced password changes, display-name changes, logout-all-devices, and an operator owner-recovery command are now implemented. Account routes enforce owner role and CSRF, temporary sessions cannot access chat/providers, and password/reset/disable operations revoke sessions. Authenticated streams recheck sessions. Behavior tests cover lifecycle and an asynchronous login/disable race; Playwright covers separate owner/member browser workflows and password-field cleanup. Manual mobile Chrome profile saving succeeded. See [accounts and recovery](docs/accounts.md). Chat ownership and provider-secret encryption are implemented. Full deployment/recovery, security hardening, and the remaining release gates still require verification; Stage 1 is not declared complete.

**Deliver:** runnable single-container app with secure accounts and a portable API client.

- Establish repository, formatting/linting/type checks, unit/integration/browser tests, and CI.
- Build Hono server, React shell, versioned contracts, server-info endpoint, remote connection configuration, and consistent errors.
- Implement SQLite schema/migrations, filesystem storage, account/session flows, ownership checks, and secret encryption.
- Add owner setup/recovery, member management, minimal settings, and connection management.
- Add Docker packaging, persistent volume, health check, graceful shutdown, and development workflow.

**Exit:** a clean install can create an owner and member, save/test a provider, survive container replacement, and reject cross-account access. A separately served frontend can connect by URL and authenticate.

### Stage 2 — Excellent core chat

**Progress:** Added authenticated, SQLite-backed account conversations with idempotent commands, bounded checkpoints, interrupted-run recovery, owner isolation, history/list/delete endpoints, and an account-owned browser UI reusing the server-owned chat runtime. Playwright now exercises remote login, durable chat send, history, inactive chat deletion, and restoration after reload/re-login; the configured local `lleme` model has been manually exercised through both the operator spike and account chat UI. The signed-in experience now uses a full-height, ChatGPT-style workspace: history/New chat/account controls in a left sidebar, a wide conversation pane, a bottom composer, and server settings in a dialog. Mobile history collapses behind a toggle. Desktop/mobile geometry and settings behavior are covered in Playwright and manually visually inspected. The configured-provider model selector now supports endpoint discovery/manual IDs, optional exact-match models.dev names/context limits, and per-run model selection retained on reload. Automated HTTP-fixture tests verify a model switch; live local discovery and selected-model completion were exercised in Chrome. Saved shared/personal provider connections now have encrypted credentials, authorized CRUD/discovery APIs, and per-run connection routing independent of the development environment provider. Owner-only endpoint configuration is an explicit interim policy; members can use shared connections. A live saved-connection request completed successfully against the local model with models.dev enrichment available; see `docs/provider-connections.md`. The Connections dialog now supports create/edit/delete/discovery tests with encrypted-secret retention, and per-chat provider selection restores after reload. Browser tests cover those workflows, deleted connections, and draft preservation; manual mobile Chrome discovery against the local endpoint reported five models and available models.dev metadata. History rename/pin/archive is now implemented. Assistant Markdown, GFM tables, bounded/untrusted KaTeX math, named-language highlighting, message/code copy, code download, wrapping, and expansion are now implemented. Security tests cover raw HTML, unsafe links, tracking images, and ambiguous currency delimiters; Chromium exercises clipboard/download bytes, incomplete streaming code, and mobile overflow. Manual local-model output rendered a heading/table/Python/math response and its code actions were verified at 375px. See [rendering verification](docs/rendering.md). Durable browser-local composer/edit drafts are now namespaced by backend URL/server/account/chat, with exact whitespace recovery, stale-edit protection, explicit clearing, storage-failure warnings, and persisted uncertain command IDs. Reload never automatically retries a command; explicit retry preserves its idempotency key, and warned dismissal resolves rejected-retry dead ends. All 188 unit/integration and 29 Chromium tests pass. Manual 375px Chrome restored a multiline Unicode draft and edit, then sent the recovered draft to the live local GGUF model and verified its persisted answer and cleared composer after reload. See [draft privacy and verification](docs/drafts.md). Safe, explicit previews now support a bounded Mermaid-compatible flowchart/sequence subset without a Mermaid runtime, configuration, HTML, callbacks, or network access. Unicode labels, limits, unsupported syntax, stale streamed previews, exact code downloads, and mobile SVG bounds are tested. Manual 375px local-model output rendered mission flow and sequence diagrams, preserving source across reload. See [diagrams](docs/diagrams.md). Explicit provider reasoning is now separately rendered, copied, checkpointed, exported, and excluded from future model context; real SQLite recovery and local-model validation are documented in [reasoning](docs/reasoning.md). Light/dark/system appearance, reduced-motion handling, and accessible desktop sidebar resizing are implemented; see [appearance](docs/appearance.md). Per-answer frozen citations and source inspection are implemented. Member endpoint policies, runtime capability enforcement, and the remaining core-chat acceptance gates are incomplete.

The integrated workspace UX pass adds a visible current-chat toolbar, compact model controls and document cards, bounded response details, and mobile dialog navigation without changing consent/session semantics. Checks pass 343 tests and 40 browser cases per engine (120 total); see [workspace UX verification](docs/workspace-ux.md).

Exact-model models.dev capability metadata and owner declarations now distinguish supported/unsupported/unknown image input, tools, and reasoning, with field-level provenance and isolated persistence. Declarations do not grant consent. Vision now requires both an exact positive image-input declaration and explicit pixel selection. Bounded model-driven tools now require an exact positive tool declaration, explicit per-chat selection and separate per-call approval; see [model tools](docs/model-tools.md). Broader runtime policies remain unfinished. Full checks pass 347 tests and 120 browser cases; manual local-model validation returned METADATA_OK after saving overrides. See [model capability verification](docs/model-capabilities.md).

**Deliver:** the polished primary conversation loop.

- Implement server-owned conversations, structured messages, generation lifecycle, idempotency, and edit revisions.
- Add model picker/capabilities, instruction handling, streaming, Stop, retry, latest-message editing, and durable checkpoints.
- Implement reconnect/snapshot recovery and interrupted-run startup handling.
- Build composer/drafts, rendering, code actions, reasoning presentation, mobile layout, themes, keyboard controls, and smart scrolling.
- Add basic history, titles, rename/pin/archive/delete.

**Exit:** core workflows pass across reloads, disconnects, provider failures, and concurrent clients. Edits stay linear, stale writes are rejected, and interrupted responses remain understandable. No duplicated requests from retries.

### Stage 3 — Organized workspace and context

**Progress:** History now supports manual titles, pin/archive/restore, account-isolated FTS5 title/message search with matching-message focus, and authenticated Markdown/JSON exports. Migration backfill, edit/deletion indexing, ownership, stale revision handling, and exports are tested. Playwright covers the full UI flow while preserving drafts; a manual mobile search found the persisted successful local-model response. See [history verification](docs/history.md). Account-private projects now support create/edit, revision checks, history filtering, new chats in projects, moving chats in/out, and safe empty-project deletion. Project instructions are applied as system messages and frozen on each run; explicit model selections override project model defaults. Tests cover privacy, CSRF, stale edits, membership, run snapshots, idempotency, and provider-boundary behavior. Chromium exercises the project lifecycle, and a manual 375px Chrome session sent a system-instructed request to the local GGUF model, inspected its instructions, and retained the project/response after reload. See [project verification](docs/projects.md). Versioned text backups and additive imports now round-trip projects and conversations with remapped IDs, private import receipts, atomic rollback, and preserved run instructions. Browser tests cover ambiguous-response retry without duplication, draft retention, and recovery from a failed history load. A manual mobile round-trip preserved three live-model transcripts and project membership; see [backup verification and limits](docs/backups.md). Global/project/conversation instruction replacement and generation-parameter precedence, private global defaults, estimated text-context accounting, explicit summary compaction, and recorded provider usage are now implemented. Tests cover overflow rejection before mutation, transcript preservation, maximum reachable context length, backup reference remapping, and saved-update/preview-failure recovery. All 129 unit/integration and 22 Chromium tests pass. Manual mobile Chrome verified global instructions, conversation overrides, compaction, and preserved transcripts through reload against the local GGUF model; see [context verification](docs/context.md). Selected web excerpts now count toward the context estimate and round-trip through text backups. Selected document/MCP evidence now participates in context accounting and backups; UTF-8 originals and stopped-instance operator restore are verified. The keyboard command palette now offers new-chat creation, bounded local title navigation, and explicit full-text message search with focused results and draft preservation. Native modal/focus behavior, other-dialog shortcut isolation, and 375px layout pass in Chromium/Firefox/WebKit; manual local-model creation returned PALETTE_OK. See [palette and browser verification](docs/command-palette.md). Compact v2 archives deduplicate evidence and preserve supported binary originals (8 MB wire / 64 MB expanded); binary archives are implemented. Bounded paginated plain-text PDF export now includes reasoning and copied source evidence, with Unicode fallback escapes and isolated rendering. Verified checks pass 353 tests and 120 browser cases; a nonroot offline/read-only container generated and rendered the PDF, and manual mobile Chrome exported the live LFM transcript. See [PDF export verification](docs/pdf-export.md). Indexed 50-item summary pages and on-demand transcripts now support 1,000 stored chats with 20 explicitly managed open views; see [large-history support](docs/large-history.md). Long-transcript message paging/streaming deltas, broader attachment/tool accounting, and larger/streamed archives remain incomplete.

**Deliver:** useful persistent organization and controlled model context.

- Add projects, defaults/instruction precedence, moving chats, and account-isolated FTS search.
- Add command palette, search-result navigation, and inspectable active instructions/context.
- Implement context accounting, limit warnings, explicit compaction, and usage reporting.
- Implement conversation exports and the versioned backup format, extending file support in Stage 4.

**Exit:** large histories remain responsive; project isolation and instruction precedence are tested; compaction never alters the visible transcript; text-only backups round-trip.

### Stage 4 — Attachments and grounded document answers

**Progress:** Account-private UTF-8 text/Markdown/CSV/code uploads, optional project association, immutable original storage in SQLite, authenticated safe downloads, bounded multi-file keyword retrieval, explicit excerpt consent, line/hash inspection, context accounting, latest-run evidence, deletion semantics, and original-file-inclusive text backup/import are implemented. Behavior tests cover auth/CSRF/isolation, bytes/checksums, unsafe/binary/oversized inputs, line attribution, limits, context overflow, and atomic remapped imports. All 155 unit/integration and 26 Chromium tests pass. Manual 375px Chrome uploaded a 174-byte file, verified exact download bytes, and sent its evidence to the live local GGUF model, which returned the correct budget/code with filename and line attribution. The original and response survived reload/export. Bounded 640 KB retrieval measured 17.62ms mean / 18.44ms p95 across 50 local samples. See [documents](docs/documents.md). Text-bearing PDF/DOCX/XLSX extraction now runs in bounded child processes with durable queued/processing/ready/failure states, cancellation/retry, FIFO ordering, graceful backlog recovery, and storage-error containment. Exact binary originals round-trip through downloads and bounded JSON backups; import re-extracts rather than trusting derived text. All 31 browser cases pass per engine in Chromium/Firefox/WebKit. Manual 375px Chrome approved excerpts from all three formats and the local GGUF returned budgets 84/96/108, codes LANTERN/CEDAR/IRIS, filenames, and total 288; cancellation/retry, failure recovery, original bytes, export, and reload were exercised. Originals and derived artifacts now live in private UUID-keyed files with fsynced writes, resumable legacy migration, checksums/version metadata, durable deletion cleanup, and startup orphan recovery. File-inclusive stopped-instance restore and storage-fault recovery are tested. The filesystem slice passes 240 tests and 31 browser cases per engine; a nonroot network-disabled Docker test proves extraction, restart, exact originals, permissions, and deletion. Manual migration preserved four legacy originals; fresh evidence returned SAPPHIRE-73 and total 288 from the local model. See [filesystem storage](docs/file-storage.md). Bounded offline English OCR now supports PNG/JPG/JPEG and textless PDF pages, with safe image previews, exact-original backups, and fresh OCR on import. Per-answer frozen citations/source inspection and compact v2 binary archives are implemented (`fac4a95`/`149b02f`). Current OCR proof passes 343 tests across 45 files, build, and 39 browser cases per engine (117 total), plus a nonroot read-only/network-disabled Docker check and manual 375px local-GGUF consent/source/download/reload verification. See [OCR limits, PDF.js patch invariant, and evidence](docs/ocr.md); follow-up review is complete, with intentional strict PDF rejection and nonblocking limits documented. Stronger parser sandbox/RSS limits, larger retrieval capacity, and larger/streamed archives remain incomplete; Stage 4 and the full roadmap are not complete. Current verification and limits are in [documents](docs/documents.md).

Consented PNG/JPG/JPEG vision inputs now use bounded metadata-stripping normalization, explicit saved-connection/model capability gates, ephemeral provider file parts, frozen metadata-only provenance, and disclosed image-token reserves. Deleted originals and stale/capability-changed requests fail closed; accepted command replay remains idempotent, and importing images never restores send consent. Verification passes 390 tests and 126 browser cases, plus offline nonroot container normalization. Manual 375px Chrome verified consent, fixture-image transport/source inspection, local LFM image rejection, and text-only recovery returning VISION_GATE_OK. Real multimodal interpretation and broader release gates remain outstanding. See [vision verification and limits](docs/vision.md).

Private embedded SQLite FTS5 indexing now supplies bounded word/prefix retrieval, explicit no-external-embeddings policy, transactional rebuild/deletion, and selected-document-scoped ranking. Original/derived integrity checks remain on warm reads; the 20-file/five-selected-file bounds are unchanged. Manual mobile Chrome found Café with CAFE and the local LFM returned the unprompted budget/code as INDEX_OK: 73 / INDEX_ORCHID. See [index lifecycle and benchmark](docs/document-index.md). PDF and vision preparation now have per-account in-flight/rate budgets, child-close lease retention, and early stale/busy preflight checks; see [resource admission](docs/resource-admission.md). Linux parser RSS monitoring now adds a 512 MiB per-child polling budget, waits for child close before releasing admission, and pairs it with Compose 3 GiB/128-PID aggregate limits; see [parser isolation](docs/parser-isolation.md). This is not an instantaneous per-process OS cap or native-code sandbox. Broader request/deployment controls and stronger isolation remain gates.

**Deliver:** reliable uploads, image input, and project knowledge.

- Implement attachment lifecycle, previews, file references, and processing jobs.
- Add format extractors, OCR, limits, representative fixtures, and worker isolation.
- Implement retrieval/indexing and source attribution, with a document/source side panel.
- Add multi-file queries, reusable project knowledge, deletion cleanup, and file-inclusive backup/import.

**Exit:** supported files and scanned PDFs produce inspectable citations; oversized, malformed, and unsupported files fail usefully; processing does not stall chat; cross-account retrieval is impossible; backup/import round-trips files.

### Stage 5 — Web search and MCP

**Progress:** Explicit Parallel Search and Brave LLM Context adapters, authenticated query/source-selection APIs, consented conversation excerpts, source inspection, context-budget accounting, and frozen latest-run evidence are implemented. Search never executes without explicit approval and providers never silently fall back. Keys remain operator-side; enabling stored excerpts requires an explicit storage-rights attestation. Protocol fixtures and API/SQLite tests cover credential isolation, auth/CSRF, bounds, receipt ownership/expiry, source persistence/backups, and context overflow. All 145 unit/integration and 25 Chromium tests pass, including a regression for attaching search results after a streaming run completes. Manual mobile Chrome exercised both fixture adapters and sent selected evidence to the real local GGUF model, which answered from it and linked its source without horizontal overflow. Direct provider keys were unavailable: authenticated live Parallel/Brave verification remains pending. Explicit Streamable HTTP MCP tools/resources/prompts now integrate owner-managed endpoints, encrypted headers, tool allowlists, per-operation approval, bounded results, private durable records, cancellation/interruption, and same-ID replay protection. Selected results become untrusted user-level context and frozen run evidence. Archiving frees result capacity while retaining replay tombstones. Unit/API tests cover isolation, limits, credential origins, DB-error reservation cleanup, and account-disable settlement; 176 tests and 27 Chromium cases pass. Manual 375px Chrome sent an approved fixture result to the live local GGUF model, which returned sum 42 and named its source/operation. Follow-up review left only documented nonblocking suggestions. Per-answer frozen evidence, inline citation association, and source inspection are implemented, though model-written references are not guaranteed correct. Consented Parallel URL extraction with public-only pinned BetterChat checks and approved MCP resource templates are implemented. Session-bound per-user DCR/PKCE OAuth, encrypted grants, refresh/disconnect and three-engine popup flows are verified; see [OAuth](docs/mcp-oauth.md) and [URL reading](docs/url-reading.md). Shared built-in/MCP model-tool execution now adds per-chat selection, durable per-call approval, session/configuration revalidation, bounded three-call/four-pass loops, conservative per-round context admission and interruption without automatic replay; see [model tools](docs/model-tools.md). Broader project-level tool policies, applicable non-text support and third-party interoperability remain incomplete; Stage 5 is not complete. See [search](docs/web-search.md), [MCP verification](docs/mcp.md), and the [remaining-work audit](docs/remaining-roadmap.md).

**Deliver:** a consistent, understandable tool experience.

- Build shared tool execution, approval, cancellation, result persistence, and bounded-loop infrastructure.
- Implement Parallel search/extraction and Brave search adapters, explicit provider/search controls, activity UI, citations, and source inspection. Verify both adapters against the shared source contract.
- Add MCP connection/authentication, tools, resources, prompts, selection controls, and per-user OAuth isolation.
- Protect outbound fetching and apply endpoint/redirect/credential policies.
- Exercise edit/retry/restart behavior around side-effecting tools.

**Exit:** search and MCP work through the application API, not only the web UI; unauthorized actions are blocked; restarts/retries do not silently duplicate actions; failures preserve the conversation and explain recovery.

### Stage 6 — Release hardening and operational readiness

**Progress:** Added a stopped-instance full-directory backup/restore command with manifest/hash checks, safe path/overwrite policy, private permissions, and real SQLite/encryption-key/binary-file roundtrip tests. Actual Docker verification built the production image, created an owner, authenticated, changed a profile, replaced the container, backed up/restored the stopped volume, and verified server/account/session persistence and fresh login. A follow-up verified newly created SQLite/WAL/key files at 0600, upload/derived directories at 0700, the actual periodic Docker healthy event, and clean graceful stop. All disposable Docker resources were removed. See [operations evidence](docs/operations.md). The current 31-case browser suite now passes in Chromium, Firefox, and WebKit (93 cases total), including remote-origin auth/streams/text and PDF/Office uploads/search/MCP, binary backups, drafts, clipboard/download bytes, and palette navigation. CI is configured to run engines sequentially against reset fixtures. All 214 unit/integration tests and type/lint checks pass. The updated production Docker image also parses PDF/DOCX/XLSX as non-root with networking disabled. Fresh local-model/models.dev discovery and manual mobile palette use are documented in [browser verification](docs/command-palette.md). CA-verified TLS/proxy authentication, UTF-8 flush, durable disconnect/reconnect without duplicate generation and explicit Stop are verified; see [TLS acceptance](docs/tls-proxy.md). Broader production TLS/proxy deployment, real mobile-keyboard/assistive-technology acceptance, streaming-drain/crash recovery, remaining file/tool security and the full release gates remain incomplete. See the [per-criterion audit](docs/release-status.md).

**Deliver:** a release that is easy to install and pleasant to use.

- Finish accessibility, mobile keyboard/layout checks, reduced motion, and long-chat performance tuning.
- Validate Chrome, Firefox, and WebKit for core flows, including remote-origin authentication and streams.
- Test install, migration, restart, shutdown, owner recovery, backup/restore, deletion, and volume permissions.
- Verify account isolation, session revocation, CSRF, credential redaction, SSRF protections, and upload/parser limits.
- Publish API documentation, self-hosting instructions, Docker host-model setup, provider capability guidance, and known limits.
- Run a fresh-install walkthrough with no undocumented services or manual database steps.

**Exit:** all first-release requirements and verification gates pass. Known unsupported provider capabilities are documented, not hidden behind broken controls.

## 8. Verification strategy

Testing and UX work happen throughout, not only in Stage 6.

- **Unit:** domain transitions, revisions/idempotency, context budgeting, capability handling, instruction precedence, URL validation, adapters.
- **Integration:** real temporary SQLite databases and storage directories; migrations, ownership, sessions, backups, job recovery, stream cursors, file cleanup.
- **Protocol fixtures:** realistic model streaming/errors, MCP authentication/tool messages, and search/extraction responses. Verify external signatures against authoritative documentation.
- **End-to-end:** account setup/login, provider setup, send/stop/edit/retry, drafts, projects, attachments/citations, tools/approvals, exports, and remote-server connection.
- **Security:** unauthorized IDs across every resource type, cross-origin/session handling, hostile URLs/redirects, malformed uploads, untrusted rendered content, secret leaks.
- **Performance:** measure startup, chat switching, long transcripts, history search, simultaneous streams, and document processing on a documented reference environment. Set concrete budgets during the early vertical slice and retain regression fixtures.
- **Recovery:** disconnect during streaming, refresh during upload, restart during processing/tool execution, stale edits from two clients, and backup restore onto a clean instance.
- Run the project check script and full test suite for each completed stage, applicable benchmarks for performance changes, and a substantive code review before declaring the stage complete.

## 9. Explicitly outside this release

- Conversation branching, alternate-response navigation, standalone regeneration, and editing older user messages.
- Multi-model side-by-side chat.
- Artifacts/canvas editing, code execution, computer-use tools, and arbitrary executable plugins.
- Voice, generated images, and audio/video understanding.
- Persistent personal memory and custom-assistant marketplaces.
- Scheduled tasks and unattended automation beyond current chat/document jobs.
- Team workspaces, shared conversations, public links, enterprise identity, and email-based account flows.
- Offline-first editing, distributed sync, multiple backend replicas, and external database/queue requirements.
- Tauri packaging, native mobile implementation, and a bundled desktop backend.
- A bridge into local models on a remote user's machine.

## 10. Definition of done

A user can start one container, create an account, connect a model, and immediately enjoy a fast, clear chat experience. They can organize work into projects, use documents and the web with inspectable citations, and connect remote MCP capabilities without losing control over actions or data.

The same frontend can connect to a separately hosted backend by entering its URL and authenticating, with no rebuild. API contracts and server-owned execution make future clients possible without duplicating the application engine.

The result feels lightweight because its interface and defaults are focused—not because reliability, privacy, accessibility, or recovery were left out.
