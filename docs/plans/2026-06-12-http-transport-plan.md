# HTTP Transport for growthbook-mcp — Implementation Plan

**Date:** 2026-06-12 · **Branch:** `feat/http-transport` · **Closes:** growthbook/growthbook#6077 · **Supersedes:** PR #52 (credit @oneslash)

## Overview

Add a Streamable HTTP transport alongside stdio, secure by default, suitable for Docker/K8s and
reverse-proxy deployments. Architecture adopted from PR #52 (server factory + separate HTTP bin);
HTTP layer redesigned after architect review: **stateless** transport (no session registry),
**auth-required by default** with explicit local-only opt-out, **single-layer** host validation via
the SDK's express helper. Fixes a pre-existing bug where experiment progress notifications are
dropped over HTTP (and routes them into the request stream, which also keeps proxies alive).

SDK 1.27.1 verified: `createMcpExpressApp({host, allowedHosts})` (automatic DNS-rebinding
protection on loopback), `StreamableHTTPServerTransport` (transport-level rebinding options are
**deprecated** — don't use), `express@^5` is an SDK dep (no new dependencies), client
`StreamableHTTPClientTransport` available for integration tests.

## Tasks

- [ ] **T1: Server factory refactor**
  Files: `src/server.ts` (new), `src/index.ts`
  Extract from CURRENT main's `index.ts` (not PR #52's stale copy — it predates fact-table tools):
  `getGrowthBookMcpConfig()` (env validation incl. GB_EMAIL throw) and
  `createGrowthBookMcpServer(config)` registering all tool groups + prompts, returning the server.
  Slim `index.ts` to: config → create → `StdioServerTransport` connect. Keep shebang.
  Done: `npm run build && npm test` green; stdio behavior unchanged. (Verified: nothing imports
  index.ts's current exports.)

- [ ] **T2: Fix progress notifications for stateless HTTP**
  Files: `src/tools/experiments/experiments.ts`
  Replace `server.server.notification(...)` with the handler's `extra.sendNotification(...)` so
  notifications carry `relatedRequestId` and route into the in-flight request's SSE stream.
  Identical over stdio; makes progress work over HTTP and acts as SSE keep-alive. Do NOT set
  `enableJsonResponse: true` anywhere (it would kill these).
  Done: build + tests green; notification still emitted in summary mode (manual check of code path).

- [ ] **T3: HTTP config + app assembly**
  Files: `src/http-server.ts` (new)
  Exported, import-safe (no side effects):
  - `resolveHttpConfig(env)` → `{host, port, path, token, allowedHosts}`. Rules (refuse, don't
    sanitize — throw with actionable messages):
    - port: integer 1–65535 (default 3000); path: must start `/` (default `/mcp`); host default `127.0.0.1`.
    - **Auth default-on:** `MCP_SERVER_TOKEN` required. Opt-out only via `MCP_NO_AUTH=true` AND
      loopback host AND no non-localhost `MCP_ALLOWED_HOSTS`.
    - Non-loopback host additionally requires `MCP_ALLOWED_HOSTS` (comma-separated; the express
      helper only warns otherwise).
  - `createHttpApp(httpConfig, createServer)` → Express app (no listen):
    - `createMcpExpressApp({host, allowedHosts})` — single layer of host validation.
    - Bearer middleware on the MCP path only: `timingSafeEqual` over sha256 digests of both sides;
      401 JSON-RPC error; never log the token.
    - `GET /health` → bare 200 (unauthenticated, no version/config info).
    - `POST <path>`: per-request `createServer()` + `StreamableHTTPServerTransport({sessionIdGenerator: undefined})`,
      connect, `handleRequest(req, res, req.body)`; cleanup (close transport+server) on `res.close`.
    - `GET/DELETE <path>` → 405 JSON-RPC error (stateless mode).
  Done: typechecks; unit tests in T5 pass.

- [ ] **T4: HTTP entrypoint + packaging**
  Files: `src/http.ts` (new), `package.json`
  `src/http.ts` (shebang, top-level like index.ts): resolve configs (GB + HTTP), createHttpApp,
  `listen(port, host)`, stderr startup line (bind, path, auth mode; warning when non-loopback),
  SIGINT/SIGTERM graceful shutdown. package.json: bin `"growthbook-mcp-http": "server/http.js"`,
  script `"start:http": "node server/http.js"`.
  Done: `npm run build && GB_API_KEY=x GB_EMAIL=y MCP_NO_AUTH=true node server/http.js` serves; curl initialize works.

- [ ] **T5: Tests**
  Files: `test/http-server.test.ts` (unit), `test/http.integration.test.ts` (integration)
  Unit (pure config): defaults; invalid port/path; no-token refusal; MCP_NO_AUTH+loopback allowed;
  MCP_NO_AUTH+non-loopback refused; non-loopback without allowedHosts refused.
  Integration (app on port 0, fake GB env; SDK `StreamableHTTPClientTransport`):
  - initialize + `listTools` includes stable names (`get_projects`, `create_feature_flag`) — not the full list.
  - auth: missing/wrong token → 401; correct token → tools list.
  - `Host: evil.com` against loopback config → rejected (DNS-rebinding protection live).
  - `/health` 200 without token; GET/DELETE on MCP path → 405.
  - afterEach: close client transport AND http listener (vitest single-thread hangs otherwise).
  Done: `npm test` green.

- [ ] **T6: Docs + version**
  Files: `README.md`, `CHANGELOG.md`, `Dockerfile.http` (or README-inline Dockerfile), via `npm run bump:minor`
  README: HTTP section — env table (MCP_HTTP_PORT/HOST/PATH, MCP_SERVER_TOKEN, MCP_NO_AUTH,
  MCP_ALLOWED_HOSTS); security model (auth default-on; single shared GB_API_KEY identity — all HTTP
  clients act as one GrowthBook user; OAuth tracked in #41); Docker example (`0.0.0.0` + token +
  allowedHosts); reverse-proxy guidance (TLS at proxy, `proxy_buffering off`, raised
  `proxy_read_timeout` for SSE). CHANGELOG entry. `npm run bump:minor` (1.9.0; syncs manifest.json
  + server.json — leave their transport metadata stdio-only, correct per registry schema).
  Done: docs accurate to implementation; PR description drafted crediting PR #52, noting
  docs/mcp.mdx follow-up in main repo.

## Key Decisions
- **Stateless transport** (architect): all tools are request/response; stateful in-memory sessions
  break multi-replica deployments and don't even deliver the existing notifications. Cut session
  registry/cap/DELETE entirely.
- **Auth inverted to default-on** (architect): bind address is a weak proxy for exposure
  (127.0.0.1-behind-nginx is the canonical deployment). Explicit `MCP_NO_AUTH=true` for local dev.
- **No `MCP_ALLOWED_ORIGINS`** (architect): bearer auth makes origin checks redundant; the
  transport-level option is deprecated.
- **Separate bin** (keep from PR #52): zero risk to existing stdio entry; env-var config matches
  MCP client conventions.
- **No rate limiting / body-size config**: bearer auth gates access; SDK ships express.json 100kb
  default; upstream API already throttled. Gold-plating.

## Risks & Unknowns
- SDK stateless-mode cleanup semantics (close on `res.close`) — verify no leaked handles in tests.
- vitest single-thread + real sockets: mitigated by strict afterEach teardown.
- `get_experiments` summary over HTTP can run 30–60s; SSE keep-alive via T2 mitigates proxy
  timeouts, README documents proxy settings.

## Testing Strategy
Unit tests land with T3 (pure functions). Integration tests land as T5 after the entrypoint exists.
Existing suite must stay green from T1 onward — run `npm test` at each task boundary.
