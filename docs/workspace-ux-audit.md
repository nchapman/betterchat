# Workspace UX audit

## Scope and evidence

This pass inventories the single-page application's user-facing destinations and
reviews rendered Playwright screenshots, rather than relying on source inspection
alone. Local artifacts are in `.playwright-mcp/ux-audit/before/` and
`.playwright-mcp/ux-audit/after/` (ignored, not committed).

Primary captures use 1440 × 1000 desktop and 375 × 812 mobile viewports. Long
panels have top and bottom captures. The existing narrow-screen regression also
uses 375 × 540. Screenshots were assessed directly and in two independent UX
reviews covering settings/account screens and chat/source/tool screens.

| Area                         | Screens and states reviewed                                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Entry and authentication     | Sign-in, expanded server connection, invalid URL, unavailable server, owner setup, account error, required password change, developer-access entry, invalid MCP OAuth callback |
| Workspace                    | Empty and populated chat, desktop sidebar, mobile layout, history options and deletion confirmation, edit-message composer, response details and draft explanation             |
| Preferences                  | Appearance, light/dark samples, account-wide instructions and model/generation settings                                                                                        |
| Connections and organization | Provider list, new/edit provider, advanced headers and model metadata; project list and editor; server settings                                                                |
| Account                      | Profile/password/sessions, member list, create-member form and password-reset form                                                                                             |
| Backup                       | Download and additive import tasks, adjacent privacy and consequence notices                                                                                                   |
| Conversation settings        | Chat details, instructions, active context preview, compaction                                                                                                                 |
| Models and search            | Model/connection selector, model browser, recent-chat search and all-message results                                                                                           |
| Documents and images         | Document selection, local excerpt preview and separate sharing approval, image consent, upload and library management                                                          |
| Web                          | Search, URL reading and sources; unavailable-service notices                                                                                                                   |
| MCP and model tools          | Connection configuration, explicit operation task, execution history, model-tool selection and completed tool activity                                                         |

Authentication setup/password-change/error captures named `*-fixture-*` use
read-only browser response fixtures. The invalid OAuth callback is a real invalid
callback state. Paid search credentials were unavailable; rendered unavailable
states and fixture-backed browser flows are not evidence of a live paid-provider
integration. This inventory covers primary screens and representative states,
not every possible server error, approval permutation or data volume.

## Organization changes

- Independent tasks use accessible tabs: account/member administration,
  instructions/context preview/compaction, documents/images/upload,
  web search/URL reading/sources, MCP connections/operation/history, and backup
  download/import. Hidden panels stay mounted so navigation preserves drafts.
- Providers and projects start with their entity lists. New/Edit opens a focused
  form; Save/Back/Cancel returns to the list. Dismissing a project dialog retains
  its unfinished editor. Provider dismissal still discards credential edits.
- Connected account-capable servers present sign-in before optional connection
  and developer details. Non-authentication spike servers retain their open
  developer entry. Changing servers remains an explicit action.
- Dialogs share readable headings, reachable Close controls, task navigation,
  restrained secondary actions and consistent mobile widths. Destructive actions
  use a contrasting outlined treatment.
- Advanced model settings and technical explanations use disclosures. Privacy,
  sharing, persistence and action-consequence warnings remain beside the relevant
  controls. Active attachments and MCP execution/cancellation remain visible
  outside their task panels.
- Model names are not repeated when identical to IDs. Empty favorites/recent
  sections disappear. Search presents eight recent loaded chats or up to twenty
  title matches, and gives explicit all-message results their own visible area.

At 375 px, the measured primary-dialog client/scroll widths match (357 px); none
of the captured task panels requires horizontal scrolling. Default settings fit
in 752 px of content height, backup download/import in 603/782 px, and an MCP
operation without a chosen connection in 592 px. Long libraries and histories
remain vertically scrollable rather than being truncated.

## Interaction and safety regressions

Screenshot review identified the document action preceding the selections it
requires. A Playwright assertion reproduced the reversed order before the fix.
Preview now follows file selection, receives focus when requested, and still
requires separate approval before excerpts become chat context.

Browser testing and code review also prompted deterministic regressions for:

- preserving a control's focus when a delayed native dialog-close event arrives;
- preserving project-editor fields across Escape and Close;
- focusing the revealed member form, returning focus on Cancel, and clearing
  cancelled temporary credentials without losing drafts on ordinary tab changes;
- leaving modified browser/OS navigation keys alone;
- pruning a deleted image from an unsaved selection, retaining other selected
  images and requiring renewed consent before saving.

The image regression cleans up its chat and documents because the account E2E
flows share a fixture database. Navigation tests assert that changing sections
alone does not discover, execute, retrieve, upload, approve, attach or submit
anything. Existing approval, denial, cancellation, uncertain-outcome, explicit
sharing, and source-persistence assertions remain in place.

## Review and verification

The initial multi-lens review inspected all changed files but its final
verification stage stalled. Its one important finding and seven suggestions were
triaged and addressed. A separate focused code-reviewer independently checked
those fixes and the regression tests and found no remaining correctness or
security blockers in that scope.

Final verification passed:

- `pnpm check`: formatting, lint, all three TypeScript projects, and 714 tests
  across 72 files (one skipped).
- `pnpm build`: production client and server builds. The existing large-chunk
  warning remains.
- Full Playwright suites: 54 passed in Chromium, 54 in Firefox, and 54 in WebKit.

Screenshots alone do not establish functional, keyboard or screen-reader
correctness; the browser regressions supplement the visual review.
