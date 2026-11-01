# Projects and generation defaults

Projects are account-private, including for members. Open **Projects** in the history sidebar to create or edit a project, its instructions, and an optional default model ID. Use **Project view** to filter the sidebar; **New chat** creates a chat in the selected project (All projects / No project creates an unassigned chat). Filtering history does not change the currently open conversation: its own project is shown above the model picker. Search remains account-wide and resets the project filter when opening a result.

Use **Chat details → Chat project** to move a chat into a project or choose No project. Moving retains messages and unsent in-memory drafts and increments the conversation revision. Moving a running conversation is rejected; stop/wait first. Project deletion requires moving all chats out first, including archived chats, and never implicitly deletes transcripts.

## Defaults and instruction snapshots

- Project instructions become an AI SDK system message. They are not inserted into the visible user/assistant transcript.
- Instructions are resolved by the server at the start of each send/edit/retry and persisted on the run. An in-flight answer keeps its original instructions even if the project is edited. Replaying the same idempotent command does not start a new run or replace its instructions.
- An explicit model ID takes priority over the project's default model ID, followed by the selected connection's configured default. The picker remembers the last run's model; changing a project's default does not override an existing chat's explicit/remembered choice. An empty model field uses the project default, then the connection default.
- A project model ID is not a provider connection. Select a compatible Connection in the chat. Projects do not silently change endpoints or grant access to other accounts' connections.
- Expand the project heading to inspect its next-send instructions and **Instructions used for last response** to see the actual recorded system text. Project edits from another client require Reload projects to refresh the preview; the server remains authoritative at send time.
- Global/conversation overrides, generation parameters, accounting, and compaction are now available; see [context controls and precedence](context.md). The project heading displays project defaults, not necessarily effective instructions. Use **Context and instructions** for resolved settings. Only the current/latest run is retained; per-message historical run records remain incomplete.

## API and persistence

Authenticated routes under `/api/v1/chat`:

- `GET /projects`: list caller-owned projects.
- `POST /projects`: create `{name, instructions?, model?}`.
- `POST /projects/:id`: replace project settings with `{name, instructions?, model?, revision}`. A stale/missing revision returns 409.
- `DELETE /projects/:id`: delete an empty owned project; a nonempty project returns 409.
- `POST /conversations`: optional `{projectId}` creates a chat in an owned project.
- `POST /conversations/:id/history`: `{revision, projectId}` changes membership; `projectId: null` detaches.

The common cookie-CSRF / bearer-session checks apply, including forced-password-change restrictions. Foreign project IDs return 404. Limits: 20 projects per account, 80-character names, 8,000-character instructions, and 200-character model IDs. Blank model IDs are accepted; whitespace-only IDs are invalid. Migration `0005_projects.sql` adds account-owned project storage; membership stays in the durable conversation snapshot. Text exports include project IDs and the latest run's instructions, but are not complete project backups.

## Verification

- `pnpm check`: **111 tests in 17 files passed**, including project persistence/reopen, member privacy, foreign-ID rejection, cookie CSRF, bounded input/counts, stale project edits, archived membership, safe deletion, running-chat move rejection, frozen instructions, replay idempotency, and explicit-model precedence.
- The real AI SDK / HTTP-provider fixture verifies a leading `system` message and the project-default model ID, with no system message added to the visible transcript.
- `pnpm test:e2e`: **20 Chromium tests passed**. The project flow creates, filters, sends, checks the actual provider request, inspects instructions, edits settings, rejects nonempty deletion, moves out without losing a draft, deletes, and verifies the transcript after remote re-login/reload.
- Manual Chrome UI at 375px created **Local model project validation**, set instructions and model ID, created a project chat, selected the saved local provider, and sent `Please run the project check.` The system instruction—not the user prompt—requested `project instructions validation passed`; the local `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL` returned exactly that text. The recorded instructions were inspected and the project, provider/model selection, and response survived reload. Document width remained 375px. Screenshot: `.playwright-mcp/project-live-mobile.png`.
- Live models.dev/discovery evidence remains in [provider connections](provider-connections.md); exact GGUF metadata remains optional rather than guessed.
- Review's blocking browser reload issue was fixed and all checks rerun. Nonblocking polish was deferred: friendly schema-error formatting, whitespace-only model normalization, and detaching through a selector during project-list failure (Reload projects is available). Corrupt conversation JSON currently makes project deletion fail closed; repair/restore is required rather than guessing missing membership. The aggregate provider request-size cap remains intentional and documented. These are not claims of completed release hardening.

[Versioned text backups](backups.md) now include project settings and remap memberships on additive import. Project files/knowledge, larger/file-inclusive archives, and the remaining roadmap stages are still outstanding.
