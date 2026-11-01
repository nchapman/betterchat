# Command palette and browser matrix

Open **Command palette** (the compact `⌘K` header button), or press **Ctrl+K** /
**Cmd+K** while signed in. The shortcut does not interfere with another open
application dialog, composition, or key-repeat events.

- Type to filter up to 20 recent local chat titles, including archived chats.
- Choose **New chat** to create a chat in the current project view.
- Submit **Search all messages** to use the existing authenticated FTS history
  API, returning up to 50 title/message matches including archived chats.
- Open a result to navigate to its conversation and focus the matched message.
- **ArrowDown** moves from the query to the first action. Within the action list,
  **ArrowUp/Down**, **Home**, and **End** navigate enabled buttons. Tab and Enter
  retain native behavior. Escape closes and restores the invoking focus.

Local matches and server-search results are separately labeled. Queries are not
sent automatically or to a model. Closing, changing query, or unmounting aborts
outstanding search requests. Responses to aborted searches cannot replace the
current results. Text is rendered as text, not HTML or executable commands.
Navigation reuses the existing sessions, preserving drafts and running responses.

This palette currently exposes chat creation/navigation/search, not every advanced
settings action. It does not replace the existing history sidebar or source
inspection controls.

## Automated verification

`pnpm check` passes **188 unit/integration tests across 29 files**, lint, formatting,
and all three TypeScript projects. The palette's behavior is exercised against the
real application API/SQLite and deterministic HTTP model fixture in Playwright.
The regression-first palette case failed because the dialog was absent before
wiring; it now verifies keyboard activation/focus, Escape restoration, new-chat
activation by ArrowDown/Enter, message search/navigation, draft preservation,
respect for another modal, and 375px geometry.

Install all engines and run the shared fixture suite **sequentially**:

```sh
mise exec -- pnpm exec playwright install chromium firefox webkit
mise exec -- pnpm check
mise exec -- pnpm test:e2e:all
```

Latest local result on macOS arm64: **30 passed in Chromium, 30 passed in Firefox,
30 passed in WebKit**. Coverage includes remote-origin bearer login, durable chat,
streaming/Stop/edit/retry/reconnect, profiles/members, provider configuration,
projects/history/exports, backups, context, UTF-8 uploads/downloads, search,
approved MCP, drafts, and the command palette. This is not a real iOS keyboard or
full assistive-technology certification. Linux CI is configured for all engines;
the local run does not claim the remote CI job has already executed.

Single-engine runs are available without changing configuration:

```sh
E2E_BROWSER=firefox mise exec -- pnpm test:e2e
E2E_BROWSER=webkit mise exec -- pnpm test:e2e
```

Only `chromium`, `firefox`, and `webkit` are accepted. An invalid inherited key
(`E2E_BROWSER=constructor`) was reproduced passing validation, then fixed using
own-property validation. Default `pnpm test:e2e` remains Chromium.

The first Firefox run exposed a Chromium-only clipboard permission setup in the
test. Firefox/WebKit now use real user-gesture copy followed by normal paste into
the composer to assert exact copied bytes; Chromium also reads the clipboard
with its supported permissions. All engines inspect actual downloaded code bytes
and verify the clipboard-denied fallback. No engine skips the rich-text case.

Shared-fixture tests now wait for acknowledged retry completion before reloading;
a temporarily hidden retry button during a request is not proof of acknowledgement.
The palette test also removes its newly created empty chat so later cases do not
inherit an ambiguous untitled-history selector.

## Manual live verification

At **375px in Chrome**, Ctrl/Cmd+K opened the palette from an unsent draft. Using
ArrowDown/Enter created a chat, the saved local provider was selected, and the
model returned exactly **`PALETTE_OK`**. The endpoint was
`http://127.0.0.1:11313/v1`; the selected model was
`unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL`.

Searching all messages for `fixture_sum` found two previous model responses even
though no title matched. Selecting a result returned to that conversation with
`Manual palette private draft` intact. Escape restored composer focus. Document
and viewport widths both measured **375px**.

A fresh direct discovery check found **5 local model IDs**, including the exact
selected GGUF ID, and **235 models.dev providers**. That exact GGUF ID was absent
from models.dev: the UI correctly keeps its capabilities/context unknown rather
than guessing a similar model. Previous provider integration evidence remains in
`provider-connections.md`.

## Review triage

The new engine-validation finding was fixed and rechecked. The carried-over
missing-user edit crash/typecheck claim remains invalid: a validated string ID
compared with `lastUser?.id` short-circuits when the user message is absent;
TypeScript checks pass, and the direct missing-user runtime check returns stale
without throwing. The durable-receipt/storage-failure tradeoff is unchanged and
explicitly documented in `drafts.md`. No substantive palette blocker was found.
