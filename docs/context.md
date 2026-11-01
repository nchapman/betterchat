# Instructions, generation settings, and context

Use **Global defaults**, **Projects**, and **Context and instructions** in the history sidebar. Global defaults are private to the signed-in account. These controls currently cover text conversations; attachment, retrieved-source, and tool-result accounting will arrive with those features.

## Precedence

- Instructions replace, not concatenate: an explicit conversation override wins over nonempty project instructions, then global instructions. Checking the conversation override with an empty value deliberately clears inherited instructions. Unchecking it restores inheritance. Conversation/global instruction whitespace is preserved; project instructions are trimmed.
- Each generation parameter independently inherits global → project → conversation. Blank fields inherit. Temperature is optional (0–2); output defaults to 2,048 tokens (configurable 1–8,192). Unsupported parameters can still cause provider errors; this is not capability negotiation.
- An explicit/remembered model-picker selection wins over conversation, project, global, and connection model defaults, in that order. Clear the picker to use defaults. Model IDs do not change provider connections or grant provider access.
- Settings are resolved on the server when send/edit/retry starts and frozen on the current run. Changes do not alter an in-flight answer. Idempotent replay never starts a replacement run.

**Context and instructions** previews resolved instructions, their source, included messages, and the estimated input/output budget before the unsent composer draft. **Instructions used for last response** and **Run context and usage** show what was actually recorded. Only the current/latest run is retained; per-message historical generation records remain roadmap work.

## Limits and compaction

The optional context-window override (128–2,000,000) is an explicitly configured total input/output budget, not a detected model capability. models.dev metadata is advisory; unknown limits are never guessed. Estimates use UTF-8 bytes divided by four plus message overhead, not a model tokenizer. The server includes the submitted draft in its estimate and rejects estimated overflow before changing history. A preview warns when the current estimate already exceeds the configured budget. Provider-reported usage is labeled separately and is absent when the provider does not supply it.

For **Explicit context compaction**, choose a later user message to retain, write an earlier-context summary, and approve replacing earlier model context. The summary is sent as user-level context, never as a system instruction. Older messages remain in the visible transcript, exports, and search. Outdated replaced answers are excluded from model context. Compaction never drops the latest user message; its edit/retry behavior remains linear. **Restore full context** clears the summary/boundary for future requests without changing the recorded last run.

The current service stops accepting new sends at 40 stored messages; an earlier empty failed response can result in a final 41-message transcript. Context previews and backups support that reachable boundary. Compaction does not bypass the conversation/command caps. This is bounded text support, not the complete large-history/context roadmap.

Reasoning-capable providers may consume the output budget before producing answer text. Increase the budget if a request finishes without an answer. This slice does not render provider reasoning, and does not invent hidden reasoning or usage.

## API and persistence

Authenticated routes under `/api/v1/chat`, with ordinary cookie-CSRF/bearer and forced-password-change checks:

- `GET /preferences`; `POST /preferences` replaces `{revision, instructions, model, parameters}`. Stale revisions return 409.
- `GET /conversations/:id/context` returns resolved defaults and the current context preview.
- `POST /conversations/:id/context` accepts `{revision, settings?, compaction?}`. Settings replace the conversation override object; compaction is `{summary, fromMessageId}` or `null`. Foreign IDs return 404; stale/running/invalid-boundary changes return 409.
- Project create/update accepts optional `parameters` alongside instructions/model.

Migration `0007_context_preferences.sql` adds private preferences and project parameter storage. Conversation settings, summaries, frozen context, and usage remain in the durable conversation snapshot. Version-1 text backups include project/conversation parameters and remap summary boundaries and recorded context message IDs. Account-global preferences are intentionally excluded, like other personal account settings. Imports do not change the destination account's defaults.

## Verification

- `pnpm check`: **129 tests across 20 files passed**. Includes instruction/parameter precedence, privacy, CSRF, stale/running updates, atomic overflow rejection, actual provider parameter forwarding and usage, transcript preservation, backup parameter/reference round-trips, and maximum-length context/backup regression coverage.
- `pnpm test:e2e`: **22 Chromium tests passed**. The context flow inspects actual HTTP-provider requests, applies compaction, verifies retained transcript text, reports provider usage, and restores full context. An injected preview-fetch failure first reproduced misleading save feedback; the UI now says the mutation was saved and offers preview reload without showing stale context.
- Manual Chrome at 375px used the saved local endpoint `http://127.0.0.1:11313/v1` and `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL`. Global instructions produced `global context validation passed` twice. A conversation instruction override plus an approved summary produced `compacted context validation passed`; the run recorded three retained message IDs, the summary, temperature 0.1, output budget 512, and context limit 4096. All six visible messages and the recorded compacted run survived reload. Document width remained 375px. Screenshot: `.playwright-mcp/context-live-mobile.png`.
- Initial 64-token live requests yielded no answer. A direct local SSE check confirmed the provider exhausted its budget in explicitly emitted reasoning and ended with `length`; 512 tokens succeeded. A subsequent overly strict whitespace-sensitive Playwright assertion timed out despite a completed answer; normalized-text assertions and reload checks passed. The local stream did not supply usage, and the UI accurately displayed **not available**. Prior live models.dev/discovery evidence is in [provider connections](provider-connections.md).
- Review's important maximum-length mismatch was reproduced before fixing both context and backup bounds. Project-parameter round-trip assertions were strengthened. Nonblocking suggestions remain deferred: broad response-error formatting/blank-model normalization, operator repair for malformed preferences/project JSON (fail closed rather than silently replace instructions), the existing provider aggregate body cap, and larger backups. Existing credential-exclusion integration tests seed private provider secrets; duplicating that fixture in browser tests was not necessary for this slice.
