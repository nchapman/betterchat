# Explicit remote HTTP MCP

This is an integrated, bounded MCP slice using `@modelcontextprotocol/sdk` 1.32.1,
not completion of Stage 5. It supports Streamable HTTP, unauthenticated or encrypted
header credentials or [per-user OAuth](mcp-oauth.md), tools, advertised
resources/resource templates, and text prompts. It does **not** support stdio, automatic model-driven tool
calls/loops, legacy SSE endpoints, or embedded MCP apps. Resource-template
behavior and current verification are recorded in [resource templates](mcp-resource-templates.md).

## Configuration and permissions

Open **MCP servers and actions** in the chat sidebar. The instance owner can create
personal/shared connections and inspect discovery. Members cannot configure
endpoints; they can use enabled shared connections. Endpoint URLs are withheld
from non-managers. URLs cannot contain userinfo, query strings, or fragments.
Use the encrypted **Authorization** or **X-API-Key** header instead, including the
`Bearer ` prefix where required. Blank retains a saved credential; explicit removal
clears it. Changing origins requires replacing/clearing the old credential.

Only deliberately trusted owner-configured endpoints may target private networks.
Use TLS outside a trusted local network. Redirects and cross-origin credential
requests are blocked. OAuth authentication failures are explained, not silently
retried through a different service. Keys share the existing encrypted secret
store and missing-key startup protection; they are not in user backups.

**Enabling a shared connection exposes all its advertised resources, resource
templates and prompts to members.** Tools additionally require the owner to enable
each tool by name after inspection. The tool allowlist does not restrict
resources/templates/prompts. Every user
invocation still requires a separate approval. Tool annotations/descriptions are
untrusted and never grant execution permission.

Save connection-form edits before toggling tool policy: toggling a tool persists
that policy separately and reloads the saved connection form. There are at most
20 connections per owning account.

## Explicit actions and evidence

1. Discover tools, resources, prompts, and their argument descriptions/schemas.
2. Choose one advertised operation, enter bounded JSON arguments, inspect them,
   and approve that one operation. Prompt values must be strings; resources use
   an empty argument object. Resource templates expose named scalar-string inputs;
   the server expands only a freshly advertised template. No conversation is
   automatically sent to the server.
3. Inspect the private execution status and result. Tools support text and bounded
   structured JSON results. Binary/images/non-text resources/prompts fail explicitly.
4. Copy a prompt result as a starter, or explicitly **Use result … in chat**.
   Only that result becomes future model context, as untrusted user-level data.
   It is counted in context estimates and frozen on the latest run.
5. Remove active MCP context to stop future inclusion. Existing answers and the
   latest run retain their copied evidence. Deleting the connection does not erase
   private completed evidence or prevent its owner from attaching that evidence.

The browser and server never automatically replay an operation. Each API invocation
has a `requestId`; the same ID/payload returns its durable record without repeating
the remote action. Changed inputs with that ID fail. Starting records persist
before outbound invocation. Restart changes unfinished records to interrupted,
not resumed. Explicit cancellation and shutdown preserve an uncertain terminal
state; a remote side effect may already have happened. Closing the panel/client
request is **not** cancellation of an accepted server-side operation.

Up to 100 non-archived results are retained per account. **Archive result** clears a
settled result and frees capacity, retaining a tombstone/hash so retrying its old
ID cannot execute again. Running records cannot be archived. Up to 10,000 durable
receipts/account are retained; that final safety cap is explicit, not silently
pruned. Archived result data copied into chats remains there until those chats are
deleted. User text backups carry copied evidence, not connections, credentials,
execution permissions, or the ledger. An imported execution ID is historical
metadata, never a capability to access the original record or invoke its action.

## Bounds and API

- Four active discovery/execution operations globally; one per account.
- 20-second total operation deadline; no automatic reconnect/replay.
- 256 KB per upstream HTTP response, counted incrementally.
- One discovery page/category, at most 40 entries; pagination/omission is reported.
- Arguments: 8,000 JSON bytes. Result: 16,000 characters with explicit shortening.
- Raw and JSON-escaped configured header values are redacted from retained results;
  this is not a guarantee against a malicious trusted server deliberately encoding
  secrets. Failed upstream bodies are not exposed or routinely logged.

Authenticated routes under `/api/v1/chat` (cookie writes require CSRF):

- `GET/POST /mcp/connections`; `POST/DELETE /mcp/connections/:id`.
- `POST /mcp/connections/:id/catalog`.
- `GET/POST /mcp/executions`; execution input is
  `{requestId, connectionId, kind, name, arguments, approved: true}`.
- `POST /mcp/executions/:id/cancel`; `DELETE /mcp/executions/:id` archives.
- `POST /conversations/:id/mcp-context`: `{revision, executionId}` or a null ID.

All records are account-owned. Async discovery/execution responses recheck the
session before returning. Disabling an account during an operation still settles
its durable result without granting disabled API access. Failed database writes
release concurrency reservations. Conversation evidence changes reject stale
revisions and running generations.

## Original explicit-MCP milestone verification

- `pnpm check`: **176 unit/integration tests across 27 files**, formatting/lint,
  three TypeScript projects. `pnpm test:e2e`: **27 Chromium tests**.
- Real authenticated SDK HTTP fixtures cover tools/resources/prompts/structured
  output, malformed/oversized/binary responses, disabled/personal/shared access,
  encryption, approval/allowlists, origin-bound credentials, limits, cancellation,
  restart interruption, durable replay, account-disable settlement, and archives.
- API/SQLite tests cover authentication/CSRF, cross-account record/context IDs,
  session revocation during execution, context overflow before mutation, persisted
  evidence, and user-level imported snapshots without execution permissions.
- Chromium configures a connection, verifies secret-field clearing/retention,
  discovers and enables a tool, requires approval, invokes all three capability
  kinds, selects a result, verifies the model request, inspects frozen evidence,
  removes context, and archives/reloads a prompt result.
- Manual **375px Chrome** configured the real HTTP protocol fixture, inspected
  `fixture_sum`'s input schema, enabled it, approved `{a:20,b:22}`, and explicitly
  attached `Fixture sum: 42`. The context preview estimated 150 input tokens.
  The live local endpoint `http://127.0.0.1:11313/v1`, model
  `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL`, returned the operation, configured source
  name, and sum 42. It also added `Server: not specified`; attribution quality is
  not guaranteed. Viewport and document width both measured 375px.
- Review fixes cover recoverable history capacity without replay, endpoint privacy,
  leaked concurrency reservations on DB failure, credential conflicts/escaping,
  deterministic hashing, and retained evidence after connection deletion. Regressions
  failed before fixes; full checks/browser tests passed afterward. Follow-up review
  left only nonblocking suggestions.

Remaining review tradeoffs: corrupted durable JSON fails closed rather than
fabricating action outcomes; restore/repair is required. Generic errors keep
uncertainty guidance and avoid logging raw secret-bearing upstream exceptions;
structured redacted diagnostics remain future work. Unsaved connection-form edits
can reset on a separately saved tool toggle, as documented above.

## Current OAuth verification

The bounded DCR/PKCE profile is implemented and verified, including manual
production-app authorization, explicit execution/attachment and live-model evidence.
Current full checks pass 558 tests across 63 files, build, and 44 browser cases
per engine (132 total). See [OAuth boundaries and evidence](mcp-oauth.md); the
counts above describe the original explicit-MCP milestone, not the current suite.
Third-party interoperability and automatic tool loops remain unverified/unfinished.
