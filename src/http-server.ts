import { createHash, timingSafeEqual } from "node:crypto";
import express from "express";
import type { Express, NextFunction, Request, Response } from "express";
import {
  hostHeaderValidation,
  localhostHostValidation,
} from "@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 3000;
const DEFAULT_PATH = "/mcp";

export interface HttpConfig {
  /** Interface to bind. Defaults to 127.0.0.1 (loopback). */
  host: string;
  /** Port to listen on. Defaults to 3000. */
  port: number;
  /** MCP endpoint path. Defaults to /mcp. */
  path: string;
  /**
   * Bearer token required on the MCP endpoint. Undefined only when
   * MCP_NO_AUTH=true was explicitly set on a loopback-only configuration.
   */
  token?: string;
  /**
   * Hostnames accepted by DNS-rebinding protection (Host header validation,
   * port-agnostic). When unset, only localhost hostnames are accepted.
   */
  allowedHosts?: string[];
}

/**
 * Resolves and validates HTTP transport configuration from environment
 * variables. Invalid or unsafe configurations throw with an actionable
 * message rather than being silently corrected.
 *
 * Security model:
 * - A bearer token (MCP_SERVER_TOKEN) is required by default. The server can
 *   create and modify GrowthBook resources, and every HTTP client shares the
 *   server's GB_API_KEY identity — the token is what stands between the
 *   network and that credential.
 * - MCP_NO_AUTH=true opts out of the token, but only for configurations that
 *   cannot be reached beyond this machine: a loopback bind with no extra
 *   allowed hostnames (extra hostnames imply a reverse proxy in front).
 * - Non-loopback binds require MCP_ALLOWED_HOSTS so Host-header validation
 *   (DNS-rebinding protection) knows what to accept.
 */
export function resolveHttpConfig(
  env: NodeJS.ProcessEnv = process.env
): HttpConfig {
  const host = env.MCP_HTTP_HOST?.trim() || DEFAULT_HOST;
  const port = resolvePort(env.MCP_HTTP_PORT);
  const path = resolvePath(env.MCP_HTTP_PATH);
  const token = env.MCP_SERVER_TOKEN?.trim() || undefined;
  const allowedHosts = resolveAllowedHosts(env.MCP_ALLOWED_HOSTS);
  const isLoopback = LOOPBACK_HOSTS.has(host);

  if (!isLoopback && !allowedHosts) {
    throw new Error(
      `Binding to non-loopback host "${host}" requires MCP_ALLOWED_HOSTS ` +
        `(comma-separated hostnames, e.g. MCP_ALLOWED_HOSTS=mcp.example.com) ` +
        `so DNS-rebinding protection knows which Host headers to accept.`
    );
  }

  if (!token) {
    if (env.MCP_NO_AUTH?.trim().toLowerCase() !== "true") {
      throw new Error(
        "MCP_SERVER_TOKEN is required for the HTTP transport. Set it, or " +
          "opt out for loopback-only use with MCP_NO_AUTH=true."
      );
    }
    if (!isLoopback) {
      throw new Error(
        `MCP_NO_AUTH=true is only allowed on loopback hosts. ` +
          `Set MCP_SERVER_TOKEN to bind to "${host}".`
      );
    }
    if (allowedHosts) {
      throw new Error(
        "MCP_NO_AUTH=true cannot be combined with MCP_ALLOWED_HOSTS. " +
          "Extra allowed hostnames imply the server is reachable through a " +
          "proxy, which requires MCP_SERVER_TOKEN."
      );
    }
  }

  return { host, port, path, token, allowedHosts };
}

/**
 * Builds the Express app for the Streamable HTTP transport. Does not listen;
 * the caller owns the listener (and tests bind to an ephemeral port).
 *
 * The transport is stateless: every POST gets a fresh server + transport
 * pair, so the endpoint scales horizontally with no session affinity. All
 * GrowthBook tools are request/response; in-flight progress notifications
 * are delivered on the request's own stream.
 */
