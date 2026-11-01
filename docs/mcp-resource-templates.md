# Explicit MCP resource templates

Resource templates extend the existing [remote HTTP MCP](mcp.md) approval flow;
they are not automatic model tools, OAuth, or arbitrary URL fetching.

## Workflow and permissions

1. Discover an enabled connection's capabilities and choose **Resource template**.
2. Select an advertised template. Inspect its URI and descriptions, then fill
   the named **Template variable: …** fields. Values are scalar strings; empty
   strings are allowed with the SDK's RFC6570 semantics. Lists/objects, reserved
   operators and variable modifiers are not supported; only simple `{variable}`
   expressions are accepted.
3. Approve and run this one action. Changing the operation, template or values
   clears approval. The backend freshly discovers the same connection, requires
   an exact template advertisement, validates the complete argument set and
   expands it using the official MCP SDK `UriTemplate` implementation.
4. Inspect the result and **Requested resource URI**. Explicitly use the result
   in chat if desired; running alone does not add model context. Requested URIs
   are plaintext opaque identifiers, never browser links or direct HTTP fetches.

A shared connection exposes its advertised resources, templates and prompts to
members; the owner's tool allowlist applies only to tools. The trusted MCP server
controls resource interpretation and any downstream access. BetterChat neither
fetches expanded URIs itself nor claims the upstream server is sandboxed.

## Boundaries and compatibility

- `resourceTemplates` contains at most 40 entries per discovery page. Cursor,
  over-limit and individually invalid template omissions set `limited`.
  Listing failures produce no templates and explicitly mark the catalog
  incomplete. Unrelated tool/resource/prompt execution does not list templates;
  template execution still fails without a fresh exact advertisement.
- Template/execution names and expanded URIs are limited to 2,048 characters;
  at most 20 distinct variables with 128-character names. Prototype keys,
  control characters, dot-segment values, missing/unknown variables and
  non-string values are rejected before `readResource`. Expanded credentials or
  changes to scheme/authority are also rejected. Existing 8,000-byte argument
  bounds apply.
- Only exact fresh advertisements authorize expansion. No prefix matching and
  no client-supplied expanded URI can substitute for this check. Values use
  the SDK's URI-template escaping; BetterChat does not implement its own parser.
- Actions use `kind: "resource-template"`, `name: <advertised uriTemplate>` and
  `arguments: {variable: string}` through the existing explicit execution API.
  Server-computed optional `resourceUri` is recorded before the resource call and
  copied into selected/frozen evidence. Older records omit it and remain valid.
- Existing account ownership, approval, rate/concurrency/timeout and response
  limits, cancellation, durable same-ID replay prevention and archive tombstones
  apply unchanged. Non-text results fail explicitly.
- Results and requested URI survive SQLite reload, selection, per-answer source
  inspection and bounded backup round trips. Imports do not execute resources or
  grant access to the original execution ledger.

## Verification

Behavior tests cover SDK escaping, rejected variable/URI inputs, exact fresh
advertisement, approval, replay without another resource read, private execution
and context ownership, persistence, backups and frozen URI metadata. The fixture
uses the official SDK `ResourceTemplate` registration for
`notes://projects/{project}/budget`, not a mocked protocol implementation.

The browser flow covers changing arguments clearing approval, explicit result-use
consent, draft preservation, `TEMPLATE_IRIS` reaching the model request and frozen
URI evidence after reload.

Manual Chrome at **375px** configured a header-authenticated real HTTP MCP fixture
on port 4187, selected **Project budget**, supplied `iris`, observed approval
blocking and no automatic attachment, then explicitly used the result in chat.
The live local `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL` answered
`URL_OK Project: iris Budget: 137 Code: TEMPLATE_IRIS`. The requested TEMPLATE_OK
prefix was not followed (the conversation already contained URL_OK examples),
but all three facts came from the approved resource and were absent from the
prompt. After reload, the frozen source inspector retained
`notes://projects/iris/budget`, execution ID and full result. Document and viewport
widths both measured 375px. This proves local-model integration with a protocol
fixture, not third-party MCP interoperability.

A fresh local `/v1/models` request returned HTTP 200 with five models and the exact
GGUF ID present. A fresh models.dev request returned HTTP 200 with 235 providers
and no exact match; no catalog alias or capability was guessed.

Review's important compatibility finding was reproduced with three failing
HTTP/malformed/null template-list regressions, then fixed: unrelated execution
never requests templates and catalog incompleteness is explicit. Reserved
operators, dot segments and authority changes were conservatively excluded.
Follow-up review had only suggestions; input bounds/readable validation,
abort propagation, unusable authority-variable advertisements and malformed test
fixture requests were addressed. Startup bind handling and the pre-existing
history-counter assertion are deferred outside this slice; a polling equality
assertion alone would not prove absence of a later request.

The final `pnpm check` passed **504 tests across 55 files**, formatting,
ESLint and all TypeScript projects. The production build passed. Sequential
Chromium, Firefox and WebKit suites each passed **43 cases (129 total)** after
all review fixes. Logs: `/tmp/betterchat-template-verified-check.log`,
`/tmp/betterchat-template-verified-build.log` and
`/tmp/betterchat-template-verified-e2e-{chromium,firefox,webkit}.log`.

The current Docker image built successfully. Its production bootstrap ran as
UID 1000 with networking disabled, read-only root, and a private tmpfs `/data`;
`/healthz` returned `{status:"ok"}` and SIGTERM produced exit 0. The first proof
command incorrectly assigned the tmpfs to UID 10001 and failed to open SQLite;
correcting the test mount to the image's actual UID 1000 passed without code or
image changes. This verifies the moved bootstrap, not streaming drain or a parser
sandbox. Evidence: `/tmp/betterchat-template-docker-{build,proof}.log`.
