# Explicit web search and source context

This guide describes bounded Parallel Search and Brave LLM Context through the
authenticated application API. Separately consented Parallel URL extraction is
now implemented; see [URL reading and its trust boundary](url-reading.md).
Neither feature is an automatic model tool or completion of Stage 5.

## Operator setup

Configure either or both backend-only environment variables:

- `PARALLEL_API_KEY`: Parallel Search at `https://api.parallel.ai/v1/search`.
- `BRAVE_SEARCH_API_KEY`: Brave LLM Context at
  `https://api.search.brave.com/res/v1/llm/context`.
- `SEARCH_RETENTION_CONFIRMED=true`: explicitly confirm that your provider plans
  and agreements permit storing result metadata/excerpts in conversations,
  snapshots, exports, and backups. Without this confirmation, neither adapter
  is enabled even when keys are present. This flag is an operator attestation,
  not a license or a legal determination. Brave's standard API terms restrict
  nontransient result storage; obtain appropriate rights before enabling it.

Keys are never returned by capability discovery, included in model context, or
exported. Only the explicit query goes to the selected search service; chat
messages, instructions, and model credentials are not sent to it. Selected
excerpts subsequently go to the chat's configured model provider.

`SEARCH_PARALLEL_URL` and `SEARCH_BRAVE_URL` are trusted operator endpoint
overrides for protocol fixtures or deliberate gateways. They are not user inputs
or arbitrary-URL fetching permissions. Treat them like credential destinations:
only configure endpoints you trust. Redirects are rejected. No source URL is
fetched automatically, and the adapters never fall back to each other.

## User workflow

1. Open **Web search and sources** from the chat sidebar.
2. Choose Parallel or Brave, enter a query, and explicitly click **Search web**.
   Parallel is the recommended default. Searching does not change the chat.
3. Inspect titles, URLs, timestamps, excerpts, and shortening/omission notices.
   These are search excerpts, not evidence that full pages were read.
4. Choose sources and explicitly approve storing/sharing the selected excerpts.
   **Use selected sources** replaces this conversation's active web context.
5. Send normally. The selected evidence is included as untrusted **user-level**
   data, not privileged instructions. It counts toward estimated input tokens.
6. Inspect **Web sources used for last response** or the context preview.
   **Remove web context** stops its inclusion in future requests; it does not
   erase earlier assistant messages or the latest run's frozen source snapshot.

Searching during generation is allowed; attaching/removing sources while a run
is active is rejected. Saving refreshes the revision after a run finishes, but
refuses to overwrite a changed source selection from another client. Search
previews remain private to their account, are temporary, and cannot be imported
as authority to attach arbitrary client-supplied excerpts.

Cancellation can stop the client request; it cannot guarantee a provider did not
already receive or bill it. Neither cancellation nor a provider error attaches
sources. For an uncertain source-save result, reload the saved state rather than
blindly retrying. Preview receipts expire after five minutes or restart and can
be evicted sooner under capacity pressure; rerun the search if one expires.

## Application API and limits

All endpoints are under `/api/v1/chat` and require an ordinary authenticated
account; cookie writes require CSRF. Temporary-password sessions cannot use them.

- `GET /web-search`: enabled-provider booleans only.
- `POST /web-search`: `{provider: "parallel" | "brave", query}`. Returns a
  normalized private preview with an ID, query, provider, timestamp, bounded
  sources, and partial-result metadata. It does not modify a conversation.
- `POST /conversations/:id/web-sources`: `{revision, selection}` where selection
  is `{searchId, sourceIds}` or `null` to remove active source context. Requires
  ownership, a matching revision, no active run, and an unexpired own receipt.

Queries: 200 characters. Results: at most five sources, 300-character titles,
1,800-character excerpts each. Upstream response: 256 KB; timeout: 20 seconds.
HTTP(S) result URLs only, with credential-bearing/unsafe URLs rejected and
normalized duplicates removed. Search concurrency: four globally, one per
account; per-account rate: 20/minute. Receipt storage: bounded to 200 globally.
External errors are redacted; no raw provider bodies or credentials are exposed.

Attached sources and the latest run's selected evidence are persisted in the
conversation snapshot, survive restart, and round-trip through existing JSON
exports/text backups. Unselected search previews are not exported. Old runs are
not a durable tool-execution ledger: the existing chat representation retains
only its latest run metadata. Source IDs carry no permission by themselves.

## Original search milestone verification and limits

- `pnpm check`: **145 unit/integration tests** across 23 files, plus formatting,
  lint, and all three TypeScript projects.
- `pnpm test:e2e`: **25 Chromium tests**, including separate-origin authentication,
  both provider adapters against deterministic HTTP fixtures, preview before
  consent, attachment, model-boundary evidence, source inspection, empty/error
  responses, and removal without injecting evidence into the next request.
- Provider tests cover request signatures, credential isolation, explicit provider
  selection, malformed/oversized data, URL filtering/deduplication, truncation,
  rate/concurrency bounds, cancellation, and private expiring receipts.
- API/SQLite tests cover authentication/CSRF, account isolation, receipt validation,
  stale revisions, context-budget accounting and atomic overflow rejection,
  user-level evidence, frozen run context, persistence, and backup round-trips.
- Review found a stale revision after searching while a response streamed. A
  held-response browser regression failed with the expected 409 before the fix
  and passed afterward. Full checks and the browser suite were then rerun.
- Manual Chrome at **375 px** exercised both fixture providers, selected Brave
  evidence, and sent it to the real local model at `127.0.0.1:11313/v1`, model
  `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL`. It answered that the orbital period was
  365 days, named Brave, and linked the supplied fixture URL. The recorded source
  panel showed the correct query/excerpt; document and viewport widths were both
  375 px. This proves fixture-to-local-model integration, **not live web search**.

No direct Parallel/Brave credentials were available for authenticated live-provider
validation. That gate remains pending. Later slices added [source attribution](citations.md),
[explicit HTTP MCP](mcp.md), and [Parallel URL extraction](url-reading.md).
Automatic tool loops, shared execution/approval infrastructure, per-user search
connections and MCP OAuth remain outstanding; see [remaining work](remaining-roadmap.md).

Review triage: retain post-search session revalidation because initial middleware
already authorizes the outbound call and the second check prevents disclosure
after revocation. Retain uncertain-save reload guidance because aborting a client
request does not guarantee rollback. Defer the non-JSON-success error-message
polish. Retain bounded global receipt eviction: fixed TTL makes insertion order
also expiry order; one rate-limited account cannot fill 200 live receipts in five
minutes, though multiple accounts can cause earlier eviction as documented.
