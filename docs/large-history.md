# Scrollable history and bounded open views

Accounts can store **1,000 conversations**. Startup and the sidebar use a
50-item summary page, not an array of full transcripts. Scrolling near the bottom
of the sidebar automatically appends the next page, without pagination controls.
The list deduplicates summaries and stops when the cursor is exhausted. A failed
subsequent request preserves loaded rows and offers Retry loading chats; it does
not retry automatically. Hidden mobile drawers do not load more pages.

Opening a chat fetches its snapshot on demand. Scrolling, Refresh history, archive
view and project filters do not change an already-active chat or its draft. If no
view is open, initial history loading automatically opens its most-recent/first
chat. Metadata changes and filter/refresh actions restart loading to reflect
changed pin/archive/project ordering; obsolete page requests are aborted.
Search remains account-scoped across the entire stored history; command-palette
local matches are explicitly labeled **Loaded chats**.

## API and storage

`GET /api/v1/chat/history` accepts `archived=true|false` (default false), optional
`projectId=<uuid>|unassigned`, and an opaque `cursor`. It returns
`{items, nextCursor, latestId?}` with at most 50 summaries. First pages include the
most-recent ID independently of pin ordering so reload still resumes the latest
chat rather than an older pinned one. Ordering is pinned first, then
last update and ID descending. Cursors validate filter scope and break timestamp
ties by ID. A concurrently edited chat can move between pages; Refresh history
restarts browsing. This is not a frozen snapshot of the account.

Summaries contain title, revision, project, pin/archive state, run status and update
time, never messages or copied evidence. The `conversation_summaries` table is
backfilled during migration and maintained by transactional SQLite triggers on
insert/update and cascading deletion. Both ordinary and project-filtered ordering
have indexes. FTS results join summaries instead of parsing whole transcripts.

The legacy full-snapshot `GET /conversations` remains compatible for accounts with
up to 50 chats; larger accounts receive an explicit error directing them to paged
history, not a silently truncated result. Interrupted-run recovery selects candidate
IDs, then reads only running or unprojected rows, one at a time. Invalid rows retain
the quarantine warning. The durable service evicts idle cached records beyond 32,
protecting running/subscribed/current records; snapshots and commands remain durable.

## Views are an internal cache, not a user task

At most **20 conversation views** remain mounted in one workspace. When another
chat is opened successfully, the least recently used safe inactive view is retired
automatically. No Open chats screen or manual session closure is required. History
and browser-saved composer/edit drafts are not deleted. Lightweight model/provider
choices and scroll position are retained separately for ordinary navigation;
search results intentionally navigate to the requested message.

Current, busy, running, unresolved-command, disconnected, storage-error and
unresolved-tool views are protected. Admission reads current safety after loading
the requested chat, rather than relying on an earlier capacity check. If every
available view needs attention, the requested navigation is declined without
interrupting anything; the user can review the work needing attention and retry.
See [Chat-first workspace](chat-first-workspace.md) for the interaction contract.

## Backups and remaining limits

Both backup versions and import receipts accept 1,000 chats; projects/documents
remain limited to 20 each. Additive imports enforce destination capacity and retain
idempotent retries. Export checks stored snapshot byte lengths before materializing
an account, failing early above 64 MB. Wire backups remain limited to 8 MB and
expanded backups to 64 MB; raising the chat count is **not** streamed-archive support.

The existing 40-visible-message and 100-command per-chat limits remain. Long
transcript paging, streaming deltas instead of whole-snapshot SSE, larger/streamed
archives, and broader attachment/tool accounting are still roadmap work.

## Original history implementation verification

The results below record the original paginated-history implementation. Its
explicit session-management interface has since been superseded by the automatic
view cache described above; current UI acceptance belongs in
[Chat-first workspace](chat-first-workspace.md).

### Verified results

- Full `pnpm check`: **370 tests across 47 files**, formatting, lint and all three
  TypeScript projects passed; production build passed.
- Sequential Chromium/Firefox/WebKit matrix: **41 cases per engine, 123 total**.
- Both history and compact-backup benchmarks passed after the changes.

## Verification commands

```sh
mise exec -- pnpm check
mise exec -- pnpm build
for browser in chromium firefox webkit; do
  E2E_BROWSER=$browser mise exec -- pnpm exec playwright test
done
mise exec -- pnpm exec tsx scripts/benchmark-history.ts
mise exec -- pnpm exec tsx scripts/benchmark-backup.ts
```

The history benchmark uses 1,000 persisted chats (23,237,890 transcript bytes),
walks all 20 pages ten times, validates uniqueness and schema, and bounds page
count and response bytes. The measured run on Node 24.21.0/macOS arm64 had 0.195 ms
mean, 0.237 ms p95, 1.541 ms maximum, and 8,372-byte maximum page response. A separate
EXPLAIN diagnostic found `summaries_owner_history_idx` without a temporary sort.
The timing exercises the implementation; the hand-written EXPLAIN is a diagnostic,
not a regression assertion on every generated query or a production latency SLO.

The new browser flow covers 55 stored chats, two pages, on-demand fetches,
paging without transcript fetches or draft loss, explicit close/reopen draft
restoration, and rejection at the 20-open-view bound. It also injects a failed first
transcript request: the summary list must remain usable rather than trapping the
account in a history-load error. That regression failed before the fix.

Manual Chrome at 375px browsed 69 active chats in 50/19 pages: the first response
was 10,835 bytes with no transcripts, the existing live-chat draft survived paging,
and document width stayed 375px. The local
`unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL` then replied **HISTORY_OK** and returned to
Ready. Explicit closure reduced mounted sessions to zero; reopening restored the
saved draft and live response. The Open chats dialog measured 337px wide.

Full-browser regressions also caught pinned-first startup selecting the wrong
chat and search failing to restore archive filters; these were fixed rather than
changing draft/recovery expectations. Keyboard navigation now accounts for the
new Open chats toolbar focus stop.

Review identified that first-transcript failure and a recovery regression; the
existing corrupt-row recovery test also failed before its fix. Duplicate recovery
findings share that cause. Benchmark cleanup/loop bounds were tightened. The query
plan instrumentation suggestion is documented above rather than adding a production
query-builder API solely for the benchmark. Prior PDF fairness and corrupted-provider
suggestions retain their dispositions in `pdf-export.md` and `model-capabilities.md`.

Follow-up review found no blocking issues. The fixed 50-item page contract makes
20 pages the intentional benchmark assertion, not a generic page-size test.
Auto-opening when no view exists and restarting pagination after metadata changes
are retained and disclosed above. Showing summaries before the initial transcript
settles is deferred UI polish (the request is bounded and its failure is nonfatal).
The immediate network-counter assertion is supplementary, not conclusive timing
proof; the capacity test also verifies 20 mounted sessions and the explicit error.
Further instrumentation was declined as nonblocking test polish.
