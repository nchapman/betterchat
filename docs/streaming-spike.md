# Streaming compatibility spike

This is a deliberately gated, single-operator development slice—not the account system or production chat implementation.

## What it proves

```text
assistant-ui external-store runtime
              |
app-owned message + command + snapshot contracts
              |
Hono command endpoints + authenticated snapshot SSE
              |
server-owned generation service
              |
AI SDK streamText + OpenAI-compatible Chat Completions provider
```

- Send and stream text through the actual AI SDK/provider adapter.
- Stop a generation at the provider boundary while retaining partial text.
- Edit only the last user message and replace its answer, with no branches or regenerate controls.
- Preserve the previous answer until replacement text arrives. Retained old answers are visibly marked and excluded from subsequent model context.
- Retry failed generations without duplicating the user message.
- Use request IDs to safely repeat a submission whose HTTP response was lost.
- Restore drafts on confirmed server rejection. An ambiguous submission keeps its payload in a separate retry panel instead of inviting a duplicate send.
- Disconnect/reload and reconnect to authoritative server state without cancelling or repeating generation.
- Send authenticated commands and consume streamed responses from a separately hosted frontend using explicit CORS configuration.

The browser uses `useExternalStoreRuntime`, not the AI SDK's client-owned message transport. This is a deliberate seam: assistant-ui supplies the chat primitives/composer, while our API owns message state, run state, idempotency, and cancellation. The AI SDK is used on the server. The installed `@assistant-ui/ai-sdk` adapter is not needed for this approach and remains an option for later evaluation.

## Run against a real provider

Configure `.env` alongside the existing server settings:

```dotenv
CHAT_SPIKE_ENABLED=true
CHAT_SPIKE_TOKEN=<generate-a-random-token-of-at-least-32-characters>
CHAT_SPIKE_PROVIDER_URL=http://127.0.0.1:1234/v1
CHAT_SPIKE_MODEL=your-model-id
# Optional for endpoints that do not require a key:
CHAT_SPIKE_API_KEY=your-provider-key
```

Generate an access token using `mise exec -- node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` and use the output in `CHAT_SPIKE_TOKEN`. The access token permits all spike operations on this instance. It is **not** the provider API key and does not represent an individual account.

Run `pnpm dev`, connect to your server, and enter the spike access token into **Streaming spike**. Use HTTPS for non-local access. Plain HTTP is explicitly warned about; it is intended only for trusted local testing.

The provider URL is the trusted operator-configured API base, including `/v1` where required. It is never accepted from a chat request. Provider keys remain server-side, SDK automatic retries are disabled, redirects are rejected, and raw provider errors are not exposed to the browser or logged by the SDK's default error handler.

For a separately hosted frontend, set `ALLOWED_ORIGINS` on the backend to that frontend's exact origin. The token is held in memory only; reload requires entering it again. The tab's conversation ID is saved in session storage, namespaced by backend URL and instance identity. Switching servers unmounts the chat and discards its token.

## Local validation and model metadata

The live local OpenAI-compatible path was exercised against `lleme` at `http://127.0.0.1:11313/v1` with model `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL`. The `/v1/models` listing and a chat completion were checked directly, then the same model and a prompt were sent through BetterChat's browser UI and the Hono/AI SDK streaming route. The UI displayed the expected completion. The authenticated durable API was also exercised in Chrome against the same local model; after a server process restart, the authenticated snapshot endpoint returned the completed conversation from SQLite.

The account workspace now discovers models from the configured endpoint's `/models` route and accepts manual IDs. `GET /api/v1/chat/models` is session-authenticated. The server optionally fetches `https://models.dev/api.json` to enrich an unambiguous exact model-ID match with a readable name and context limit. Metadata is advisory, not proof of endpoint capabilities. Unknown GGUF models remain selectable; catalog-only IDs are never added to the served-model list. Requests reject redirects, have five-second deadlines and byte limits, and are coalesced/cached for one minute. Provider credentials are attached only to the configured provider, never models.dev. Set `MODELS_DEV_ENABLED=false` to disable this public metadata request (no prompts are sent).

