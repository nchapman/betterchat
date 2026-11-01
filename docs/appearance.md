# Appearance and sidebar controls

Appearance is available before login and in the chat header, including on mobile.
Choose **System**, **Light**, or **Dark**. System follows live OS changes; explicit
choices override the OS. Theme preferences apply before React mounts. The browser
chrome theme color follows the same choice. Native controls, dialogs, diagrams,
and syntax-highlighted code share the palette. No remote fonts, images, or theme
services are requested.

Theme and sidebar width are nonsecret, browser-local preferences shared across
accounts and configured servers on this frontend origin. They do not contain
conversation data and are not account backup settings. Theme changes synchronize
between open tabs. Invalid stored preferences fall back safely; storage denial or
quota errors show a warning while changes still work in the current tab.

On desktop, drag the history sidebar's right edge or focus **Resize chat sidebar**:

- Left/Right changes width by 10 pixels.
- Home/End selects 220/380 pixels.
- Enter or double-click restores the 260-pixel default.

The separator announces its current bounds/value and controls the sidebar. Pointer
capture keeps drags coherent outside its narrow hit area; release, cancellation,
and lost capture restore text selection. Width persists on reload. Below 760px,
the handle is removed from keyboard/accessibility navigation and the existing
mobile history overlay retains its own width. Header controls wrap on constrained
desktop widths rather than overflowing.

Reduced motion follows the device preference, including live changes. CSS
animations/transitions are minimized, CSS scrolling becomes automatic, and the
chat's Jump to latest requests instant scrolling. Focus indicators cover native
controls, disclosures, links, and the sidebar handle. These changes do not claim
completion of assistive-technology or physical mobile-keyboard acceptance.

## Verification

Pure behavior tests cover valid/corrupt/blocked preference storage, bounded widths,
and keyboard operations. Browser coverage checks OS-following and overrides,
cross-tab synchronization, reload persistence, storage failures, keyboard and
pointer resizing, draft preservation, native dialog focus restoration, highlighted
code contrast in both themes, and 760px/375px geometry. Assertions wait for browser
color-scheme recalculation rather than assuming it completes synchronously.

Manual Chrome used the existing live-local-model conversation: the recorded answer
96 and provider reasoning remained available in both palettes. At 375px, Dark and
a whitespace/Unicode draft survived reload with document width exactly 375px. At
1280px, End selected 380px, Enter reset the sidebar, pointer dragging selected
325px, and reload restored 325px without changing the draft. Switching back to
Light retained the transcript and draft; document width stayed 1280px and no
alert appeared. Screenshot: `.playwright-mcp/appearance-light-desktop.png`.

Review suggested reducing per-move persistence and clarifying storage failures.
Width now persists at drag completion (or individual keyboard/reset actions), and
unchanged bounded values skip state updates. The warning covers both read and
write failures. Layout still updates during drag; full long-transcript performance
acceptance remains a separate release gate, not a claimed measured speedup.

Full-suite testing exposed a constrained sidebar history area in Firefox. The
history now reserves a usable minimum height and the sidebar itself scrolls when
controls exceed the viewport. The existing backup/history and command-palette
flows then passed in Firefox. Browser tests also now apply media emulation after
navigation (Firefox reset the pre-navigation emulation) and reach the separator
using actual Tab navigation rather than relying on programmatic focus modality.
WebKit also exposed missing return focus when its mouse-activated opener was not
focused: closing Appearance now explicitly focuses its trigger. Its default macOS
Tab mode skips the palette button, so the keyboard test accepts either one or two
Shift+Tab presses while still requiring actual separator focus and a visible outline.

Final verification: `pnpm check` passes **302 tests across 39 files** plus formatting,
lint, and types. The complete production browser matrix passes **37 cases per
engine** in Chromium, Firefox, and WebKit (**111 total**). The remaining release
gates are tracked in `remaining-roadmap.md`.
