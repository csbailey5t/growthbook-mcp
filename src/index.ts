#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createGrowthBookMcpServer, getGrowthBookMcpConfig } from "./server.js";

const server = createGrowthBookMcpServer(getGrowthBookMcpConfig());

// Start receiving messages on stdin and sending messages on stdout
const transport = new StdioServerTransport();

try {
  await server.connect(transport);
} catch (error) {
  console.error(error);
  process.exit(1);
}