Live validation of the implemented catalog returned HTTP 200, five locally served IDs, and `metadataStatus: available`. The exact `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL` ID had no matching metadata, so the workspace correctly showed unknown capabilities/context. A prompt submitted through that selector completed against the local model; it repeated an earlier answer rather than obeying the requested exact phrase, so this proves transport/selection, not model instruction-following quality. The HTTP fixture separately verifies switching to a second model and restoring that selection after reload.

Model IDs are recorded on runs when explicitly selected. A blank selection uses the configured server default; discovery/metadata failures do not block sending. The suggestions list displays at most 200 models; manual entry remains available. Multiple connections, credential encryption, capability overrides, favorites, defaults, and richer generation controls remain unfinished.

## Run without a provider or API charges

In a separate terminal:

```sh
pnpm spike:fixture
```

Use these **test-only** `.env` values:

```dotenv
CHAT_SPIKE_ENABLED=true
CHAT_SPIKE_TOKEN=test-access-token-with-at-least-32-characters
CHAT_SPIKE_PROVIDER_URL=http://127.0.0.1:4175/v1
CHAT_SPIKE_MODEL=fixture-model
CHAT_SPIKE_API_KEY=fixture-provider-key
```

Then run `pnpm dev`. The fixture returns `Fixture: <your message> — done.` It implements a real HTTP Chat Completions streaming boundary; the application's provider adapter is not mocked. The fixture's loopback-only control endpoints are test infrastructure and are not mounted by the application.

Automated tests start and stop their own fixtures. `pnpm test:e2e` tests the built frontend on port 4173 against a separately hosted, spike-enabled backend on port 4174, with the provider fixture on port 4175.

## API contract

All `/api/v1/spike/*` endpoints require `Authorization: Bearer <CHAT_SPIKE_TOKEN>`. Cookies are neither used nor forwarded. The public `/api/v1/info` endpoint advertises whether the spike is enabled without revealing its configuration.

| Endpoint                                 | Behavior                                                                       |
| ---------------------------------------- | ------------------------------------------------------------------------------ |
| `POST /spike/conversations`              | Create an ephemeral conversation                                               |
| `GET /spike/conversations/:id`           | Read the current authoritative snapshot                                        |
| `POST /spike/conversations/:id/commands` | Submit `send`, `edit`, or `retry` with a UUID request ID and expected revision |
| `POST /spike/conversations/:id/stop`     | Cancel a specific run ID; safe to repeat                                       |
| `GET /spike/conversations/:id/events`    | Stream JSON snapshot events until the observed run ends                        |

Paths in the table are relative to `/api/v1`.

The service consumes the provider stream independently of any HTTP subscriber. Observers get current snapshots, not an unbounded replay log. Reconnecting recovers the current text and run status; it does not promise replay of every historical token event. Slow observers skip intermediate revisions and receive current state. Disconnection never means Stop.

## Account-owned durable chat API (early slice)

Provider configuration also enables `/api/v1/chat/*`, an account-authenticated API separate from the operator-token `/api/v1/spike/*` endpoints. Signed-in accounts use this API for the browser chat and history UI; provider credentials never enter the browser.

| Endpoint                                | Behavior                                                           |
| --------------------------------------- | ------------------------------------------------------------------ |
| `GET /chat/conversations`               | List account-owned conversations                                   |
| `POST /chat/conversations`              | Create a SQLite-backed conversation for the signed-in account      |
| `GET /chat/conversations/:id`           | Read the authoritative snapshot; conversation IDs are owner-scoped |
| `DELETE /chat/conversations/:id`        | Delete an owned, inactive conversation and its idempotency records |
| `POST /chat/conversations/:id/commands` | Submit an idempotent `send`, `edit`, or `retry` command            |
| `POST /chat/conversations/:id/stop`     | Stop the current run                                               |
| `GET /chat/conversations/:id/events`    | Observe versioned snapshots over SSE                               |

