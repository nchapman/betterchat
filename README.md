# BetterChat

A small, self-hosted chat workspace for OpenAI-compatible models: one Node
process, one SQLite database, one data directory. It is meant for one person
or a household/friend group running their own server.

- Streaming chat with Markdown, highlighted code, Mermaid diagrams, and
  collapsible reasoning. Stop, regenerate, edit, copy.
- Attachments: images for vision models, and PDF, Word, Excel, text, and code
  files converted to text (with English OCR for scans and images).
- Projects with instructions, a default model, and knowledge files.
- Configure Brave or Parallel once to let tool-capable models search the web
  and read pages in any chat. HTTP MCP tools ask for approval by default.
- New chats start with the first line as their title. After the first successful
  reply, the same model suggests a title in the background using short text
  excerpts. A manual rename always wins.
- Full-text history search (⌘K), pinning, archiving, and Markdown/JSON export.
- Accounts: the first visitor becomes the owner and can add members. Each
  member's chats, projects, files, and MCP servers are private.

See [PLAN.md](PLAN.md) for scope and architecture.

## Development

Install [mise](https://mise.jdx.dev/), then:

```sh
mise install
pnpm install --frozen-lockfile
pnpm dev
```

Open <http://127.0.0.1:5173>. Vite proxies `/api` to the server on port 3000.
The first visit asks you to create the owner account. Then add a model provider
under **Settings → Models**. Any OpenAI-compatible endpoint works, for example
`https://openrouter.ai/api/v1` or a local Ollama/LM Studio server.

The SQLite and Argon2 native addons need a C++ toolchain and Python to install
(Xcode Command Line Tools on macOS; `python3`, `make`, and `g++` on Debian).

| Command              | Purpose                                                    |
| -------------------- | ---------------------------------------------------------- |
| `pnpm dev`           | Start the server and Vite together                         |
| `pnpm check`         | Formatting, lint, type checks, and unit/integration tests  |
| `pnpm test:e2e`      | Build, then run the Playwright suite in Chromium           |
| `pnpm test:e2e:all`  | The same in Chromium, Firefox, and WebKit                  |
| `pnpm build`         | Build the client and server into `dist/`                   |
| `pnpm start`         | Serve `dist/` (set `NODE_ENV=production` to serve the UI)  |
| `pnpm desktop:dev`   | Run the native desktop app against a dev server            |
| `pnpm desktop:build` | Bundle a release build of the desktop app                  |
| `pnpm db:generate`   | Generate a migration after changing `src/server/db/schema` |

Install browsers once with `pnpm exec playwright install`. Tests use an
in-process fake OpenAI server (`tests/fixtures/fake-openai.ts`) and a fake MCP
server, so they need no network or API keys.

Migrations live in `drizzle/` and run when the server starts.

### Performance benchmarks

```sh
pnpm build
pnpm exec tsx scripts/benchmark-client.ts
pnpm exec tsx scripts/benchmark-models.ts
```

Both benchmarks use temporary databases and fake providers, with no API keys.
The client benchmark reports five fresh Chromium contexts at 4× CPU slowdown
with a 500-model picker: ready-composer time, loaded JavaScript bytes, and
picker-open latency. It uses localhost without network throttling, so timings
are comparisons on the same machine, not real-world latency guarantees.
A separate, unintercepted browser pass compares cold and warm loads, including
actual JavaScript transfer bytes (request interception disables HTTP caching).
The server benchmark measures 25 warmed `/api/models` requests for 2,000 models
across two providers, including JSON serialization but excluding external
provider latency. Browser installation is required for the client benchmark.

### Caching and standalone delivery

Production builds include Brotli and gzip copies of compressible assets; the
Node server negotiates them directly, without requiring a reverse proxy.
Content-hashed assets are cached for one year with `immutable`. HTML and
unversioned files revalidate with ETag/Last-Modified, so deployments pick up new
hashed assets without a hard refresh. Streaming API replies are not compressed.

TanStack Query keeps fetched data in memory and persists a best-effort copy in
localStorage. Reloads render that copy immediately while the session and stale
data refresh in the background. Most queries stay fresh for 30 seconds, models
for one minute; saved conversations refresh on each visit. Focus/reconnect also
refresh stale queries. The persisted cache expires after a day and unavailable
or full browser storage falls back to memory-only caching.

Logout, HTTP 401, or an ended session clears the query cache, drafts, and model
preferences and returns to sign-in; HTTP 403 does not sign the user out. Logout
also clears other open tabs. Cached private data may appear briefly before an
expired session is detected, intentionally avoiding a blocking authentication
check on reload. API responses use `no-store` rather than relying on a shared
HTTP cache for private data. Live replies take precedence over background
history refreshes, and stream reconnect waits for current saved approval state.

## Desktop app

A native desktop client lives in [`desktop/`](desktop/), built with
[Tauri](https://tauri.app). It packages the same React client and connects to
any BetterChat server you choose, so one server can serve the web, desktop,
and (soon) mobile clients.

A home-lab server is often plain HTTP on a LAN or Tailscale address, where
cross-site cookies are unavailable. The desktop client therefore signs in with
a bearer session token instead of a cookie. On first launch it asks for the
server URL, signs in once, and remembers both. The server allows these
cross-origin requests and accepts the token via `Authorization: Bearer`.

Building needs [Rust](https://rustup.rs) plus the platform prerequisites for
Tauri (on Linux: `libwebkit2gtk-4.1-dev`, `libxdo-dev`,
`libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`, `pkg-config`).

```sh
pnpm desktop:dev    # run against a local dev server
pnpm desktop:build  # bundle a release build
```

The app checks for updates on launch and can install them from **Settings →
About**. Releases are signed with a Tauri minisign key: the public key is
committed in `desktop/src-tauri/tauri.conf.json`. To publish releases, set the
matching `TAURI_SIGNING_PRIVATE_KEY` repository secret before pushing a
`vX.Y.Z` tag. The desktop workflow publishes the macOS, Windows, and Linux
installers to GitHub Releases with the updater manifest. On pull requests and
pushes to `main` that affect the desktop app, the workflow uploads installers
to the Actions run instead. It can also be run manually. See
[the desktop workflow](.github/workflows/desktop.yaml).

## Configuration

Settings are environment variables; copy `.env.example` to `.env` for local
overrides.

| Variable             | Default                           | Purpose                                            |
| -------------------- | --------------------------------- | -------------------------------------------------- |
| `HOST`               | `127.0.0.1` (`0.0.0.0` in Docker) | Listen address                                     |
| `PORT`               | `3000`                            | HTTP port                                          |
| `DATA_DIR`           | `.data` (`/data` in Docker)       | Database and uploaded files                        |
| `NODE_ENV`           | `development`                     | `production` also serves the built UI              |
| `COOKIE_SECURE`      | `false`                           | Set `true` when served over HTTPS                  |
| `MODELS_DEV_ENABLED` | `true`                            | Look up model capabilities on models.dev           |
| `CORS_ORIGINS`       | (none)                            | Extra cross-origin origins allowed to call the API |

Everything else (providers, web search, members, MCP servers) is configured in
the app.

## Docker

Run the published image:

```sh
docker run -d --name betterchat --platform linux/amd64 \
  -p 127.0.0.1:3000:3000 \
  -v betterchat-data:/data \
  ghcr.io/nchapman/betterchat:latest
```

### Docker Compose

Or save this as `compose.yaml` in an empty directory:

```yaml
services:
  betterchat:
    image: ghcr.io/nchapman/betterchat:latest
    platform: linux/amd64
    ports:
      - '127.0.0.1:3000:3000'
    volumes:
      - betterchat-data:/data

volumes:
  betterchat-data:
```

Start it with `docker compose up -d`. The published image is `linux/amd64`.
To build for your machine instead, run `docker compose up --build -d` from
this repo with the included [`compose.yaml`](compose.yaml).

Open <http://localhost:3000>, create the owner account, and add a provider
under **Settings → Models**. Both examples bind to localhost. To expose the
app, put a TLS reverse proxy in front and set `COOKIE_SECURE=true` in the
container.

All state lives in the `/data` volume:

```text
/data/
  app.sqlite   database (plus -wal/-shm files while running)
  files/       uploaded files
```

To back up, stop the container and copy the whole directory, or use
**Settings → Data → Export** for a per-account JSON export of chats and
projects. `docker compose down --volumes` deletes the data.

Inside the container, `localhost` is the container itself. To reach a model
server on the host, use `host.docker.internal`. On Linux, add
`--add-host=host.docker.internal:host-gateway` to `docker run`, or
`extra_hosts: ['host.docker.internal:host-gateway']` to the Compose service.

### Continuous integration and images

CI runs on pushes to `main`, version tags, and pull requests, or manually from
Actions. After `pnpm check` and all three browser suites pass, a separate job
builds the Docker image and starts it to verify its health check. Test failure
artifacts are retained for seven days.

Every main build and version tag is published to the GitHub Container Registry
(`ghcr.io/<owner>/betterchat`) after those checks pass; pull-request builds stay
local to CI. Publishing uses the workflow's built-in `GITHUB_TOKEN` with
`packages: write`, so no extra secrets are required. Credentials are not needed
for pull requests or a local `docker compose up --build`.

| Event            | Tags                                 |
| ---------------- | ------------------------------------ |
| Push to `main`   | `main`, `latest`, `ci-<commit SHA>`  |
| Git tag `v1.2.3` | `1.2.3`, `latest`, `ci-<commit SHA>` |
| Pull request     | `ci-<commit SHA>` locally only       |

Tags and branches are evaluated separately. Main and release tags both
update `latest`, so whichever build completes last wins. Use `main` for
rolling development builds and a version tag for a specific release.

## Code layout

```text
src/server/   Hono app: one folder per domain (users, providers, chats, files,
              projects, tools, settings, data), each with logic plus routes.ts
src/client/   React app: api/ (fetch + TanStack Query), chat/ (assistant-ui
              thread, AI SDK chat store), workspace/, settings/, projects/
src/shared/   Types and Zod schemas used by both sides
desktop/      Tauri desktop client: src-tauri/ (Rust) wrapping the client build
tests/        Fake model/MCP servers, test helpers, Playwright specs
```
