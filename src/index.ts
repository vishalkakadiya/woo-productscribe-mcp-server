#!/usr/bin/env node
/**
 * ProductScribe MCP Server
 * AI-powered WooCommerce product content generator and SEO optimizer.
 * Tools run through Claude — no separate AI API needed.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express from "express";

import { WooCommerceClient } from "./services/woocommerce.js";
import { registerAuditTool } from "./tools/audit.js";
import { registerAnalyzeBrandVoiceTool } from "./tools/voice.js";
import { registerGenerateTool } from "./tools/generate.js";
import { registerSeoOptimizeTool } from "./tools/seo.js";
import { registerGenerateMetaTool } from "./tools/meta.js";
import { registerBulkApplyTool } from "./tools/bulk.js";
import { registerTranslateTool } from "./tools/translate.js";

function createServer(): McpServer {
  return new McpServer({
    name: "productscribe-mcp-server",
    version: "1.0.0",
  });
}

function registerAllTools(server: McpServer, woo: WooCommerceClient): void {
  registerAuditTool(server, woo);
  registerAnalyzeBrandVoiceTool(server, woo);
  registerGenerateTool(server, woo);
  registerSeoOptimizeTool(server, woo);
  registerGenerateMetaTool(server, woo);
  registerBulkApplyTool(server, woo);
  registerTranslateTool(server, woo);
}

async function runStdio(): Promise<void> {
  validateEnv();

  const woo = new WooCommerceClient();
  const server = createServer();
  registerAllTools(server, woo);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("ProductScribe MCP server running via stdio");
}

async function runHttp(): Promise<void> {
  validateEnv();

  const woo = new WooCommerceClient();
  const app = express();
  app.use(express.json());

  app.post("/mcp", async (req, res) => {
    const server = createServer();
    registerAllTools(server, woo);

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on("close", () => transport.close());
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", server: "productscribe-mcp-server", version: "1.0.0" });
  });

  const port = parseInt(process.env.PORT ?? "3000", 10);
  app.listen(port, () => {
    console.error(`ProductScribe MCP server running on http://localhost:${port}/mcp`);
  });
}

function validateEnv(): void {
  const required = ["WC_STORE_URL", "WC_CONSUMER_KEY", "WC_CONSUMER_SECRET"];
  const missing = required.filter((key) => !process.env[key]);

  if (missing.length > 0) {
    console.error(
      `ERROR: Missing required environment variables: ${missing.join(", ")}\n\n` +
      `Set them before starting the server:\n` +
      `  export WC_STORE_URL=https://yourstore.com\n` +
      `  export WC_CONSUMER_KEY=ck_...\n` +
      `  export WC_CONSUMER_SECRET=cs_...\n`
    );
    process.exit(1);
  }
}

const transport = process.env.TRANSPORT ?? "stdio";

if (transport === "http") {
  runHttp().catch((error: unknown) => {
    console.error("Server error:", error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
} else {
  runStdio().catch((error: unknown) => {
    console.error("Server error:", error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
