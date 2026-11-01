# Explicit Parallel URL reading

URL reading is separate from Parallel Search and Brave LLM Context. It is an
explicit, authenticated action, not an automatic model tool or local HTML parser.
Only public HTTP(S) text pages on ports 80/443 are supported. JavaScript,
authenticated pages, browser cookies, embedded resources, and local/private URLs
are not supported. The existing upload flow handles supported local files.

## Enable deliberately

Set backend-only `PARALLEL_API_KEY`, `SEARCH_RETENTION_CONFIRMED=true`, and
`EXTRACTION_EGRESS_CONFIRMED=true`. Missing any of these disables URL reading;
Brave credentials alone never enable it. Search remains independently available.

`EXTRACTION_EGRESS_CONFIRMED` acknowledges the extraction processor's independent
network privileges and destination policy. The default endpoint is
`https://api.parallel.ai/v1/extract`. `EXTRACT_PARALLEL_URL` is a trusted operator
credential destination, not a user-controlled URL. A local gateway with private
network access **must enforce equivalent destination restrictions or have isolated
egress**. Do not enable this flag merely because a gateway is reachable.

Storage confirmation has the same provider-plan/retention meaning as
[web search](web-search.md). Neither flag supplies legal rights or an upstream
security guarantee. Provider keys never enter source metadata, model context,
exports, or browser responses.

## Consent and provenance

1. Open **Web search and sources**, enter **Public URL**, and click **Read URL**.
   This initiates a header-only GET from BetterChat and sends the approved final
   URL to Parallel. Do not submit private/signed URLs or URLs containing secrets.
2. Inspect **URL reading preview**. Reading alone does not alter model context.
3. Select excerpts, check **Store selected excerpts and send them to this chat’s
   model**, and click **Use selected sources**. This replaces active web context.
4. Send normally. Excerpts are untrusted user-level source data, count toward the
   context budget, and use the existing local source anchors and answer inspector.
5. Removing active context stops future inclusion; previously recorded answers
   retain frozen evidence. Selection and provenance survive reload, restart, and
   bounded backups. Import does not repeat URL checks or remote extraction.

The optional `WebContext.extraction` object contains canonical `requestedUrl` and
`checkedUrls` (initial URL followed by observed redirects). Legacy search contexts
omit it entirely. `searchedAt` retains its existing wire name but records preview
creation time; it is **not** a publication date or proof of freshness. Provider,
requested URL, checked chain, actual returned source URL/title, excerpt, and
shortening notice remain inspectable. Evidence is rendered as text, never HTML,
remote images, scripts, or iframes.

## Security boundary—not an end-to-end provider guarantee

BetterChat rejects explicitly prohibited destinations and destinations resolving
to prohibited addresses during its checks. Every BetterChat page-check connection
is pinned to one approved public address; each redirect is checked independently.

Parallel independently resolves, redirects, and may return cached content. Its
fetch path, cache, and destination restrictions are outside BetterChat's
enforcement. A matching response URL does not prove where it fetched content,
and a successful preflight cannot eliminate provider-side DNS rebinding or
changed redirects. The UI and model framing state this limitation. Operator egress
confirmation is required rather than silently inheriting the privileges of a
configured provider endpoint.

Public-unicast classification assumes ordinary routing. Public-address services
may still be sensitive; enforce deployment-specific destination exclusions and
public-only egress outside the process where stronger isolation is required.

### BetterChat's header-only checks

- WHATWG normalization, 2,000-character URL limit, HTTP(S), no userinfo, ports
  80/443 only. Fragments are stripped. Local/special hostnames and single-label
  names are rejected before DNS. Alternate numeric IPv4 forms are normalized
  before classification.
- Scoped cancellable A/AAAA resolution; any prohibited returned address rejects
  the entire destination. At most 16 answers. Genuine absent families are allowed;
  lookup failures/timeouts fail closed. IP literals skip DNS but not classification.
- Node `net.isIP`/`BlockList` reject IPv4 private, loopback, link-local/metadata,
  shared, documentation, benchmarking, multicast/reserved and Azure wire-server
  addresses. IPv6 must lie in global `2000::/3` and outside special-purpose,
  documentation, 6to4 and former 6bone allocations. Mapped, NAT64, ULA, link-local,
  unspecified/loopback and multicast addresses are excluded.
- Native HTTP(S) uses pinned lookup, no shared agent, no secondary family lookup,
  original Host/SNI and normal certificate validation. No browser cookies, provider
  keys, Authorization, Referer, proxy environment handling, or retained sessions.
- Three redirects maximum; loops, prohibited next hops, missing Location and
  HTTPS-to-HTTP downgrades fail. No JavaScript/meta-refresh execution.
