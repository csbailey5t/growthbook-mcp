import { request, type Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { createHttpApp, type HttpConfig } from "../src/http-server.js";
import { createGrowthBookMcpServer } from "../src/server.js";

// Tools never call the GrowthBook API during registration, so a fake config
// is enough to exercise the full transport.
const FAKE_GB_CONFIG = {
  baseApiUrl: "http://127.0.0.1:9",
  apiKey: "test-api-key",
  appOrigin: "http://127.0.0.1:9",
  user: "test@example.com",
};

const TOKEN = "integration-test-token";

const BASE_CONFIG: HttpConfig = {
  host: "127.0.0.1",
  port: 0, // ephemeral; the listener reports the real port
  path: "/mcp",
  token: TOKEN,
  allowedHosts: undefined,
};

let listener: Server | undefined;
let client: Client | undefined;

async function startApp(overrides: Partial<HttpConfig> = {}): Promise<string> {
  const config = { ...BASE_CONFIG, ...overrides };
  const app = createHttpApp(config, () =>
    createGrowthBookMcpServer(FAKE_GB_CONFIG)
  );
  listener = await new Promise<Server>((resolve) => {
    const server = app.listen(0, config.host, () => resolve(server));
  });
  const address = listener.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected the listener to report a bound port");
  }
  return `http://127.0.0.1:${address.port}`;
}

function postInitialize(
  baseUrl: string,
  headers: Record<string, string> = {}
): Promise<globalThis.Response> {
  return fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "integration-test", version: "0.0.0" },
      },
    }),
  });
}

async function connectClient(baseUrl: string, token?: string): Promise<Client> {
  client = new Client({ name: "integration-test", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(
    new URL(`${baseUrl}/mcp`),
    token
      ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } }
      : undefined
  );
  await client.connect(transport);
  return client;
}

afterEach(async () => {
  await client?.close().catch(() => {});
  client = undefined;
  await new Promise<void>((resolve) => {
    if (!listener) return resolve();
    listener.close(() => resolve());
  });
  listener = undefined;
});

describe("HTTP transport integration", () => {
  it("serves tools end-to-end through the SDK client", async () => {
    const baseUrl = await startApp();
    const connected = await connectClient(baseUrl, TOKEN);

    const { tools } = await connected.listTools();
    const toolNames = tools.map((tool) => tool.name);

    // Assert a stable subset, not the full list — the tool roster grows.
    expect(toolNames).toContain("get_projects");
    expect(toolNames).toContain("create_feature_flag");
  });

  it("rejects a missing token with 401 and WWW-Authenticate", async () => {
    const baseUrl = await startApp();
    const res = await postInitialize(baseUrl);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
  });

  it("rejects a wrong token with 401", async () => {
    const baseUrl = await startApp();
    const res = await postInitialize(baseUrl, {
      Authorization: "Bearer wrong-token",
    });
    expect(res.status).toBe(401);
  });

  it("accepts requests without a token when auth is disabled", async () => {
    const baseUrl = await startApp({ token: undefined });
    const connected = await connectClient(baseUrl);
    const { tools } = await connected.listTools();
    expect(tools.length).toBeGreaterThan(0);
  });

  it("serves /health without auth and without a body", async () => {
    const baseUrl = await startApp();
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
  });

  it("rejects disallowed Host headers with 403 (DNS-rebinding protection)", async () => {
    // fetch() forbids overriding Host, so drop to node:http to spoof it the
    // way a DNS-rebinding attack effectively would.
    const baseUrl = await startApp();
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(
        `${baseUrl}/mcp`,
        {
          method: "POST",
          headers: {
            Host: "evil.example.com",
            "Content-Type": "application/json",
            Authorization: `Bearer ${TOKEN}`,
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        }
      );
      req.on("error", reject);
      req.end("{}");
    });
    expect(status).toBe(403);
  });

  it("answers 405 for GET and DELETE on the MCP path (stateless)", async () => {
    const baseUrl = await startApp();
    const headers = { Authorization: `Bearer ${TOKEN}` };
    const getRes = await fetch(`${baseUrl}/mcp`, { headers });
    const deleteRes = await fetch(`${baseUrl}/mcp`, {
      method: "DELETE",
      headers,
    });
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("allow")).toBe("POST");
    expect(deleteRes.status).toBe(405);
  });

  it("requires auth before answering 405 on GET and DELETE", async () => {
    const baseUrl = await startApp();
    const getRes = await fetch(`${baseUrl}/mcp`);
    const deleteRes = await fetch(`${baseUrl}/mcp`, { method: "DELETE" });
    expect(getRes.status).toBe(401);
    expect(deleteRes.status).toBe(401);
  });

  it("accepts a lowercase bearer scheme (RFC 9110)", async () => {
    const baseUrl = await startApp();
    const res = await postInitialize(baseUrl, {
      Authorization: `bearer ${TOKEN}`,
    });
    expect(res.status).toBe(200);
  });
});
