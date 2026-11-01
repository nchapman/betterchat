# History, search, and conversation exports

The sidebar has separate active/archived lists and keeps pinned chats first. Select a conversation and open **Chat details** to rename, pin/unpin, archive/restore, or download Markdown/JSON/PDF. Archiving is reversible and does not delete messages. Unnamed conversations use a bounded title derived from the first user message. Changes require the current conversation revision; stale clients receive a conflict and must deliberately retry after refreshing. Metadata changes wait until generation has stopped. Applying updated snapshots does not remount the composer or discard an unsent draft.

**Search chats** queries an account-scoped SQLite FTS5 index across custom titles and messages, including archived conversations. Terms are quoted literal tokens joined with AND, not executable FTS operators. Queries accept 1–200 characters, use at most 10 terms, and return at most 50 matching title/message entries. Selecting a message result opens its chat and focuses the matching message. Search uses Unicode tokenization; it is not substring, semantic, or fuzzy search. Results are refreshed by submitting the search again.

The migration backfills existing transcripts. SQLite triggers transactionally update/remove index entries with saved snapshots and deletions. Automatic titles are not separately indexed because their source message is already indexed. Conversation IDs have an FTS index used for targeted index cleanup; user searches are restricted to title/body columns. Index data belongs in the same instance backup as the database. Application-level deletion removes searchable entries; it is not a forensic secure-erasure guarantee for SQLite/WAL or existing backups.

Exports use authenticated GET requests, safe generated filenames, and attachment responses. JSON is versioned as `betterchat.conversation` v1 and contains the app-owned conversation snapshot. It contains provider/model IDs but no connection credentials. Markdown preserves message text and explicitly labels outdated answers; active markup is escaped. These downloads are not a complete user backup or import format. [Versioned text backup/import](backups.md) is now available separately. [Bounded plain-text PDF export](pdf-export.md) and supported-original-inclusive backups are implemented; larger/streamed archives remain outstanding. [Projects](projects.md) now organize chats and provide instruction/model defaults.

## API

Under `/api/v1/chat`:

- `GET /search?q=…` returns conversation/message IDs, display titles, plain-text excerpts, and archive state.
- `POST /conversations/:id/history` accepts `{revision, title?, pinned?, archived?}` with cookie CSRF or bearer authorization.
- `GET /conversations/:id/export?format=json|markdown|pdf` downloads the caller's conversation.
- `GET /history?archived=false&projectId=…&cursor=…` returns an owner-scoped summary page; see [pagination semantics](large-history.md).

All reads, mutations, and exports enforce account ownership. [Paginated history](large-history.md) now supports 1,000 stored conversations per account, 50 summary rows per page and 20 explicitly managed open views. The 40-visible-message per-chat limit remains; long-transcript paging and streaming deltas are still outstanding.

## Verification

- `pnpm check`: 106 tests in 16 files passed.
- `pnpm test:e2e`: 19 Chromium tests passed. The new browser flow covers rename, pin ordering, archive/restore, archived-message search/focus, JSON download contents, and preservation of a draft throughout metadata changes.
- Integration tests cover ownership, stale revisions, SQLite reopen, Unicode search, edit/replacement indexing, deletion cleanup, CSRF, safe exports, and migration backfill.
- Review fixes include unique per-attempt browser-test titles, removal of redundant automatic-title hits, and indexed conversation cleanup. Unrelated client error-format polish and the documented provider-request-size cap were deferred.
- Local in-memory SQLite index-cost check: 1,000 conversations / 40,000 message rows, 100 checkpoint updates averaged **0.309 ms** per update. `EXPLAIN QUERY PLAN` reported FTS virtual index `M1` for conversation-ID lookup. This measures index maintenance only, not production disk latency or a release performance budget.
- Manual Chrome exercise searched `saved provider` in the persistent local-model transcript at a 375px viewport. It returned two matching messages (the user prompt and successful assistant response); document width remained 375px. Existing live-model generation and models.dev evidence is retained in [provider connections](provider-connections.md).
