# Exact-model metadata and owner declarations

Models.dev metadata and owner overrides now distinguish supported, unsupported,
and unknown image input, tool calling, and reasoning. **These are advisory
capability declarations, not runtime permissions or verified support.**
[Vision inputs](vision.md) require an exact positive image declaration **and**
separate pixel consent; MCP actions still require explicit manual approval.
Declared context windows do not replace the separately configured generation
context budget. Automatic model tools and broader runtime policies remain unfinished.

## Discovery and precedence

`GET /api/v1/chat/models?providerId=…` includes endpoint IDs, the configured default,
and explicitly configured override IDs. No ID is renamed or fuzzy-matched.
Only an exact ID found once across the models.dev catalog receives metadata.
Collisions stay unknown. Malformed optional metadata does not discard otherwise
valid ID/name information; absent capability fields stay unknown, and explicit
`false` stays unsupported. A zero/invalid context window is not advertised as a
usable limit.

Owners can edit **Connections → Model metadata overrides**. Each connection
accepts up to 32 unique exact IDs, with optional `contextWindow` (1–10,000,000),
`imageInput`, `toolCalling`, and `reasoning` declarations. Each supplied field
replaces only that field for that ID on that connection. Automatic leaves a field
to models.dev or unknown. Removing an entry clears its declarations.

Provider create/update APIs accept optional `modelOverrides`, an array of those
objects with an `id`. Omission retains stored overrides; `[]` explicitly clears
them. Duplicate IDs, unknown fields, invalid booleans/limits, and oversized lists
are rejected. Existing 40 KB request limits also apply. Managers receive the
editable array in provider summaries; other authorized users receive effective
metadata through discovery. Personal connections remain account-private and only
the instance owner may manage declarations. Catalog responses expose
`capabilities` and `overrideFields` for field-level provenance.

SQLite migration `0013_model_metadata_overrides` defaults existing connections
to an empty array. Changes invalidate the per-connection catalog cache. Overrides
work even when endpoint or metadata discovery fails. They are part of full
instance backups, not user content archives. No prompts or provider credentials
are sent to models.dev.

## Verification

- Full `pnpm check`: 347 tests across 45 files; production build passes.
- Sequential Chromium, Firefox, WebKit: 40 cases each, 120 total.
- Real SQLite tests cover persistence/reopen, omitted retention, explicit clearing,
  private/shared isolation, owner-only management, and input bounds. Catalog tests
  cover false versus unknown, malformed optional fields, exact-ID collisions,
  per-field overrides, unrelated IDs, offline fallback, and credential isolation.
- The saved-connection browser flow edits declarations, checks field provenance,
  switches to an unknown manual model and back, generates text, reloads, clears
  declarations, and verifies refreshed metadata before deleting the connection.
- Manual production Chrome at 375×812 saved declarations for
  `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL` on the local connection: context 8192,
  image input unsupported, reasoning supported, tool calling automatic/unknown.
  Discovery reported five IDs and available metadata. A separate direct check
  found 235 models.dev providers and zero exact matches for this endpoint ID;
  no guessed metadata was assigned. The existing Unicode draft survived editing.
- A new chat with explicit conversation instructions, 2048 output tokens and 8192
  context tokens returned **METADATA_OK** from that saved local model. The exact
  model ID, answer, and declaration provenance survived reload. No horizontal
  overflow occurred at 375px. Local screenshot:
  `.playwright-mcp/model-info-mobile.png` (not committed).

Review found no blocking issues. The suggestion to tolerate corrupted or
newer-version override JSON during listing is deferred to connection-record
recovery hardening. All supported writes are schema-validated and migration
values are valid; downgrading databases is not supported. Silently discarding
owner declarations is not the desired recovery policy. An unreadable record
currently fails closed rather than being silently treated as automatic metadata.
Per-record quarantine/repair remains an explicit operational hardening task.
