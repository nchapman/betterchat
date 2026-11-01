# BetterChat

A lightweight, self-hosted workspace for AI conversations. React and assistant-ui on the frontend; Hono, the Vercel AI SDK, and SQLite on Node.js. One container, one persistent volume.

**Status: account foundation + integrated durable chat.** The app provides first-run owner setup and login UI, Argon2id password hashes, revocable SQLite sessions, CSRF-protected cookie writes, allow-listed remote bearer sessions, and bounded in-process login throttling. When provider configuration is enabled, `/api/v1/chat` exposes authenticated, account-owned conversations persisted in SQLite, with command idempotency, interrupted-generation recovery, and an account chat/history UI. The operator-token spike remains a separate development path. Member/password administration, encrypted provider management, private projects, history search, text backups, and [instruction/context controls](docs/context.md) are implemented in bounded slices. [Safe Markdown/math/code rendering and code actions](docs/rendering.md) are also available. [Explicit Parallel/Brave search and inspectable excerpt context](docs/web-search.md) are implemented with protocol fixtures and local-model validation; live authenticated search remains unverified. [Private text/PDF/DOCX/XLSX/PNG/JPG/JPEG documents, bounded processing jobs, and reusable excerpt context](docs/documents.md), binary-original-inclusive JSON backups, and a [verified stopped-instance backup/restore workflow](docs/operations.md) are also implemented. [Explicit HTTP MCP tools, resources, prompts, approvals, and durable replay protection](docs/mcp.md) are implemented. [Offline English OCR and safe image previews](docs/ocr.md), filesystem-backed attachments, bounded safe diagrams, per-answer citations/source inspection, and compact v2 binary archives are implemented. [Consented, capability-gated vision inputs](docs/vision.md) now send sanitized image pixels with explicit accounting and metadata-only source provenance. [Private local FTS5 document indexing](docs/document-index.md) and [per-account PDF/vision admission](docs/resource-admission.md) are implemented. Larger retrieval/archive capacity, stronger parser sandbox/RSS controls, URL extraction, MCP OAuth/model-driven loops, and broader operational/release requirements remain incomplete; see the [remaining-work audit](docs/remaining-roadmap.md). [Durable local composer/edit drafts and uncertain-submission recovery](docs/drafts.md) are implemented with explicit browser-storage privacy boundaries. Do not expose this as a production service.

See [the streaming spike guide](docs/streaming-spike.md) to test with a real provider or the included deterministic HTTP fixture.

The [command palette and three-engine browser matrix](docs/command-palette.md) are also implemented and verified. See the [per-criterion release audit](docs/release-status.md) for completed evidence versus outstanding requirements.

See [PLAN.md](PLAN.md) for the complete release scope and staged acceptance criteria. Scaffolding does not complete Stage 0 or Stage 1.

## Development

