import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerEnvironmentTools } from "./tools/environments.js";
import { registerExperimentTools } from "./tools/experiments/experiments.js";
import { registerFeatureTools } from "./tools/features.js";
import { registerProjectTools } from "./tools/projects.js";
import { registerSdkConnectionTools } from "./tools/sdk-connections.js";
import { getApiKey, getApiUrl, getAppOrigin } from "./utils.js";
import { registerSearchTools } from "./tools/search.js";
import { registerDefaultsTools } from "./tools/defaults.js";
import { registerMetricsTools } from "./tools/metrics.js";
import { registerFactTableTools } from "./tools/fact-tables.js";
import { registerProductAnalyticsTools } from "./tools/product-analytics.js";
import { registerExperimentPrompts } from "./prompts/experiment-prompts.js";
import packageDetails from "../package.json" with { type: "json" };

export interface GrowthBookMcpConfig {
  baseApiUrl: string;
  apiKey: string;
  appOrigin: string;
  user: string;
}

/**
 * Reads and validates GrowthBook configuration from environment variables.
 * Throws if required variables are missing.
 */
export function getGrowthBookMcpConfig(): GrowthBookMcpConfig {
  const user = process.env.GB_EMAIL;

  if (!user) {
    throw new Error("GB_EMAIL is not set in the environment variables");
  }

  return {
    baseApiUrl: getApiUrl(),
    apiKey: getApiKey(),
    appOrigin: getAppOrigin(),
    user,
  };
}

/**
 * Creates a GrowthBook MCP server with all tools and prompts registered.
 * Each transport connection requires its own server instance.
 */
export function createGrowthBookMcpServer({
  baseApiUrl,
  apiKey,
  appOrigin,
  user,
}: GrowthBookMcpConfig): McpServer {
  const server = new McpServer(
    {
      name: "GrowthBook MCP",
      version: packageDetails.version,
      title: "GrowthBook MCP",
      websiteUrl: "https://growthbook.io",
    },
    {
      instructions: `You are a helpful assistant that interacts with GrowthBook, an open source feature flagging and experimentation platform.

Key workflows:
- Feature flags: Use create_feature_flag for simple flags, then create_force_rule to add targeting conditions
- Experiments: ALWAYS call get_defaults first, then create_experiment. Experiments are created as "draft" - users must launch in GrowthBook UI
- Analysis: Use get_experiments with mode="summary" for quick insights
- Product analytics: Use list_fact_tables to find fact table IDs, then get_fact_table for columns and SQL. Use get_metrics to find fact metric IDs. Use create_metric_exploration to chart one or more fact metrics on the same exploration (metricId or metrics[]), or create_fact_table_exploration for ad-hoc aggregates with one or more series (counts, distinct units, sums).

All mutating tools require a fileExtension parameter for SDK integration guidance.`,
      capabilities: {
        tools: {},
        prompts: {},
      },
    }
  );

  registerEnvironmentTools({
    server,
    baseApiUrl,
    apiKey,
  });

  registerProjectTools({
    server,
    baseApiUrl,
    apiKey,
  });

  registerSdkConnectionTools({
    server,
    baseApiUrl,
    apiKey,
  });

  registerFeatureTools({
    server,
    baseApiUrl,
    apiKey,
    appOrigin,
    user,
  });

  registerExperimentTools({
    server,
    baseApiUrl,
    apiKey,
    appOrigin,
    user,
  });

  registerSearchTools({
    server,
  });

  registerDefaultsTools({
    server,
    baseApiUrl,
    apiKey,
  });

  registerMetricsTools({
    server,
    baseApiUrl,
    apiKey,
    appOrigin,
    user,
  });

  registerFactTableTools({
    server,
    baseApiUrl,
    apiKey,
  });

  registerProductAnalyticsTools({
    server,
    baseApiUrl,
    apiKey,
    appOrigin,
  });

  registerExperimentPrompts({
    server,
  });

  return server;
}
