# Model search, favorites, and recent selections

The editable **Model** field still accepts exact manual endpoint IDs. Its native
suggestions remain bounded, while **Browse models** searches names and IDs across
the entire discovered catalog (up to 10,001 entries). The dialog displays at most
50 catalog matches and reports the match count; narrowing the filter can find
entries beyond the first 200 native suggestions.

Names come from existing exact-match models.dev enrichment where available, not
inference from similar model names. Unknown capabilities stay unknown. Choosing a
model does not enable images/tools, verify compatibility, send a prompt, or alter
a composer/edit draft. Capability policies and preflight enforcement remain
separate roadmap work.

## Saved choices and privacy

- **Favorite current model** toggles up to 20 favorites. Invalid/control-character
  IDs cannot be favorited. Surrounding whitespace uses the same normalization as
  the server's command schema; the remaining ID, case, and punctuation are kept.
- Up to 10 **recent picker selections** are deduplicated, most-recent-first. They
  record explicit picker choices, not every keystroke, completed response, or
  historical transcript mount. Reload does not rewrite their order.
- Favorites that are no longer discovered stay selectable, labeled **Not in
  current catalog (manual ID)**. Discovery is not an exhaustive allowlist.
- Preferences are versioned browser-local data, scoped by normalized backend URL,
  server identity, account, and connection—not conversation. Mounted chats refresh
  shared preferences; switching connections cannot show the previous scope.
- These records contain model IDs and selection history, not prompts or credentials.
  They are not encrypted, are not included in user backups, and should be used in
  a private browser profile on shared devices. Without account scope, choices are
  session-only.
- Malformed, duplicate, oversized, or unavailable storage is handled without losing
  a draft or crashing the picker. Warnings explain tab-only fallback. Failed writes
  remain shared in memory even when reads still succeed; a later successful write
  restores persistence if the saved baseline is unchanged. Observed conflicting
  changes from another tab are not overwritten: the local choices remain tab-only
  with reload guidance. Unreadable/newer-version records are preserved, not replaced
  with empty defaults. Reload after repairing such stored data. A transient read
  failure followed by valid data can recover before any unsaved changes exist.

The native dialog supports keyboard filtering/selection, Escape, explicit return
focus, bounded scrolling, and mobile wrapping. Picking an entry preserves the
exact endpoint ID. Selection and favorite controls remain disabled while a request
is busy or running; filtering and closing the dialog remain available.

## Verification

`pnpm check` passed **316 tests across 41 files**, plus formatting, lint, and
all TypeScript projects. The built application passed **38 cases per engine** in
Chromium, Firefox, and WebKit (**114 total**). The production build passed.

Behavior tests cover scoped isolation, storage limits/failures/recovery, ordering,
deduplication, canonical IDs, friendly-name filtering, and matches beyond the
native suggestion limit. Regression tests were observed failing before fixes for
whitespace normalization, stale reads replacing unsaved choices, unknown-version
record preservation, conflicting-tab recovery, and transient-read recovery.

The browser fixture exposes 250 models at a separate authenticated endpoint. The
UI test finds model 249, preserves a draft, stores/reloads favorites and recents,
checks connection isolation, selects a manual model 999 absent from discovery,
and verifies that exact ID in the actual streamed provider request. It also checks
mobile bounds, explicit disablement during a held stream, favorite toggling,
visible quota-failure fallback, and dialog return focus. The test waits for the
first streamed chunk before releasing a held request and the actual answer before
inspecting the provider record. Existing cross-browser tests also caught delayed
native close events stealing focus after Tab; both appearance and model dialogs
now leave focus alone when it has already moved outside the closed dialog.

Manual Chrome at 375px discovered **5 models**, filtered `LFM2.5`, selected and
favorited **unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL**, and sent the selected model a
mission-budget question. It returned **96**. Reload preserved the favorite, one
recent selection, and the exact whitespace/Unicode draft. The open picker and
page remained 375px wide with no alerts. An authenticated catalog response was
HTTP **200**, reported models.dev metadata **available**, and correctly supplied
no capability/context metadata for the unmatched GGUF ID. One manual script tried
to read the inert composer while its modal was open; closing the modal allowed
verification without repeating the model request.

A bounded helper benchmark on Node v24.21.0, darwin/arm64 used 10,001 catalog entries,
100 warm-ups, and 1,000 queries: **0.656 ms mean / 0.695 ms p95**. Search and label
lookups are memoized so unrelated renders do not rescan the catalog. This measures
the pure filtering helper, not browser painting or full-chat performance.

Review and one follow-up found no critical/important findings. Data-preservation
and recovery suggestions were fixed with regressions. The 20-favorite UI limit is
backed by pure boundary tests rather than 20 repetitive browser clicks. The carried
sidebar full-tree-render suggestion remains part of long-history performance
acceptance; per-move storage writes were already removed in the appearance slice.
