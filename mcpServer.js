import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import z from "zod";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const server = new McpServer({
    name: "Safe_Zone",
    version: "1.0.0"
})

server.tool


async function main() {
    const transport = new StreamableHTTPServerTransport()
    await server.connect(transport)
}

main()