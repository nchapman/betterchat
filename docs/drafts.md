# Durable local drafts

Signed-in chats retain the unsent composer, in-progress latest-message edit, and
uncertain submission receipts across navigation, reload, and reauthentication.
The development-only spike remains memory-only. This implements the text-draft
slice, not attachment recovery or the complete core-chat roadmap.

## Storage and privacy

Browser-specific storage is isolated behind `src/client/platform/drafts.ts`.
Each versioned key includes the normalized backend URL (including deployment
prefix), server identity, account ID, and conversation ID. Replacing a server at
the same URL or signing in as another account does not restore another scope's
work. No password, session token, or provider credential is stored.

**Draft text is plaintext browser storage, not encrypted or synchronized to the
server.** Signing out hides it from the application's account UI but deliberately
does not erase it: signing back in restores the draft. Anyone controlling the
browser profile, devtools, or same-origin JavaScript can read it. Use separate
private browser profiles on shared devices. The composer discloses this boundary.

Clear the composer with **Clear draft**, cancel an edit with **Cancel edit**, or
delete its chat to remove that chat's local data. Deletion errors explicitly warn
when browser cleanup fails. Clearing browser site data removes all local drafts,
including drafts for remotely deleted chats. Deleting from another device does
not remotely erase this browser's stored drafts. Drafts are not in server backups.

This is not a multi-tab/offline merge protocol: simultaneous edits to the same
browser key are last-write-wins. Different chats/accounts/servers use distinct
keys. There is no silent age/size eviction of other drafts. Each text field is
bounded to 8,000 characters and serialized records to 128 Ki characters. Corrupt,
unsupported-version, oversized, blocked, or quota-failed storage reports an error
rather than crashing the workspace. Invalid draft envelopes currently share the
general save-failure guidance; imported over-limit edits must be copied/shortened.

## Sending and uncertain results

Composer changes persist synchronously, including programmatic restoration after
confirmed rejection. The assistant-ui composer is hydrated before subscribing, so
its empty initial state cannot erase saved text. Edits preserve the original
message ID/text; if that message changed, the draft remains available to copy or
cancel, but saving is disabled until a new edit is started.

Before any new command leaves the browser, its exact request ID, revision,
model/provider selection, and payload are stored. Failure to store the receipt
blocks dispatch and retains the text. A reload restores an uncertain receipt,
refreshes the server snapshot, and **never automatically re-executes it**. Use
**Retry submission** to send the original idempotency key and payload.

A successful acknowledgement removes the receipt, without overwriting a newer
composer draft. If durable cleanup fails, the receipt remains safely retryable
and a storage warning is shown; resolve browser storage before proceeding. This
is a deliberate fail-closed tradeoff, not an assertion that the server failed.

A rejected retry does not prove the original attempt failed. The retained panel
allows copying the payload and **Dismiss retained submission**, with explicit
confirmation that the original may already have completed. Dismissal clears the
local receipt without sending another command, changing the server transcript,
or deleting a newer draft. Inspect the transcript before submitting again.

## Verification

- `pnpm check`: **188 tests across 29 files**, formatting/lint, and all three
  TypeScript projects. `pnpm test:e2e`: **29 Chromium tests**.
- Regression-first browser test failed with an empty composer after reload before
  wiring persistence. Final browser tests cover separate chat drafts, exact
  whitespace/Unicode recovery, edits through reload, cancellation preserving the
  composer, explicit clearing, and local cleanup after chat deletion.
- A real HTTP fixture accepts a command whose response is deliberately lost.
  Reload/re-login restores its retry panel; retry uses the original request ID.
  The fixture records exactly **one** model request. Subsequent reload has neither
  the sent draft nor an uncertain receipt.
- Regression-first service test covers an indefinitely rejected retry; explicit
  dismissal preserves a newer draft and dispatches no additional command. The
  browser exercises the confirmation and restores Send availability.
- Boundary tests cover all namespace components, corruption/version/bounds,
  whitespace, storage denial/quota failure before dispatch, concurrent newer
  composer text, acknowledgement cleanup failure, and late disposal notifications.
- Manual **375px Chrome**, same-origin authenticated app: saved a leading/trailing
  whitespace and multiline Unicode draft, reloaded and compared exact input;
  saved an edit and reloaded, cancelled it without losing the composer, then sent
  the recovered draft to `http://127.0.0.1:11313/v1` using
  `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL`. The model returned sum **42** from the
  existing explicitly selected MCP evidence. Reload retained the answer and an
  empty composer. Document and viewport width both measured **375px**.

Review addressed the durable rejected-retry dead end with explicit dismissal.
Follow-up's asserted missing-message crash/typecheck failure was not reproducible:
`pnpm typecheck` passes; when `lastUser` is absent, the validated string message ID
comparison is true and short-circuits before accessing `.text`. A direct runtime
check prints `missingUserStaleEdit: true`. The remaining suggestions are the
explicit storage/privacy/diagnostic tradeoffs above; unrelated MCP diagnostic
suggestions remain documented in `mcp.md`.
