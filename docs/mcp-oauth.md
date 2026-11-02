# Per-user MCP OAuth

This bounded slice is implemented and verified with realistic SDK fixtures, not
third-party provider interoperability or full release acceptance. The
existing [explicit HTTP MCP](mcp.md) execution and approval boundary remains in
force. OAuth authorization must never imply permission to invoke an operation or
attach its result to model context.

## Supported profile

Owner-managed personal/shared Streamable HTTP connections may use either the
existing encrypted header credential or per-user OAuth. Each member authorizes
their own account on a shared OAuth connection. Resource-server URL, exact issuer,
and scopes are deliberate owner configuration, not values supplied by model
output or an untrusted discovered tool.

The initial supported OAuth profile uses protected-resource discovery,
authorization-server metadata, dynamic client registration, authorization code
with PKCE S256, resource indicators, expiring tokens, refresh and disconnect.
Issuer identity includes its path. Authorization/token/registration/revocation
endpoints must share the configured issuer's origin. HTTPS is required except
for deliberately configured loopback HTTP fixtures. Unsupported providers must
fail explicitly rather than silently relaxing endpoint or credential policy.

## Session-preserving browser flow

Remote-backend bearer sessions live only in the initiating app's memory. A full
page navigation to an authorization server would discard that session, so the
implemented flow retains the parent and uses an authorization popup. It does not add
bearer persistence to localStorage or sessionStorage.

A locally initiated popup receives only bounded, short-lived non-secret pending
transaction metadata. A dedicated callback captures and removes authorization
parameters before normal app startup. It must reject unsolicited, mismatched or
expired callbacks; codes are never routed using mutable backend preferences.
An exact-state, per-transaction channel/nonce binds callback messages to the
initiating app's retained client and connection. The parent completes the flow
through its authenticated backend API. No token is exchanged in the browser.

The backend binds pending state to the exact initiating session credential's
hash, account, connection/configuration generation, grant version and redirect
URI. Another session—even for the same BetterChat account—cannot complete or burn
that state. Valid state is claimed once before exchange. Logout, account disable,
connection changes/deletion, disconnect and refresh races must not resurrect a
stale grant. Restart invalidates pending flows rather than resuming them.

## Credential boundary

Tokens and client information are encrypted with account/connection-bound AAD.
Public configuration, status, conversations, evidence, backups and logs must not
expose tokens. Bearer tokens go only to their intended MCP resource endpoint;
issuer requests use the corresponding registered OAuth client, not another
connection's credentials. Discovery redirects and unexpected endpoint origins
are rejected with bounded response/time limits.

Disconnect first removes local authority and invalidates pending work. Remote
revocation is best-effort and cannot guarantee a provider has erased a token.
Expired grants may refresh before a new explicit operation, but a failed action
or 401 must never automatically replay a potentially side-effecting operation.

## Recovery and operational bounds

Account security transitions revoke sessions and atomically delete OAuth grants,
including disable/re-enable, password reset/change, and owner recovery. Reauthorization
is required; re-enabling an account cannot resurrect a refresh token. Invalid token
boundaries are rejected at both token ingestion paths.

Transient refresh failures and cancellation retain the grant for explicit retry;
terminal OAuth errors (`invalid_grant` / `invalid_client`) remove it. If the first
refresh caller cancels, both current waiters can fail; retry explicitly. Starting
reauthorization deliberately replaces the old grant: denial leaves the connection
unauthorized. Corrupt status fails closed with 500; disconnect can clear it.

Accurate server and browser clocks are required for absolute flow expiry; relative-TTL handling
is deferred. OAuth work is bounded to four concurrent operations globally and
200 pending flows, with explicit capacity failure rather than a queue. Configured
issuer/scope metadata is intentionally visible to authorized members: they visit
that issuer during authorization; it is not a credential.

Behind TLS termination, configure explicit `ALLOWED_ORIGINS`. The Host-based
fallback derives an HTTP app origin from the backend socket and does not trust
forwarded headers. This remains a deployment requirement, not a new forwarded-header
trust policy; session binding and CSRF still apply. See [TLS acceptance](tls-proxy.md).

## Verification status

- Current full `pnpm check`: **558 tests across 63 files**, with production build
  passing (`/tmp/betterchat-oauth-final-check.log`). Sequential Chromium, Firefox and
  WebKit: **44 cases each, 132 total**, recorded in
  `/tmp/betterchat-oauth-e2e-{chromium,firefox,webkit}.log`.
- Cookie and remote in-memory bearer flows, discovery/registration, PKCE,
  callback/session binding, refresh/revocation, races, encryption and cross-server
  isolation are covered by service/API/browser fixtures. Token storage/redaction
  service tests are authoritative; searching a model log for the literal
  `access_token` is not proof of secret isolation.
- Manual Playwright Chrome at **375×900**, using the production app on localhost:3000
  and the real OAuth SDK fixture on port 4191, authorized via popup, discovered,
  toggled `oauth_identity`, explicitly approved execution and attached its result.
  Sending to the live endpoint on port 11313 with exact model
  `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL` returned
  `label budget: 149, code: OAUTH_IRIS`, with **Sources (1)**. Disconnect resolved
  to unauthorized status and disabled discovery. Remote-memory bearer behavior
  is browser-suite evidence, not an additional manual claim.
- Initial manual fixture port 4190 failed because Node fetch rejects that WHATWG
  bad port (Sieve), although curl metadata succeeded. Switching to 4191 required
  no security relaxation. Under COOP the callback can remain a blank/terminal tab
  after opener references are severed; the parent flow still works. Universal
  popup auto-close is not claimed.
- Security review found and fixed disable/re-enable refresh resurrection. Review
  also fixed abort-induced grant deletion; follow-up broader transient-failure
  handling added three RED regressions and terminal-error tests, with **36 focused
  tests passing**. There was no third review. Denial/scope-error/catalog-reset UI
  recovery is fixed and browser tool-toggle coverage passes.

Third-party OAuth interoperability remains unverified outside this bounded DCR,
same-origin-endpoint profile. Pre-existing server start-bind error handling is
out of scope for this slice. A nonblocking hidden-issuer-header UI suggestion
remains a follow-up, not a claimed fix. Automatic tool loops, shared built-in/MCP
execution and broader runtime policies remain unfinished; see the
[remaining roadmap](remaining-roadmap.md).
