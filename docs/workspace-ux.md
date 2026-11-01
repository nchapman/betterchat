# Integrated workspace UX pass

This pass reduces workspace and dialog clutter without changing consent, stored
context, conversation session keys, or mutation APIs.

- Current-chat controls stay in a visible toolbar; workspace settings are grouped
  in the sidebar. Mobile history follows the measured controls height.
- Connection/model fields share a row. Last-response metadata is collapsed under
  **Response details**, with bounded scrolling. Project defaults remain separate.
- Browser-local draft privacy remains available through a disclosure; the warning
  still states that drafts are unencrypted and require a private browser profile
  on shared devices.
- Documents show active-context status, compact filename-once cards, short actions
  with full accessible names, and technical help on demand. Checkbox/radio styling
  no longer inherits full-width text-input rules.
- Shared provider-style dialogs have sticky headers, reachable Close controls,
  neutral utility actions, wrapping content, and mobile touch targets.

## Verification

`pnpm check` passes 343 tests across 45 files. Production build and the sequential
Chromium/Firefox/WebKit matrix pass 40 cases per engine (120 total). The new
narrow-screen test first reproduced a 287px checkbox, then verified compact
selection, bounded cards, consent invalidation, sticky Close, Escape/focus return,
draft preservation, context controls, and sidebar geometry at reduced sizes.
Existing workflows cover settings, projects, backups, search, MCP, citations,
scrolling, drafts, and actual sends. A crowded-layout Firefox failure obstructed
Send with the footer; bounded response metadata and thread overflow fixed it.

Manual Chrome exercised the persisted live-local-model OCR conversation at
375×812 and 1280×850 in light/dark appearance. At 375px the document checkbox
measured 18.4×18.4px; the transcript viewport measured 263px high. Context, search,
MCP, and Documents dialogs stayed inside the viewport without horizontal
overflow. Escape returned focus to Documents and the Unicode draft survived
all dialog visits and resizing. Screenshots were captured locally under
`.playwright-mcp/ux-{chat,documents}-after.png` and
`.playwright-mcp/ux-chat-dark-{mobile,desktop}.png` (not repository artifacts).
This was UI inspection of an already validated live-model conversation, not a
new model invocation; see `ocr.md` for live response evidence.

## Review disposition and boundaries

Review found no blocking issues. Shared disclosure styles were moved into
`chat.css` so the independently lazy-loaded operator chat also receives them.
The preview-invalidation assertion now checks disappearance of the actual preview.
The suggestion to manufacture a focus-fallback branch was declined: the browser
test deliberately verifies observable focus return across engines, rather than
requiring a particular helper implementation or overriding native focus behavior.

This is not complete accessibility or physical mobile-keyboard acceptance.
Long-history performance, larger attachment workflows, model vision, automatic
tools, OAuth, and the other release gates remain in `remaining-roadmap.md`.
