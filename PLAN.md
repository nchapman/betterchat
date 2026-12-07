# BetterChat — Plan

## Product

A small, self-hosted chat workspace for OpenAI-compatible models. It is for one
person or a household/friend group running their own server: familiar to anyone
who has used ChatGPT, quick to set up, and boring to operate.

Guiding rules:

1. **The everyday loop comes first.** Open, type, send, read, edit, continue.
2. **Trusted users.** Everyone with an account is trusted. We keep standard,
   cheap protections (hashed passwords, HttpOnly sessions, same-origin checks,
   private data per account) and skip defensive machinery aimed at hostile
   members (quotas, per-account admission, process sandboxes, replay ledgers).
3. **Boring technology.** Prefer the documented path of each library over
   custom infrastructure. When a library already solves it, use the library.
4. **Progressive disclosure.** Configuration lives in Settings, not in the
   conversation.
5. **Obvious code.** A new contributor should find any feature by its name.

## Features

### Accounts

- First visitor creates the owner account. The owner adds members and resets
  their passwords. Everyone can change their own display name and password.
- Cookie sessions (30 days), same-origin request checks, Argon2id hashes.
- Each account's chats, projects, files, and MCP servers are private.

### Models

- Owner-managed OpenAI-compatible connections (name, base URL, API key).
- Models discovered from each connection's `/models`; capabilities (vision,
  tools, context window) come from models.dev when known and can be overridden
  per model by the owner.
- Searchable model picker with favorites and recents (stored in the browser).

### Chat

- Streaming with Markdown, tables, highlighted code, and Mermaid diagrams.
- Reasoning shown in a collapsible block when the provider returns it
  (including `<think>` tags).
- Stop, regenerate, edit a previous message (later messages are replaced; no
  branches), copy.
- Attachments: images go to vision models; documents (PDF, DOCX, XLSX, text,
  Markdown, CSV, code) are converted to text; scanned PDFs and images get
  English OCR so text-only models can use them. Large documents are searched
  and only relevant passages are sent.
- Configured web search and URL reading available in every chat with a tool-capable model.
- MCP tools from the user's HTTP MCP servers. Each tool is either "ask before
  running" (default) or "always allow".
- If a conversation grows past the model's context window, the oldest messages
  are left out of the request (never the latest message).
- Drafts are kept per chat in the browser.
- Reloading or switching chats while a response is generating reattaches to
  the stream.

### Organization

- Sidebar history: pinned first, then by date. Rename, pin, archive, delete,
  move to project.
- Full-text search over titles and messages; ⌘K command palette.
- Projects: instructions, default model, and knowledge files that are searched
  for every chat in the project.
- Export a chat as Markdown; export/import all chats and projects as JSON.

### Settings

Profile and password, default instructions, appearance (light/dark/system),
members (owner), model connections (owner), web search provider (owner), MCP
servers, data export/import.

### Not in scope

Branching conversations, multi-model comparisons, artifacts/code execution,
voice, image generation, memory, sharing/public links, email, SSO, separate
frontend origins or desktop shells, stdio MCP, MCP resources/prompts.

## Architecture

```text
React + assistant-ui (AI SDK runtime) ──HTTP/SSE──▶ Hono on Node
                                                     ├─ SQLite (Drizzle)
                                                     ├─ data/files/ (uploads)
                                                     └─ AI SDK ─▶ providers, search, MCP
```

One process, one container, one volume (`/data`).

### Stack

| Concern    | Choice                                                          |
| ---------- | --------------------------------------------------------------- |
| UI         | React, assistant-ui, TanStack Query, React Router, Tailwind CSS |
| Server     | Hono on Node.js                                                 |
| Models     | Vercel AI SDK (`streamText`, UI message streams, tool approval) |
| Database   | SQLite via better-sqlite3 and Drizzle; FTS5 for search          |
| Documents  | pdfjs-dist, mammoth, exceljs, tesseract.js                      |
| MCP        | `@ai-sdk/mcp` (Streamable HTTP, OAuth)                          |
| Validation | Zod at HTTP boundaries                                          |
| Tooling    | pnpm, mise, Vite, Vitest, Playwright, ESLint, Prettier          |

### Conversations

Conversations follow the AI SDK's documented persistence pattern:

- `chats` holds metadata; `messages` holds one row per AI SDK `UIMessage`
  (`parts` and `metadata` as JSON, plus plain `text` for search).
- The client sends only the newest message and the id of the message before
  it. The server keeps history up to that id, upserts the new message, loads
  the rest from the database, and streams the reply with `streamText`.
  This one rule covers sending, editing, regenerating, and tool approvals.
- The reply is saved when the stream ends (also when stopped). A run keeps
  going if the browser disconnects; an in-memory registry lets a reloaded page
  resume the stream and lets Stop abort it.

### Code layout

```text
src/server/
  index.ts  app.ts  config.ts  http.ts  static.ts  db/
  users/  providers/  chats/  files/  projects/  tools/  settings/  data/
src/client/
  main.tsx  app.tsx  api/  lib/  ui/  auth/  chat/  workspace/  projects/
  settings/  styles/
src/shared/   request/response types used by both sides
```

Each server domain has a small module for data access/logic and a `routes.ts`
for HTTP. Routes validate input with Zod and call the module.

## Verification

- `pnpm check`: formatting, lint, types, unit and integration tests (Vitest
  against real temporary SQLite databases and an in-process fake OpenAI server).
- `pnpm test:e2e`: a focused Playwright suite of the core flows against the
  built app, the fake model server, and a fake MCP server (Chromium by
  default; `pnpm test:e2e:all` adds Firefox and WebKit).