Paths are relative to `/api/v1`. Same-origin cookie writes require the account CSRF header; bearer sessions support remote frontends. Snapshots and request IDs persist in SQLite, writes are checkpointed in bounded batches after first output, and a restarted server marks interrupted runs failed while retaining the transcript. A damaged row is skipped during recovery so it does not prevent the server from starting. Per-account generation concurrency and global capacity are bounded.

The account chat UI supports creating, selecting, deleting inactive conversations, sending, editing the latest message, retrying failures, stopping, and reconnecting. It does not yet offer conversation rename/pin/archive, provider/model management, or complete production abuse controls. The operator-token `/spike` remains an in-memory, single-operator development feature; only those spike conversations and idempotency records are lost on restart.

## Explicit limits

- Text only; no system prompt UI, custom provider headers, reasoning display, Markdown renderer, files, tools, search, or MCP in this slice.
- One operator-configured provider connection; account chat supports discovered/manual model IDs. No multi-provider management UI.
- No accounts, per-user authorization, token rotation UI, or production abuse controls on `/api/v1/spike/*`. One operator token grants access to all spike conversations. Keep this development feature off on public deployments.
- **Spike conversation state is in memory, not SQLite.** A server restart loses spike conversations, runs, and request deduplication history. The separate `/api/v1/chat/*` API persists account-owned snapshots and command idempotency.
- A client disconnect can recover while the process remains alive. A process restart cannot recover an in-progress generation. Use **New chat** when the old ID is gone; do not silently replay a potentially accepted request.
- New chat asks for confirmation because there is no history browser. An existing run can continue when you leave it.
- Spike limits: 20 in-memory conversations per process, two simultaneous provider requests, 40 visible messages and 100 commands per conversation, 8,000 input characters per message, 2,048 requested output tokens, 32,000 output characters, and a 120-second generation deadline. Durable account conversations are limited to 20 per account and can be deleted through the API when inactive.
- Idle spike conversations older than one hour are eligible for cleanup when creating a new conversation. The process-wide spike limit can require a restart during extensive testing.
- The spike remains gated and should not be exposed publicly. Production requires model/provider management, richer message parts and context budgeting, member administration, password management, and completing deployment/security controls.

## Verification status

Automated checks cover real HTTP fixture streaming, completion, empty/incomplete output, error redaction, editing, stale revisions, concurrent submissions, idempotency, Stop, observer disconnect, CORS, authorization, and storage bounds. Browser coverage includes remote commands/streams, reload recovery, ambiguous submissions, rejected-draft restoration, missing-conversation recovery, and lazy-chunk failure isolation.

**Verified locally:** the `lleme` model and server above via direct OpenAI-compatible HTTP, the operator spike browser UI, and the authenticated durable-chat API including a process-restart readback. The account-owned chat UI has also been manually exercised against the same local model. This verifies one local model/protocol path, not provider performance or all compatible servers.

**Not yet verified:** a live hosted provider, real-provider performance, Parallel/Brave, HTTP MCP, or MCP OAuth. Stage 0 remains open; do not interpret deterministic protocol tests as a guarantee of every provider's behavior.

Review follow-up: confirmed fixes include preserving ambiguous-submission text after a rejected retry, unique held-stream prompts across test retries, and deliberately invalid real-provider token placeholders. Browser tests use Playwright's explicit `mode: 'default'` to group this file sequentially despite project-level `fullyParallel`; the follow-up claim that this inherits parallel mode was checked against the installed runner and rejected. The optional chunk intentionally offers a full reload on import failure, rather than pretending that remounting a cached rejected React lazy import retries it.

Restart recovery uses an explicit New chat action rather than silently clearing the transcript. Optional chat loading is contained by an error boundary. HTTP transport warns before collecting a token. Stop failures deliberately report that cancellation is unconfirmed and direct the user to reconnect; more detailed auth/session diagnostics belong with the account implementation.
