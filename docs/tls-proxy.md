# TLS reverse-proxy acceptance scope

Run `pnpm exec vitest run src/server/tls-proxy.test.ts`.

This integrated test terminates real HTTPS with the existing public-url certificate/key fixtures, then pipes native Node HTTP requests to a loopback Hono server running `createApp`, SQLite-backed accounts, and a real `ConversationService`. Only the individual HTTPS requests trust the fixture certificate as their CA; hostname verification remains enabled for `public.example.com`, with local lookup to `127.0.0.1`. It does not disable certificate verification or modify global trust.

## Proven behavior

- Setup and login bodies, response status and headers survive TLS termination.
- Secure, HttpOnly, SameSite=Lax, Path=/ session cookies and no-store authentication responses are preserved.
- Cookie-authenticated reads succeed; logout without CSRF fails; logout with the issued CSRF token succeeds and revokes that cookie session.
- Only an explicitly allowed frontend Origin receives a bearer token and matching CORS allow-origin header; bearer-authenticated reads work. An evil Origin receives neither a bearer token nor CORS permission. CORS credentials are not enabled. This is not a claim that an evil-Origin login response lacks Set-Cookie: the API still emits a cookie, and browser response visibility is governed by CORS.
- The application's default Hono secure headers survive the proxy, including `nosniff` and HSTS (`max-age=15552000; includeSubDomains`).

## Operator configuration

In production (`NODE_ENV=production`), `COOKIE_SECURE` defaults to true; an explicit environment override is supported. Keep it true for public HTTPS deployments. Terminate TLS at the operator-managed proxy and forward the API paths unchanged to a private loopback backend, preserving methods, bodies, headers and status codes. Configure explicit `ALLOWED_ORIGINS` rather than wildcard credential sharing.
This is required behind TLS termination: the Host fallback derives an HTTP origin
from the backend socket, not trusted forwarded headers.

The test proxy preserves the incoming Host header and does not manufacture forwarded headers. Secure-cookie issuance is an explicit application configuration, not inferred from X-Forwarded-Proto. This test establishes no general trusted-forwarded-header policy. Restrict direct backend access and sanitize forwarding headers at the deployment boundary according to the operator's proxy configuration; do not assume that arbitrary client-supplied forwarding headers are trustworthy.

## Verified durable streaming coverage

The integrated gate also invokes generation with SQLite conversation persistence through the same verified HTTPS proxy:

- Cookie + CSRF creates a conversation and submits the actual `commands` send request.
- The actual SSE `events` endpoint delivers the initial `café 🌿` snapshot before a provider barrier is released, proving incremental flush rather than end-of-generation buffering.
- Disconnecting that viewer does not cancel generation: the service intentionally owns generation lifetime. A released provider writes a further large UTF-8 checkpoint, checked directly in SQLite.
- Reconnecting to `events` returns the current durable text with exactly one provider invocation. This API sends snapshots; it is not Last-Event-ID delta replay. Native Buffer chunks are deliberately subdivided into seven-byte decoder segments to exercise multibyte boundaries.
- Explicit `stop` aborts the provider, settles its generator and persists `cancelled`, also visible through the snapshot GET endpoint.

This is not complete TLS deployment acceptance. Database-reopen recovery is covered by other persistence fixtures, not this proxy test. Viewer disconnect-to-abort is deliberately not claimed: it would contradict the durable-generation contract.

The test closes both listeners and their connections, closes the service/database and removes its temporary SQLite directory in cleanup. It is not a production proxy implementation, browser cookie-jar test, deployment certificate validation exercise, or benchmark.

## Current integrated gate

The current full check passes 558 tests across 63 files and the production build;
sequential Chromium/Firefox/WebKit pass 44 cases each (132 total). Logs are
`/tmp/betterchat-oauth-check.log` and
`/tmp/betterchat-oauth-e2e-{chromium,firefox,webkit}.log`. The HTTPS fixture proves
the bounded behavior above, not database reopen, power-loss recovery, or acceptance
of every production proxy configuration. Full release gates remain open.
