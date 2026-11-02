# Approved model-driven tools

## Execution and consent

The existing conversation runner now accepts a bounded, per-chat policy for
built-in web search/URL extraction and allowlisted Streamable HTTP MCP tools.
This is not an SDK auto-execution loop. Provider calls are proposals only.

- At most six selected tools from at most two MCP connections; only selected
  definitions are sent to the model, under generated `tool_0` aliases.
- Exact-model positive tool capability and a known context window are required.
  models.dev metadata is optional; an explicit owner declaration can supply
  missing exact-model metadata. Unknown is not treated as supported.
- At most three calls, one proposal per round and four provider passes. The last
  pass has no tools. Parallel proposals fail closed before execution.
- Each proposal displays its server-resolved operation and exact bounded
  arguments. A separate Approve/Deny decision is required for every call;
  enabling the policy, sending a message, or tool-supplied text is not approval.
- Approval binds the current conversation, run and server-generated call UUID,
  not client-supplied replacement arguments. It is persisted before the execution
  barrier opens. The running checkpoint is persisted before dispatch.
- Authorization is bound to the originating session, policy, provider and MCP
  configuration. It is checked again after discovery and immediately before
  every MCP transport fetch. Configuration edits or session revocation invalidate
  stale authority; a discovery await cannot dispatch old credentials afterward.
- Results remain untrusted data, not instructions or approval. Search and URL
  extraction require the existing operator retention/egress attestation and
  preserve the existing provider/URL security boundaries. There is no silent
  provider fallback or arbitrary/stdio execution.

Policy and activity live behind **Tools** in the chat. Discovery is explicit;
opening the panel does not contact every MCP server. Existing drafts and mounted
chat sessions are preserved. Results, evidence and arguments are inspectable in
bounded durable history. Built-in and MCP results use the same approval path,
while their existing external-service records remain authoritative.

## Failure, retry and interruption

Stop cancels an approval wait or running request. A lost viewer does not own the
run's lifetime. Restart recovers active calls as interrupted; it never resumes or
replays an uncertain effect. Retry and latest-message edit retain prior tool
history and require a fresh proposal and fresh approval. A tool failing after
possible dispatch reports an uncertain outcome and directs the user to history.
Deny does not dispatch. Repeating an identical approval decision is idempotent;
conflicting decisions fail with 409.

The result ledger and conversation checkpoints cannot create an atomic
transaction with an external side effect. A crash or storage failure after the
effect may leave its outcome unknown. Inspect the external system/history before
approving another call; there is deliberately no automatic retry.

## Context and serialized-size bounds

Context is estimated, not an exact tokenizer guarantee. Initial admission counts
base context plus actual UTF-8 tool definitions and instruction/framing overhead,
not three hypothetical maximum-sized future calls. Each pass checks accumulated
native turns and prior-round answer text; private reasoning is excluded. Each
proposal needs a **4096-token result reserve** before approval/dispatch, preserving
the configured answer-output budget. A completed result that cannot fit is saved
in full, then fails before another provider request with an explicit **inspect
history; do not replay** message. Results are never silently clipped into a
misleading success.

The existing browser snapshot reader limits frames to 2,000,000 characters. Tool
admission additionally bounds JSON serialization (not process RSS):

- 100 historical calls and 400,000 serialized history characters, reserving
  180,000 for the next result update;
- 1,800,000 serialized snapshot characters, with a 1,400,000 existing-state
  ceiling and projected-state reserves of 512,000 for duplicated result/evidence
  and 196,000 for escaped output/framing;
- 16,000 result-text characters and 64,000 serialized evidence characters.

Invalid or oversized evidence is omitted with an inspectable error while the
completed textual result remains durable. These bounds are intentionally
conservative and can reject further tool-enabled turns on a large chat. They do
not introduce a global text-only gate or replace long-transcript paging/deltas.

## Automated verification

Focused suites cover real SQLite persistence/reopen, exact approval binding,
no-dispatch before approval, deny/Stop, session/configuration changes during
MCP discovery/fetch, same-ID replay protection, restart interruption, fresh
retry/edit approvals, unknown capability rejection, bounded rounds, overflow and
small-model context admission. The 8192-window regression was observed failing
before replacing the approximately 100K-token initial reservation. The MCP
configuration-race regressions were also confirmed red before implementation.

