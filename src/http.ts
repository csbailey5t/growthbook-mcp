#!/usr/bin/env node

import { createHttpApp, resolveHttpConfig } from "./http-server.js";
import { createGrowthBookMcpServer, getGrowthBookMcpConfig } from "./server.js";

function loadConfig() {
  try {
    return {
      mcpConfig: getGrowthBookMcpConfig(),
      httpConfig: resolveHttpConfig(),
    };
  } catch (error) {
    // Configuration errors are refusals with actionable messages — print
    // them cleanly instead of a stack trace.
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

const { mcpConfig, httpConfig } = loadConfig();
const app = createHttpApp(httpConfig, () =>
  createGrowthBookMcpServer(mcpConfig)
);

const listener = app.listen(httpConfig.port, httpConfig.host, () => {
  const displayHost = httpConfig.host.includes(":")
    ? `[${httpConfig.host}]`
    : httpConfig.host;
  const authMode = httpConfig.token
    ? "bearer token"
    : "disabled (loopback only)";
  console.error(
    `GrowthBook MCP HTTP server listening at http://${displayHost}:${httpConfig.port}${httpConfig.path} (auth: ${authMode})`
  );
});

listener.on("error", (error: Error) => {
  console.error("Failed to start MCP HTTP server:", error);
  process.exit(1);
});

function shutdown(signal: NodeJS.Signals) {
  console.error(`Received ${signal}, shutting down MCP HTTP server...`);
  listener.close(() => {
    process.exit(0);
  });
  // In-flight SSE streams can hold the listener open; don't wait forever.
  setTimeout(() => process.exit(0), 5_000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
