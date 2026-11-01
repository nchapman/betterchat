# Document-inclusive JSON backups and additive restore

Open **Backup / restore** in the history sidebar. **Download JSON backup** downloads a private, versioned JSON file containing your projects, conversations (including archived chats), original supported text/PDF/DOCX/XLSX documents, model/provider references, and the latest recorded run instructions/evidence. Finish every response and document job first; retry or delete unsuccessful documents before exporting. Store the file securely: it contains conversation text and instructions, even though it excludes account credentials.

Select the file under **Import as new copies**, review the counts, and confirm. Import never overwrites existing records. Project, document, conversation, message, and run IDs are regenerated; project membership and references to included originals are remapped. Titles, pin/archive state, message text, outdated-answer markers, project settings, and run metadata are retained. Unfinished imported runs become failed and are never executed automatically. Imported content is indexed for account-private history search.

Provider IDs are references, not exported connections. Import does not grant access to another account's provider or transfer API keys. A matching authorized connection on the same instance remains usable; otherwise the chat shows an unavailable saved connection and requires choosing another. A source chat that used the environment provider still has no saved connection reference: configure/select a provider before sending on a new instance.

## Scope and limits

- Format: `betterchat.backup`, version `1`. This is distinct from the single-conversation JSON export format.
- Document-inclusive JSON archive, **8,000,000 bytes maximum**, including base64 expansion of binary originals. The import HTTP body allows another 1,000 bytes for its request envelope. Other chat endpoints retain their existing body limits.
- No accounts, sessions, password hashes, account-global preferences, provider configuration/credentials, encryption keys, command-replay history, unsupported binary files, or instance configuration are exported. Project/conversation parameters and context-compaction metadata are included; summary boundaries and recorded context references are remapped on import. See [context controls](context.md). Unknown fields and versions are rejected, not silently discarded.
- Current account limits remain 20 documents / 20 projects / 20 chats, with up to 41 stored messages per chat (new sends stop at 40, but a final answer can create the 41st after an earlier empty response). Imported text has a 32,000-character per-message limit. Imports cannot exceed destination capacity and never remove existing data to make room.
- A valid account can exceed the 8 MB backup cap. Full-account export then fails explicitly rather than producing a partial backup. Use individual **Chat details** exports to retain transcripts, or an operator-managed volume copy. Single-chat exports are not directly accepted by this importer. Larger/streamed archives remain release work. See the verified stopped-instance restore workflow in [operations](operations.md).
- A damaged record or invalid project reference blocks whole-account export rather than silently omitting data. Repair/restore is required. The exporter does not identify individual damaged record IDs yet.
- This is not a disaster-recovery backup. Operator backups must include the database/WAL consistently, the encryption key, and file directories; stop the instance for a consistent full-volume copy. The separate [operator tool](operations.md) implements stopped-instance backup/restore; supported text/PDF/DOCX/XLSX originals now round-trip in this user archive. Image and other unsupported binary portability remain pending.

Binary originals are checksum/signature/size validated on import. Their saved derived text is discarded, and fresh extraction is queued locally after the atomic import. View progress in **Documents and knowledge**; imported originals can be downloaded before processing completes. Historical conversation excerpts remain imported data, not a fresh verification of their attribution. Old version-1 backups without these optional binary fields still import.

## Retry safety and atomicity

An import submits a fresh `requestId` for the selected file. The database commits all records, FTS updates, and the import receipt in one transaction. If the response is lost, retry **without selecting the file again**: the same request ID and validated payload return the original receipt, even after a server restart. A changed payload with the same ID returns 409. Receipts are private to the importing account and do not recreate records deleted after the first import.

Selecting the file again starts a deliberately new import and creates another set of copies. Reloading the browser loses its in-memory request ID; do not blindly repeat an ambiguous import after reload—inspect the history first. API clients should persist the request ID until they receive the receipt. There is a 100-import receipt limit per account; automatic receipt pruning is not implemented.

Transfers have a five-minute client timeout rather than the ordinary ten-second JSON timeout, and still honor caller cancellation. The UI currently offers the same-selection retry guidance on deterministic rejections too; resolve a reported capacity/validation error before retrying. An import-success/history-refresh failure explicitly tells the user not to import again. Successful refresh also clears a prior history-load failure without discarding mounted composer drafts.

## API

Both endpoints require the existing authenticated account session, including cookie CSRF on imports or bearer authorization. Temporary-password sessions remain blocked.

- `GET /api/v1/chat/backup`: attachment response `betterchat-backup-v1.json`, with `Cache-Control: no-store`.
- `POST /api/v1/chat/backup/import`: `{requestId, backup}`. Response: `{projectIds, conversationIds, documentIds?}` for the new records. The same receipt is returned on an identical replay.

Invalid formats/versions/references return 400, account/capacity/replay conflicts return 409, and oversized request bodies return 413. A storage failure rolls back all imported records and the receipt; no partial import is accepted.

## Verification

The current rich-document flow passes in Chromium, Firefox, and WebKit (31 total suite cases per engine). It compares downloaded PDF/DOCX/XLSX bytes before and after import and checks that forged derived text is re-extracted rather than trusted. Manual mobile Chrome exported the identical originals and a persisted live-model answer totaling 288. Full current verification is recorded in [documents](documents.md). Earlier text-document coverage: **155 unit/integration and 26 Chromium tests** passed. Original UTF-8 bytes/checksums, document/project ID remapping, active/latest-run evidence, atomic invalid-file rejection, and import replay are covered. A manual mobile browser export preserved the original uploaded text and the live local-model response; see [documents](documents.md). Earlier text-only slice evidence follows.

- `pnpm check`: **123 tests passed across 19 files**. Coverage includes owner isolation, credential exclusion using seeded private provider data, round-trip content/membership/ID remapping, SQLite reopen, FTS indexing, persisted receipt replay, changed-payload rejection, rollback on injected storage failure, capacity, malformed data, cookie CSRF, and unfinished-run normalization.
- API tests accept a valid import above the ordinary 40 KB limit while still rejecting oversized requests to other chat endpoints.
- Slow-transfer regression tests first reproduced the ten-second timeout, then passed with the dedicated backup budget. Explicit cancellation and ordinary request deadlines remain tested.
- `pnpm test:e2e`: **21 Chromium tests passed**. The backup flow downloads and checks the format, rejects malformed JSON, imports with confirmation, deliberately loses the first committed response, retries without duplicates, preserves a draft, opens the imported project/transcript/instructions, survives remote re-login, and recovers a failed initial history load after import. The history-failure regression was observed failing before its fix.
- Manual mobile Chrome downloaded and re-imported the persistent local-model workspace: **3 original chats + 3 new copies = 6 chats**, and **1 original + 1 new project = 2 projects**. An assertion script compared both downloaded artifacts and verified unchanged originals, new message/run IDs, remapped membership, model IDs, and instruction snapshots. The imported project conversation displayed the saved local-model answer `project instructions validation passed` and its original instructions. At a 375px viewport the document remained 375px wide and the dialog was 337px wide. Screenshot: `.playwright-mcp/backup-import-mobile.png`.
- Review fixes cover transfer timeouts, history-failure recovery, meaningful artifact-shape assertions, and body-limit boundary tests. The bounded archive scope is explicit above. Existing unrelated project error-format/normalization suggestions and provider aggregate-size policy were not expanded in this slice.

Live local-model and models.dev validation remains documented in [provider connections](provider-connections.md) and [projects](projects.md). This backup slice round-tripped those stored results; it did not perform a new model generation.