Install [mise](https://mise.jdx.dev/) and activate it in your shell, then:

```sh
mise trust
mise install
pnpm install --frozen-lockfile
pnpm dev
```

`mise.toml` pins Node.js and pnpm. Use pnpm exclusively; commit `pnpm-lock.yaml` when dependencies change. Without shell activation, prefix commands with `mise exec --`, for example `mise exec -- pnpm dev`.

The SQLite native addon needs a C++ toolchain and Python for installation (Xcode Command Line Tools on macOS; `python3`, `make`, and `g++` on Debian/Ubuntu). Docker includes these only in the build stage.

- Web: <http://127.0.0.1:5173>
- API: <http://127.0.0.1:3000/api/v1/info>
- Health: <http://127.0.0.1:3000/healthz>

Vite proxies `/api` and `/healthz` to the API, so development is same-origin from the browser's perspective. The API defaults to loopback-only. Copy `.env.example` to `.env` to override settings; server scripts load it automatically. Vite follows the configured API port. Restart development processes after changing configuration.

### Commands

| Command                                 | Purpose                                                           |
| --------------------------------------- | ----------------------------------------------------------------- |
| `pnpm dev`                              | Start Vite and the API watcher together                           |
| `pnpm check`                            | Formatting, lint, all TypeScript checks, unit/integration tests   |
| `pnpm test`                             | Unit/integration tests, including real temporary SQLite databases |
| `pnpm exec playwright install chromium` | Install the browser for end-to-end tests                          |
| `pnpm test:e2e`                         | Build and run the production-browser suite (Chromium by default)  |
| `pnpm test:e2e:all`                     | Build once and run Chromium, Firefox, and WebKit sequentially     |
| `pnpm build`                            | Type-check and build the client and server                        |
| `NODE_ENV=production pnpm start`        | Serve the built application and API                               |
| `pnpm format`                           | Format source, configuration, and documentation                   |
| `pnpm db:generate --name <change>`      | Generate a SQL migration after editing the schema                 |

Migrations are committed under `drizzle/` and applied when the server starts. Do not use schema push against a deployed database. The schema persists instance identity, users/sessions, account-owned chat snapshots and command IDs, provider connections, projects/preferences, search receipts, documents, and MCP connections/execution receipts.

TypeScript is pinned to 6.0 because the selected TypeScript ESLint release does not yet support TypeScript 7. assistant-ui's current AI SDK adapter is `@assistant-ui/ai-sdk`. Its dependencies and the AI SDK are installed with compatible peers. The streaming spike uses assistant-ui's external-store runtime to retain server ownership of messages, and the AI SDK on the server.

## First owner account

On a new server, create the first owner in the Account panel using the one-time setup token printed in the server startup log. After setup, sign in normally. Same-origin sessions use an HttpOnly cookie; a configured remote frontend gets a revocable bearer session kept in memory (re-login is required after reload). Signed-in chats are durable and account-private; the operator-token streaming spike remains a separate development-only path.

## Connect to another backend

Enter the backend's base URL in **Your server**, including any reverse-proxy deployment prefix but not `/api/v1`. No frontend rebuild is required. The selected URL is a browser-local preference; discovery sends no cookies or tokens.

For a separate-origin frontend, configure the backend with an exact allowlist:

```sh
ALLOWED_ORIGINS=https://chat.example.com NODE_ENV=production pnpm start
```

Multiple origins are comma-separated, without paths or trailing slashes. The API does not allow wildcard credentialed access. Remote servers must use HTTPS when the frontend is served over HTTPS. A prefixed reverse proxy must strip the prefix before forwarding to Hono and serve the app entry at the prefix's trailing-slash URL.

**Current boundary:** URL selection, compatibility validation, account bearer-session login, and durable chat streaming are tested from a separate frontend origin. Reload requires re-login for remote bearer sessions. Private text/PDF/DOCX/XLSX uploads and binary backup restoration pass the remote-origin suite in Chromium, Firefox, and WebKit. Desktop packaging remains future work. This is not yet release-ready.

The frontend's API client lives in `src/client/api`; browser-specific preferences live in `src/client/platform`. UI components must not import server code or contact model providers directly. Future Tauri packaging can reuse the static frontend and add native adapters without bundling the backend.

## Docker

```sh
docker compose up --build -d
```

Open <http://localhost:3000>. The default Compose port is bound to loopback because operational hardening and release verification remain unfinished.

Or build and run directly:

```sh
docker build -t betterchat:local .
docker run --rm --init -p 127.0.0.1:3000:3000 \
  -v betterchat-data:/data betterchat:local
```

The image pins the same Node/pnpm versions as mise and runs the application as the unprivileged `node` user. Keep `/data` on a local persistent volume. A bind mount must be writable by container UID/GID 1000. Do not run multiple app instances against a shared database volume.

```text
/data/
  app.sqlite      SQLite database (WAL files may also exist while running)
  uploads/        Immutable original document/image storage
  derived/        Regenerable extracted text, including OCR
```

Stopping/replacing the container preserves the named volume. `docker compose down --volumes` **deletes it**. Use the [operator backup/restore commands](docs/operations.md) with the app stopped to back up the entire data directory. Scheduled automated backups are not implemented. Do not copy only a live `app.sqlite` file and omit its WAL.

Local model services are reached from the server. Inside a container, `localhost` means that container—not the host. Docker Desktop provides `host.docker.internal`; on Linux add `--add-host=host.docker.internal:host-gateway` when needed.

### Server environment

| Variable          | Default                           | Purpose                                                 |
| ----------------- | --------------------------------- | ------------------------------------------------------- |
| `HOST`            | `127.0.0.1` (`0.0.0.0` in Docker) | Listen address                                          |
| `PORT`            | `3000`                            | HTTP port                                               |
| `NODE_ENV`        | `development`                     | `production` also serves the built frontend             |
| `DATA_DIR`        | `.data` (`/data` in Docker)       | Persistent local data directory                         |
| `ALLOWED_ORIGINS` | Empty                             | Exact allowed origins for separate frontend deployments |

Use a TLS reverse proxy for remote deployments. Do not put secrets into `VITE_*` variables; those are public build-time frontend configuration.

## Structure

```text
src/
  client/       React UI, API client, browser adapters
  server/       Hono routes, configuration, SQLite bootstrap
  shared/       Portable API schemas and types
drizzle/        Versioned database migrations
tests/e2e/      Production-browser smoke tests
```

The durable data model will remain independent of assistant-ui and AI SDK internal message types. All generation orchestration and search/MCP execution belongs on the server. See the plan for the agreed boundaries.
