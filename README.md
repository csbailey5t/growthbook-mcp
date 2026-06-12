# GrowthBook MCP Server

With the GrowthBook MCP server, you can interact with GrowthBook right from your LLM client. See experiment details, add a feature flag, and more.

<a href="https://glama.ai/mcp/servers/@growthbook/growthbook-mcp">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/@growthbook/growthbook-mcp/badge" alt="GrowthBook Server MCP server" />
</a>

## Setup

**Environment Variables**
Use the following env variables to configure the MCP server.

| Variable Name | Status   | Description                                                       |
| ------------- | -------- | ----------------------------------------------------------------- |
| GB_API_KEY    | Required | A GrowthBook API key or PAT. When using a PAT, MCP server capabilities are limited by its permissions. E.g., if the user can't create an experiment in the app, they also won't be able to create one with the MCP server.                                             |
| GB_EMAIL      | Required | Your email address used with GrowthBook. Used when creating feature flags and experiments.|
| GB_API_URL    | Optional | Your GrowthBook API URL. Defaults to `https://api.growthbook.io`. |
| GB_APP_ORIGIN | Optional | Your GrowthBook app URL Defaults to `https://app.growthbook.io`.  |
| GB_HTTP_HEADER_* | Optional | Custom HTTP headers to include in all GrowthBook API requests. Use the pattern `GB_HTTP_HEADER_<NAME>` where `<NAME>` is converted to proper HTTP header format (underscores become hyphens). Examples: `GB_HTTP_HEADER_X_TENANT_ID=abc123` becomes `X-Tenant-ID: abc123`, `GB_HTTP_HEADER_CF_ACCESS_TOKEN=<token>` becomes `Cf-Access-Token: <token>`. Multiple custom headers can be configured. |

Add the MCP server to your AI tool of choice. See the [official docs](https://docs.growthbook.io/integrations/mcp) for complete a complete guide.

## HTTP Transport

The default entrypoint (`mcp`) uses stdio, which suits local MCP clients. For
Docker, Kubernetes, reverse proxies, and remote MCP clients, the package also
ships a Streamable HTTP entrypoint:

```bash
npm run build
GB_API_KEY=... GB_EMAIL=you@example.com MCP_SERVER_TOKEN=$(openssl rand -hex 32) npm run start:http
```

The server listens at `http://127.0.0.1:3000/mcp` by default, plus a
`GET /health` endpoint for infrastructure probes (exempt from auth and Host
validation by design; it returns a bare 200 with no body). The transport is
stateless — every request is independent — so it scales horizontally with no
session affinity.

**HTTP environment variables**

| Variable Name     | Status      | Description |
| ----------------- | ----------- | ----------- |
| MCP_SERVER_TOKEN  | Required*   | Bearer token clients must send as `Authorization: Bearer <token>`. Required by default — see security model below. |
| MCP_HTTP_HOST     | Optional    | Interface to bind. Defaults to `127.0.0.1`. Non-loopback hosts (e.g. `0.0.0.0`) additionally require `MCP_ALLOWED_HOSTS`. |
| MCP_HTTP_PORT     | Optional    | Port to listen on. Defaults to `3000`. |
| MCP_HTTP_PATH     | Optional    | MCP endpoint path. Defaults to `/mcp`. |
| MCP_ALLOWED_HOSTS | Conditional | Comma-separated hostnames accepted by DNS-rebinding protection (Host header validation, port-agnostic). Required for non-loopback binds; replaces the default localhost allowlist. Hostnames only — no ports; wrap IPv6 addresses in brackets (e.g. `[::1]`). |
| MCP_NO_AUTH       | Optional    | Set to `true` to run without a bearer token. Only allowed on a loopback bind with no `MCP_ALLOWED_HOSTS`. |

**Security model**

Every HTTP client of this server shares the server's `GB_API_KEY` — all
requests act as a single GrowthBook identity, and the server can create and
modify flags and experiments. The bearer token is what stands between the
network and that credential, so it is required by default; `MCP_NO_AUTH=true`
is accepted only for configurations that cannot be reached beyond the local
machine. Unsafe combinations (non-loopback without a token, no-auth behind a
proxy) are refused at startup with an explanation rather than silently
corrected. Per-user authentication (OAuth) is tracked in
[#41](https://github.com/growthbook/growthbook-mcp/issues/41).

**Docker**

```dockerfile
FROM node:lts-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server ./server
EXPOSE 3000
CMD ["node", "server/http.js"]
```

```bash
npm run build  # produces server/ before docker build
docker build -t growthbook-mcp-http .
docker run -p 3000:3000 \
  -e GB_API_KEY=... \
  -e GB_EMAIL=you@example.com \
  -e MCP_SERVER_TOKEN=... \
  -e MCP_HTTP_HOST=0.0.0.0 \
  -e MCP_ALLOWED_HOSTS=localhost,mcp.internal.example.com \
  growthbook-mcp-http
```

**Reverse proxy notes**

Terminate TLS at the proxy and include the public hostname in
`MCP_ALLOWED_HOSTS`. MCP responses stream over SSE and some calls (e.g.
`get_experiments` with `mode: "summary"`) can run for tens of seconds, so
disable response buffering and raise read timeouts — for nginx:

```nginx
location /mcp {
    proxy_pass http://127.0.0.1:3000;
    proxy_buffering off;
    proxy_read_timeout 300s;
    proxy_set_header Host $host;
}
```
