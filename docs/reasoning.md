# Explicit provider reasoning

BetterChat displays reasoning only when the OpenAI-compatible provider explicitly
exposes a reasoning channel. The AI SDK adapter maps its `reasoning-delta` events
(from supported `reasoning_content` or `reasoning` response fields). It never
extracts or invents reasoning from ordinary answer text, `<think>` tags, model IDs,
or models.dev metadata. No provider-specific reasoning-enable parameter is sent.

## UI and privacy

**Provider reasoning** is collapsed by default and displayed as literal, untrusted
text—not Markdown, HTML, images, links, or executable content. It has its own
**Copy reasoning** action. **Copy message** continues to copy the answer, excluding
reasoning. Keyboard users can expand the native disclosure and focus its bounded,
wrapping text area.

While reasoning arrives before an answer, the status is **Receiving reasoning**
and a separate **Provider reasoning (no answer yet)** disclosure appears. This is
provider-supplied data, not a verified explanation or proof of the model's internal
process. Providers that expose no reasoning get no invented panel.

Reasoning is private to the chat's owner, stored with the conversation, and included
in JSON/Markdown exports and user backups. Deleting the chat removes its stored
reasoning through the existing conversation lifecycle. Ordinary application logs
do not include it. History search indexes answer/user text, not reasoning.

Reasoning is **not automatically sent back in future model context** and does not
count toward input-context estimates. Both context assembly and the provider
request adapter enforce that boundary. A user can still explicitly copy it into a
new prompt or summary. Provider-reported output usage can include reasoning;
BetterChat does not infer an unreported reasoning-token breakdown.

## Streaming, edits, and recovery

- Before answer text, reasoning is pending on the current run. On first
  non-whitespace answer text it moves onto the assistant message. Later reasoning
  deltas append to that message's separate reasoning field.
- Editing/retrying keeps the previous answer and its reasoning visible as outdated
  until replacement **answer text** arrives. Pending reasoning alone does not
  discard the prior answer. Outdated answers/reasoning are not model context.
- A normal finish with reasoning but no answer is a failed response, with guidance
  to increase the output budget and retry. The reasoning and prior answer remain
  inspectable; no empty successful answer is claimed.
- Stop retains received reasoning and rejects late chunks. Disconnect/reload does
  not cancel or replay a provider request. Startup marks interrupted runs failed,
  retaining the last saved reasoning checkpoint for inspection and explicit retry.
- The first reasoning and first answer transitions are durably checkpointed,
  including after leading whitespace. Subsequent updates retain the existing
  256-code-unit / 400-ms-on-event batching policy, with a final checkpoint. Sudden
  process loss can lose the suffix since the last checkpoint; this is not a
  claim of per-token disk durability or a timer flushing an idle stream.
- Generated reasoning plus answer share the existing **32,000 UTF-16-code-unit**
  cap. An oversized chunk fails before append, preserving already received data,
  with guidance to request a shorter response or lower the output budget. This
  storage cap differs from a provider length finish with no answer. Provider
  timeout/output-budget limits still apply.

## Persistence and portability

App-owned optional `reasoning` fields extend the existing JSON conversation state;
no database schema migration or assistant-ui state serialization is needed. Old
chats and version-1 backups without reasoning remain valid. New backups preserve
reasoning through remapped IDs and idempotent imports. Import rejects oversized
reasoning and reasoning attached to a user message. Imported historical reasoning
is untrusted archive content, not authenticated provider provenance. Older app
versions may reject these additive fields; upgrade before importing new backups.

Markdown exports label and escape reasoning separately from the answer, including
pending reasoning and its run status. The 8 MB backup limit remains in effect;
reasoning is not silently dropped to fit an archive.

## Verification

Tests exercise real SDK response mapping, literal tags, pending/answer transitions,
interleaved channels, combined limits, real SQLite checkpoints, ownership, edit/Stop/
retry behavior, interrupted recovery without replay, actual backup imports, context
omission, and escaped exports. A leading-whitespace checkpoint regression was
observed failing before its fix. Browser tests reconnect during reasoning, check
collapsed/literal output and network silence, verify answer-only copying, inspect
the next actual provider request, and explicitly retry a reasoning-only failure.

Final test counts and live-model evidence are recorded in [rendering](rendering.md).
Capability policies, image/tool protocols, citations, and remaining release gates
are still tracked in [the release audit](release-status.md).