The integrated browser fixture checks draft preservation, native tool-result
provider messages, one approved sum execution, no execution for deny/Stop, and
durable completed/denied/cancelled history. Final command-backed matrix and live
manual evidence are recorded in the acceptance update below.

## Review dispositions

The initial review identified owner-only capability readiness and a save-notice
assertion scoped to the wrong region. Both are fixed. Readiness uses the effective
catalog capability, explicit overrides (including false), and the same shared
conversation → project → global context-default resolution as the server. The
follow-up found the configured-context case; its regression was confirmed red
before the fix. All 11 readiness tests pass. Policy saves use the latest revision
without resetting unsaved selections, and rejected 409 mutations no longer
claim an uncertain outcome or lock the panel.

The three-engine run exposed a missing CORS `PUT` allowance for remote policy
updates. The new preflight regression failed with only GET/POST/DELETE/OPTIONS
allowed, then passed after adding PUT. The earlier Chromium answer assertion
also incorrectly omitted the intentional untrusted-data wrapper; assertions now
require the correct sum and preserve that wrapper on native tool-result messages.
One initial review and one substantive follow-up were run; no third review or
zero-finding loop is claimed.

Nonblocking suggestions outside this slice remain deferred: broader OAuth
clock/refresh/corrupt-grant handling, configured callback-origin tightening,
issuer-summary visibility, bind-error diagnostics and preparation-timeout error
classification. Current request/credential checks fail closed. The UTF-16 versus
UTF-8 argument-admission mismatch also fails closed at MCP dispatch; unifying the
metrics is follow-up polish. Per-event authorization checks are retained for
prompt revocation semantics; changing that tradeoff needs dedicated streaming
load/security evidence rather than removing checks during integration. The
fingerprint digest-substring assertion adds little; configuration-change and
public-summary tests provide the meaningful behavior coverage. Linux-only RSS
monitoring is explicitly documented in [parser isolation](parser-isolation.md),
not represented as a cross-platform OS memory cap. Saved policy IDs remain
untrusted preferences rather than execution authority: an API client can save a
selection that is no longer available or exceeds the runtime connection bound;
Send rejects it before dispatch. Unifying Save-time validation is deferred rather
than adding discovery side effects to policy persistence.

## Acceptance update

`mise exec -- pnpm check` passes formatting, lint, all TypeScript projects, and
**699 tests across 71 files** (one Linux-only watchdog test skipped on macOS).
`mise exec -- pnpm build` passes. The production image
`betterchat:model-tools` was rebuilt as the nonroot `node` user; the documented
Linux five-child and real native-memory-kill proof passed against that image.
See [parser measurements](parser-isolation.md) for the separate OS-boundary limits.

Manual Playwright exercised the production application at **375×900** against
`http://127.0.0.1:11313/v1`, exact model
`unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL`. A per-chat instruction override cleared an
unrelated inherited test instruction, and explicit context/output budgets were
set to **8192 / 2048**. The model proposed `{a:19,b:23}` for the selected sum tool.
The execution ledger was empty before approval, contained exactly one completed
execution afterward, and the completed call/result remained in conversation
history. The live model answered **`LOOP_OK: 42`**, with no horizontal overflow.
The initial attempt exhausted a smaller inherited output budget in reasoning;
that surfaced an inspectable failed run and was explicitly retried after settings
were corrected, without executing any tool on the failed attempt.

Fresh discovery also confirmed the exact local model and **235 models.dev
providers / 8940 models**; no exact catalog match or guessed capabilities are
required. Paid search keys remain absent, so direct authenticated Parallel/Brave
proof is not claimed.

The post-CORS production-build browser matrix passes **45 cases in each of
Chromium, Firefox and WebKit (135 total)**. This includes inspected selection,
metadata-only client readiness, draft preservation, an approved native tool
result, saving again without reopening the policy panel, denial/Stop without
execution, and durable completed/denied/cancelled history.

Validation logs in the execution environment:

- `/tmp/betterchat-tools-commit-check.log`
- `/tmp/betterchat-tools-commit-build.log`
- `/tmp/betterchat-tools-commit-e2e-{chromium,firefox,webkit}.log`
- `/tmp/betterchat-tools-commit-docker-build.log`
- `/tmp/betterchat-tools-commit-parser-proof.log`

The entire roadmap is still incomplete; see [remaining work](remaining-roadmap.md).
