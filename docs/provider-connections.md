# Saved provider connections

The authenticated chat API now supports multiple saved OpenAI-compatible connections independently of the environment-configured development provider. The workspace Connections dialog supports creating, editing, testing discovery, and deleting connections. A per-chat Connection selector routes sends, edits, and retries; selected provider/model IDs restore from saved runs. Deleted connections remain explicitly unavailable rather than silently routing to a different provider.

## API

All routes use the existing account cookie + CSRF token or bearer session. Paths are under `/api/v1/chat`:

- `GET /providers`: list visible connections; never returns API keys or custom header values. Members do not receive connection addresses.
- `POST /providers`: create `{name, scope, baseURL, model, apiKey?, headers?, modelOverrides?}`. Scope is `shared` or `personal`.
- `POST /providers/:id`: update a visible, manageable connection. Omitted credentials retain existing values; `apiKey: ""` and `headers: {}` explicitly clear them.
- `DELETE /providers/:id`: delete a manageable connection.
- `GET /models?providerId=…`: authorized endpoint discovery and optional exact-ID models.dev enrichment, cached for one minute per connection.
- Chat commands accept `providerId` and optional `model`; the run retains both. Omitting `model` uses the project's model default when present, otherwise the selected connection's default. Omitting `providerId` uses the legacy environment-configured provider, if present.

Only the instance owner can configure endpoints in this slice, including private personal connections. Members may use shared connections, but cannot configure arbitrary server-side endpoints until a member egress policy is implemented. Private connections are hidden from other accounts. Shared connections are intentionally usable by all authenticated, active accounts. Local/private-network endpoints are permitted for trusted owner configuration. Base URLs cannot contain embedded credentials, query strings, or fragments. Transport, authorization, and cookie headers cannot be overridden through custom headers; use the API-key field for bearer authorization. Requests do not follow redirects.

There is a limit of 32 connections per creator. HTTP request bodies are capped at 40 KB, including connection JSON; this aggregate cap applies even when individual field lengths are valid. An embedding application that omits the provider service lists no connections and rejects mutations as unavailable; the production entrypoint always supplies it.

## Encryption and backups

API keys and custom headers are encrypted with AES-256-GCM and a random nonce. Associated data binds ciphertext to its connection ID. The 32-byte deployment key is created at `DATA_DIR/encryption.key` with mode `0600`. Never publish, commit, or place this file in a web-served directory.

Back up **both the database and encryption.key**. Encryption protects database-only copies; it does not protect against an attacker with access to the entire persistent volume or server process. A missing key with existing connection records prevents startup rather than silently replacing the key. Restoring the wrong key causes credential use to fail closed. Listing and deleting connections do not decrypt credentials, so a damaged record cannot hide healthy records or prevent deleting it. Restore the original key, delete/recreate the connection, or replace both credential fields explicitly. Automated key rotation is not implemented.

## Verification

- Service tests cover encrypted persistence/reopen, secret redaction, private-account isolation, shared use versus management permissions, secret retention/clearing, invalid addresses/headers, missing keys, authenticated ciphertext, and deleting a corrupt credential record without breaking healthy connections.
- Route tests cover authentication, cookie CSRF, unauthorized discovery/selection, deletion, and forwarding the account/provider/model context into generation.
- Full checks: 95 tests across 14 files; 17 Chromium tests passed. The saved-connection browser flow covers create, redacted edit/credential retention, malformed-header errors, authenticated discovery, generation, reload restoration, mobile deletion, and draft preservation while switching away from a removed connection.
- Manual Chrome UI exercise reopened the persisted local connection, restored its provider/model selectors and completed transcript, and tested discovery through the Connections dialog. It reported five model IDs and available metadata. At a 375px viewport the document remained 375px wide and the dialog was 337px wide; visual evidence is `.playwright-mcp/provider-connections-mobile.png`.
- Review triage: the claimed remaining bootstrap race was refuted against Playwright 1.64.1's installed scheduler (`lib/runner/index.js`, lines 2409–2426), which explicitly groups `default` and `serial` suites sequentially. The two account tests opt out of project-wide parallelism with `mode: 'default'`. Aggregate request-size limits remain deliberate and documented above.
- Live Playwright browser-side API exercise used the existing signed-in account against a production build with **no environment provider configured**. Created a private connection to `http://127.0.0.1:11313/v1`, discovered five endpoint model IDs, and received `metadataStatus: available` from models.dev enrichment. Submitted a new conversation using `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL`. HTTP 200 snapshot showed `status: completed`, `finishReason: stop`, the saved provider ID, and assistant text `saved provider validation passed` (with a leading newline). No secrets appeared in the connection response.

## Remaining

Exact-model capability declarations/overrides are implemented; see [model capabilities](model-capabilities.md) for current verification and limits. Favorites/recents and generation controls are also implemented (`model-picker.md`, `context.md`). Member endpoint policy, generation-based connection diagnostics beyond discovery, model vision, and automatic-tool policy remain unfinished. The rest of `PLAN.md` is not complete.
