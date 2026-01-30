import express from "express";
import fetch from "node-fetch";
import dotenv from "dotenv";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { z } from "zod"; // Used for schema validation

dotenv.config();

const app = express();
const DIRECTUS_URL = process.env.DIRECTUS_URL;
const TOKEN = process.env.DIRECTUS_TOKEN;

// --- Helper Function ---
const directusFetch = async (path) => {
  const res = await fetch(`${DIRECTUS_URL}${path}`, {
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
    },
  });
  if (!res.ok) throw new Error(`Directus API Error: ${res.statusText}`);
  return res.json();
};

// --- Initialize MCP Server ---
const server = new McpServer({
  name: "directus-mcp",
  version: "1.0.0",
});

// --- Register Tools ---

// 1. List Collections
server.tool(
  "list_collections",
  "List all Directus collections",
  {}, // No arguments
  async () => {
    const data = await directusFetch("/collections");
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    };
  }
);

// 2. Get Collection Schema
server.tool(
  "get_collection_schema",
  "Get schema for a Directus collection",
  { collection: z.string() },
  async ({ collection }) => {
    const data = await directusFetch(`/fields/${collection}`);
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    };
  }
);

// 3. Query Items
server.tool(
  "query_items",
  "Query items from a Directus collection",
  { 
    collection: z.string(),
    limit: z.number().optional().default(5)
  },
  async ({ collection, limit }) => {
    const data = await directusFetch(`/items/${collection}?limit=${limit}`);
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    };
  }
);

// --- SSE Transport Setup ---
// This variable holds the transport for the active connection
let transport;

app.get("/sse", async (req, res) => {
  transport = new SSEServerTransport("/messages", res);
  await server.connect(transport);
});

app.post("/messages", async (req, res) => {
  if (transport) {
    await transport.handlePostMessage(req, res);
  } else {
    res.status(400).json({ error: "No active SSE connection" });
  }
});

// --- Start Server ---
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Directus MCP Server running on port ${PORT}`);
  console.log(`SSE Endpoint: http://localhost:${PORT}/sse`);
});