- Five-second hop deadlines cover DNS/TCP/TLS/headers; 20 seconds overall, with
  caller cancellation. Headers are capped at 16 KiB. Final responses must be 2xx,
  HTML/XHTML/plain text, and identity encoded. Declared bodies above 256 KiB are
  rejected. Connections are destroyed immediately at headers: **no document body
  is buffered, parsed, decompressed, or passed to Parallel**. Unknown body lengths
  do not turn this into an unbounded download.

### Extraction adapter and shared bounds

`POST /api/v1/chat/web/extract` accepts strictly `{url}`. Authentication, ordinary
account status, CSRF/origin rules, and post-operation session validation match
search. Capabilities are returned by `GET /api/v1/chat/web-search`.

Only the checked final URL goes to Parallel `/v1/extract`, with full content off,
1,800 total excerpt characters requested, a 10-second upstream fetch-policy
timeout and old-cache fallback disabled. This does not force a fresh fetch.
Provider HTTP redirects are rejected. The entire operation has a 30-second
abort signal and the provider JSON response is limited to 256,000 bytes. Empty,
malformed, duplicate, partial-error, or unexpected-URL results fail closed;
there is no Brave or local-content fallback. One returned source is accepted,
clipped to existing 300-character title / 1,800-character excerpt limits.

Search and extraction share four active operations globally, one per account,
20 starts/account/minute, 1,000 tracked rate identities and 200 private preview
receipts. Receipts expire after five minutes/restart and may be evicted earlier.
Selection accepts only an owned receipt and its source IDs; callers cannot supply
arbitrary source text. Active-run/stale-revision guards and atomic context-budget
checks are unchanged. Cancellation cannot undo provider receipt/billing; reload
an uncertain save instead of assuming rollback.

## Verification

- Boundary tests cover normalized prohibited IPv4/IPv6, mixed DNS, rebinding,
  redirects/loops/downgrades, literal addresses, deadlines/cancellation, excessive
  headers/declared size, unsupported compression, and native socket cleanup.
  Real HTTP and HTTPS fixtures exercise the parser and TLS handshake. Fixture CA
  trust is scoped to test transport; TLS validation is never disabled. Checked-in
  TLS key/certificate files are development-only test material.
- Protocol tests cover the exact V1 request signature, public preflight ordering,
  no credential forwarding, bounds/errors/no fallback, shared admission, owned
  receipts and cancellation. HTTP/SQLite tests cover consent, persistence,
  provider-bound context and extraction metadata in backup round trips.
- Browser coverage exercises a 375px preview, no automatic attachment, consent,
  draft preservation, reload, unique fixture evidence reaching the model endpoint,
  removal and frozen answer inspection. The browser fixture injects a code-only
  checker accepting exactly `https://example.com/`; production startup does not
  expose an environment/private-address bypass. Boundary tests independently
  exercise actual DNS-policy and transport behavior.
- A real public check of `https://example.com/#section` returned canonical
  `https://example.com/`; the metadata URL `http://169.254.169.254/latest/meta-data/`
  was rejected with 400. The official live OpenAPI `FetchPolicy` schema was
  inspected to confirm request field semantics.

### Final slice evidence

- `pnpm check`: **492 tests across 54 files**, formatting, ESLint and all three
  TypeScript projects passed. `pnpm build` passed. Sequential Chromium, Firefox
  and WebKit suites each passed **43 cases (129 total)**. Logs are
  `/tmp/betterchat-url-final-check.log`, `/tmp/betterchat-url-final-build.log`
  and `/tmp/betterchat-url-final-e2e-{chromium,firefox,webkit}.log`.
- Manual Chrome at 375px used the production checker (not the browser-test
  injected checker): metadata URL rejected, public `example.com/#section`
  normalized and checked, preview unattached before consent, selected context
  and composer draft retained across reload. Document and viewport width were
  both 375px.
- The actual local `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL` at
  `127.0.0.1:11313/v1` answered
  `URL_OK Budget: 91 [label:#source-web-1] Code: URL_ORCHID` using the protocol
  fixture excerpt. Neither value was supplied in the user prompt. Its malformed
  inline citation was plain text; the independent frozen answer inspector showed
  the correct source, canonical requested/checked URL and complete excerpt after
  active context was removed. An initial 512-token attempt truncated the code;
  a conversation override with 2,048 output tokens produced the complete answer.
- Review found only suggestions. Serialized-URL length validation and readable
  extraction API errors were fixed after reproducing two failing regressions.
  The original search empty-result wording regression was also fixed; the final
  full suites above include all fixes. No follow-up review was needed for these
  small fixes.
- Declined unrelated startup bind-error/stream-drain changes: bootstrap was moved
  without changing those pre-existing behaviors, and streaming drain remains an
  explicit release gate. Deferred test-only diagnostic polish around assertions
  inside injected transport: positive transport/TLS tests still fail on option
  regressions. The carried-over history request-counter suggestion is outside
  this slice; polling for equality alone would not prove absence of later requests.

Direct paid Parallel/Brave credentials are absent in the execution environment:
fixtures are **not** authenticated live-provider or real-page extraction proof.
