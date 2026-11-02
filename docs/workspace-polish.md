# Chat workspace polish

This pass makes the conversation the primary interface rather than placing all
configuration above it. It does not change the server-owned chat model, approval
requirements, endpoint policy, or mounted-session/draft lifecycle.

## Reference and component choices

The layout is based on assistant-ui's own reference applications, checked against
the installed **`@assistant-ui/react` 0.15.32** source rather than assuming every
API in the current website exists in our pinned version:

- [Home demo thread](https://github.com/assistant-ui/assistant-ui/blob/main/apps/docs/components/pages/home/demo/thread.tsx)
- [Example thread](https://github.com/assistant-ui/assistant-ui/blob/main/examples/with-pi/components/assistant-ui/elements/thread.tsx)
- Installed `ThreadViewportFooter.tsx`, `ComposerCancel.ts`, `ActionBarRoot.tsx`
  and `ActionBarCopy.tsx` under `node_modules/@assistant-ui/react/src/primitives`.

The thread uses one scrollable `ThreadPrimitive.Viewport` and a sticky,
height-measured `ThreadPrimitive.ViewportFooter`. This lets assistant-ui account
for the composer when maintaining scroll position. `ComposerPrimitive.Input`
provides textarea sizing and keyboard submission; `Send` and `Cancel` use the
existing runtime callbacks. The floating `ScrollToBottom` remains inside its
viewport context and respects reduced motion.

Message actions use the action-bar primitive. Our explicit clipboard failure
feedback is retained rather than replacing it with a copy control that silently
loses that feedback. Latest-user-message editing remains server-owned, with stale
revision and draft checks. We intentionally do **not** add the reference app's
branch picker, regenerate action, or client-owned message mutation.

## Visual hierarchy

- Neutral light/dark surfaces, restrained borders and consistent icon controls.
- Compact sidebar navigation, readable history rows and quieter utility actions.
- A model-and-connection disclosure instead of an always-open configuration form.
- A centered new-chat welcome and a rounded, auto-sizing composer.
- A readable message column, distinct user messages and quiet per-message actions.
- Response details, model metadata and local-draft explanations remain inspectable
  without dominating the normal conversation.
- Tool approval stays explicit and prominent while pending. Completed tool
  history and refresh controls are compact; opening Tools never approves a call.
- Responsive controls and dialog surfaces with keyboard focus treatment; mounted
  inactive chats remain mounted, preserving unsent work.

## Acceptance

`pnpm check` passed (699 tests, one platform-specific skip), the production build
passed, and the full Playwright suite passed in Chromium, Firefox and WebKit
(46 tests per engine, 138 total).

Browser coverage includes keyboard opening/Escape dismissal of model controls,
connection-scoped model selection, mobile draft preservation, a model dropdown
inside a narrow pane with the sidebar at maximum width, and tool approval with
Stop and the composer still reachable on mobile. Source inspection verifies
unchanged reading position before and after the dialog. A restored edit draft
also retains Stop when another client starts a run; stopping preserves the edit.

Manual acceptance used 1440×1000 desktop and 375×812 mobile viewports in light and
dark themes. A live `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL` response rendered a
numbered morning-routine answer successfully with no horizontal overflow.
Screenshots are in `.playwright-mcp/ui-polished-desktop-answer-light.png` and
`.playwright-mcp/ui-polished-mobile-answer-dark.png` (local verification artifacts).

Review found and prompted fixes for combined tool-panel overflow, model-dropdown
clipping beside a wide sidebar, and Stop disappearing behind a restored edit
form. The first two have layout regressions; the third was reproduced with a
second client's held run before adding Stop to the edit form.

The review also carried forward three server-side suggestions unrelated to this
UI diff: clearer tool-preparation timeout errors, reducing per-token authorization
snapshot cost, and aligning tool-argument character/byte limits. These are deferred
to a separate server change rather than changing safety boundaries in a UI pass.

This is a focused workspace improvement, not a claim that the complete roadmap's
accessibility, real mobile-keyboard and release acceptance matrix is finished.