export function createHttpApp(
  config: HttpConfig,
  createServer: () => McpServer
): Express {
  const app = express();

  // Health endpoint first: reachable by infrastructure probes regardless of
  // Host header or auth. Returns no body — nothing to leak.
  app.get("/health", (_req, res) => {
    res.sendStatus(200);
  });

  // DNS-rebinding protection (single layer, at the HTTP edge). Host header
  // hostnames are validated port-agnostically by the SDK middleware.
  app.use(
    config.allowedHosts
      ? hostHeaderValidation(config.allowedHosts)
      : localhostHostValidation()
  );
  app.use(express.json());

  if (config.token) {
    app.use(config.path, requireBearerToken(config.token));
  }

  app.post(config.path, async (req, res) => {
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless mode
    });

    // "close" fires once the response completes (or the client disconnects
    // mid-stream), so every request cleans up its own pair. Close failures
    // must not become unhandled rejections.
    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error("Error handling MCP request:", error);
      if (!res.headersSent) {
        sendJsonRpcError(res, 500, -32603, "Internal server error");
      }
    }
  });

  const methodNotAllowed = (_req: Request, res: Response) => {
    sendJsonRpcError(
      res,
      405,
      -32000,
      "Method not allowed. This MCP endpoint is stateless; send POST requests."
    );
  };
  app.get(config.path, methodNotAllowed);
  app.delete(config.path, methodNotAllowed);

  return app;
}

function resolvePort(raw: string | undefined): number {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return DEFAULT_PORT;
  }
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `MCP_HTTP_PORT must be an integer between 1 and 65535. Received "${raw}".`
    );
  }
  return port;
}

function resolvePath(raw: string | undefined): string {
  const path = raw?.trim() || DEFAULT_PATH;
  // Express 5 compiles route strings through path-to-regexp, where characters
  // like ?, +, (, ), {, } change routing or throw with a cryptic stack.
  // Restrict to an unambiguous charset instead of crashing later.
  if (!/^\/[A-Za-z0-9\-._/]*$/.test(path)) {
    throw new Error(
      `MCP_HTTP_PATH must start with "/" and contain only letters, digits, ` +
        `"-", "_", "." and "/". Received "${raw}".`
    );
  }
  if (path === "/health") {
    throw new Error(
      'MCP_HTTP_PATH cannot be "/health"; that path is reserved for the ' +
        "unauthenticated health endpoint."
    );
  }
  return path;
}

function resolveAllowedHosts(raw: string | undefined): string[] | undefined {
  const hosts = raw
    ?.split(",")
    .map((host) => host.trim())
    .filter(Boolean);

  for (const host of hosts ?? []) {
    // Host-header validation compares hostnames (no ports), and URL parsing
    // yields IPv6 addresses in bracket form. Reject entries that can never
    // match instead of letting every request 403.
    const isBracketedIpv6 = host.startsWith("[") && host.endsWith("]");
    if (host.includes(":") && !isBracketedIpv6) {
      throw new Error(
        `MCP_ALLOWED_HOSTS entries must be hostnames without ports, with ` +
          `IPv6 addresses in brackets (e.g. "[::1]"). Received "${host}".`
      );
    }
  }

  return hosts?.length ? hosts : undefined;
}

/**
 * Bearer-token middleware. Compares sha256 digests with timingSafeEqual so
 * the comparison is constant-time and length differences don't short-circuit.
 */
function requireBearerToken(token: string) {
  const expected = sha256(token);
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    // The auth scheme is case-insensitive (RFC 9110 §11.1).
    const provided = /^bearer /i.test(header ?? "")
      ? header!.slice("Bearer ".length)
      : undefined;

    if (provided && timingSafeEqual(sha256(provided), expected)) {
      next();
      return;
    }

    sendJsonRpcError(res, 401, -32001, "Unauthorized");
  };
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function sendJsonRpcError(
  res: Response,
  status: number,
  code: number,
  message: string
) {
  res.status(status).json({
    jsonrpc: "2.0",
    error: { code, message },
    id: null,
  });
}
