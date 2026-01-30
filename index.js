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
const directusFetch = async (path, method = "GET", body) => {
  const options = {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
    },
  };

  if (body !== undefined) options.body = JSON.stringify(body);

  const res = await fetch(`${DIRECTUS_URL}${path}`, options);

  if (res.status === 204) return { success: true };

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`Directus API Error (${res.status}): ${errorBody}`);
  }

  return res.json();
};

// --- Initialize MCP Server ---
const server = new McpServer({
  name: "directus-mcp-admin",
  version: "2.0.0",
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

// ==========================
//      WRITE TOOLS
// ==========================

// 4. Create Collection
server.tool(
  "create_collection",
  "Create a new collection (table) in Directus",
  {
    name: z.string().describe("Collection name (e.g. 'products')"),
    primary_key_type: z.enum(["integer", "uuid"]).default("integer"),
  },
  async ({ name, primary_key_type }) => {
    const payload = {
      collection: name,
      schema: {},
      meta: { hidden: false, icon: "box" },
      fields: [
        {
          field: "id",
          type: primary_key_type,
          schema: {
            is_primary_key: true,
            has_auto_increment: primary_key_type === "integer",
          },
        },
      ],
    };

    const data = await directusFetch("/collections", "POST", payload);
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    };
  }
);

// 5. Update Collection
server.tool(
  "update_collection",
  "Update an existing collection in Directus",
  {
    name: z.string().describe("Collection name to update"),
    data: z.string().describe("JSON string payload for collection updates"),
  },
  async ({ name, data }) => {
    let body;
    try {
      body = JSON.parse(data);
    } catch (error) {
      throw new Error(`Invalid JSON for data: ${error.message}`);
    }

    const result = await directusFetch(`/collections/${name}`, "PATCH", body);
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  }
);

// 6. Delete Collection
server.tool(
  "delete_collection",
  "Delete a collection in Directus",
  { name: z.string().describe("Collection name to delete") },
  async ({ name }) => {
    const result = await directusFetch(`/collections/${name}`, "DELETE");
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  }
);

// 7. Create Field
server.tool(
  "create_field",
  "Add a new field to a collection",
  {
    collection: z.string(),
    field_name: z.string(),
    type: z.enum(["string", "text", "integer", "boolean", "dateTime", "json"]),
    interface: z.string().optional().describe("Directus interface name"),
  },
  async ({ collection, field_name, type, interface: uiInterface }) => {
    const payload = {
      field: field_name,
      type,
      meta: {
        interface: uiInterface || "input",
        required: false,
      },
      schema: {},
    };

    const data = await directusFetch(`/fields/${collection}`, "POST", payload);
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    };
  }
);

// 8. Update Field
server.tool(
  "update_field",
  "Update an existing field in a collection",
  {
    collection: z.string(),
    field_name: z.string(),
    data: z.string().describe("JSON string payload for field updates"),
  },
  async ({ collection, field_name, data }) => {
    let body;
    try {
      body = JSON.parse(data);
    } catch (error) {
      throw new Error(`Invalid JSON for data: ${error.message}`);
    }

    const result = await directusFetch(
      `/fields/${collection}/${field_name}`,
      "PATCH",
      body
    );
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  }
);

// 9. Delete Field
server.tool(
  "delete_field",
  "Delete a field from a collection",
  {
    collection: z.string(),
    field_name: z.string(),
  },
  async ({ collection, field_name }) => {
    const result = await directusFetch(
      `/fields/${collection}/${field_name}`,
      "DELETE"
    );
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  }
);

// 10. Insert Item
server.tool(
  "insert_item",
  "Insert a new item into a collection",
  {
    collection: z.string(),
    data: z.string().describe("JSON string payload for item"),
  },
  async ({ collection, data }) => {
    let body;
    try {
      body = JSON.parse(data);
    } catch (error) {
      throw new Error(`Invalid JSON for data: ${error.message}`);
    }

    const result = await directusFetch(`/items/${collection}`, "POST", body);
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  }
);

// 11. Update Item
server.tool(
  "update_item",
  "Update an existing item in a collection",
  {
    collection: z.string(),
    id: z.union([z.string(), z.number()]).describe("Item primary key"),
    data: z.string().describe("JSON string payload for item updates"),
  },
  async ({ collection, id, data }) => {
    let body;
    try {
      body = JSON.parse(data);
    } catch (error) {
      throw new Error(`Invalid JSON for data: ${error.message}`);
    }

    const result = await directusFetch(
      `/items/${collection}/${String(id)}`,
      "PATCH",
      body
    );
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  }
);

// 12. Delete Item
server.tool(
  "delete_item",
  "Delete an item from a collection",
  {
    collection: z.string(),
    id: z.union([z.string(), z.number()]).describe("Item primary key"),
  },
  async ({ collection, id }) => {
    const result = await directusFetch(
      `/items/${collection}/${String(id)}`,
      "DELETE"
    );
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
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
