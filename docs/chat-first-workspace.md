# Chat-first workspace

## UX decision

The workspace supports three primary tasks: write a message, read its answer,
and find another chat. Configuration is available without occupying the normal
conversation. This is an information-architecture change, not another icon or
spacing pass.

- **Settings** contains preferences, AI providers, server connection, projects,
  backups, account/security and sign out.
- **Chat options** contains this chat's details, instructions/context, sources,
  tools, response details and draft actions.
- The main header contains model selection and Chat options; mobile adds the
  navigation toggle. Idle status, recovery actions, tool configuration and draft
  explanations do not occupy permanent toolbar rows.
- The sidebar prioritizes New chat, Search chats and history. Project/archive
  filters and history refresh belong in History options. Active filters stay
  explicit, including the destination of a project-scoped New chat. History loads
  older summaries automatically as the sidebar approaches the bottom; there are
  no Previous/Next controls. Requests remain paged, deduplicated, abortable and
  independent of transcript loading. A failed next page retains the loaded list
  and offers an explicit retry.
- Required approvals, uncertain submissions and actual failures remain visible.
  Progressive disclosure must never conceal a safety decision.

The UX specialist's recommendation was based on the rendered desktop screenshot
and the source, not a usability study. Existing feature dialogs should be reused;
launchers must not duplicate their state or execute hidden buttons.

## Automatic view retention

Users manage conversations, not mounted React sessions. There is no Open chats
screen, session counter or manual close-session workflow.

The workspace retains at most 20 mounted conversation views internally. After a
requested conversation has loaded successfully, admission may retire the least
recently used eligible inactive view. It never retires the current view, a running
response, approval wait, busy operation, uncertain submission, disconnected view,
failed draft save, unresolved tool state, or an unregistered/unknown view.

Safety is read synchronously at admission and rechecked after navigation I/O.
A preflight capacity check is not permission to discard work that subsequently
became protected. Failed or superseded navigation must leave the current chat
usable. Retirement only releases the view; it never deletes history, retries a
command, approves a tool or stops a server run.

Persisted composer and edit drafts are restored by the existing draft store.
Lightweight in-memory model/provider choices and scroll position are retained
separately from the mounted view. Search-result navigation deliberately overrides
ordinary scroll restoration. These choices are scoped to this account workspace;
no server transcript or provider credential is placed in the view cache.

If all available views need attention, opening another chat is declined safely.
The exceptional notice offers review of the actual work needing attention, not
session counts or instructions to free slots. Nothing is automatically cancelled,
resent or reopened later.

## Acceptance

Final verification:

- `pnpm check`: formatting, lint, all TypeScript projects and **714 tests across
  72 files passed**, with one existing skipped test.
- Production build passed; Vite retains its large-chunk advisory.
- Chromium, Firefox and WebKit: **46 cases per engine, 138 total passed**.
- History and compact-backup benchmarks passed.
- Initial review and focused lifecycle/history follow-up completed; no blocking
  findings remain.

Verification must cover ordinary desktop/mobile button counts, keyboard access
and focus return, more than 20 visited conversations, exact draft/model/scroll
restoration after retirement, protected work, and approval/Stop visibility.
The browser regression imports 55 chats, checks automatic append and failed-page
retry without transcript fetches, visits more than 20 chats, and verifies exact
composer/edit draft, model and scroll restoration. It checks both still-mounted
and retired/remounted reading positions.

Manual Chrome at 375px loaded 50 then 74 history summaries by scrolling, with one
mounted chat, no pagination buttons and no horizontal overflow. Desktop and mobile
screenshots are saved locally as `.playwright-mcp/chat-first-desktop.png` and
`.playwright-mcp/chat-first-mobile.png`.

Review fixes prevent resize-driven scrolling from overriding a restored reading
position, stop transient read-only tool errors from pinning views, and disable
invisible message-action hit targets. The follow-up fixes clear stale capacity
retry/search-focus state after deletion and update a stale deletion assertion.
Firefox caught delayed dialog focus restoration overriding a search target; the
command palette now owns its focus-return timing rather than restoring twice.

Speculative hardening for an already-diverged view cache and additional end-to-end
capacity-exhaustion UI coverage were declined as nonblocking follow-up work. The
cache's protected-capacity and synchronous safety-recheck cases have unit coverage;
ordinary retirement and draft recovery are exercised in real browsers.
