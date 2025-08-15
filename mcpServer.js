import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import z from "zod";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import axios from "axios";

const userToken = { token: null };

const server = new McpServer({
    name: "Safe_Zone",
    version: "1.0.0"
})

const GetReportsSchema = z.object({
    bbox: z.array(z.number()).length(4, 'bbox must be [minLon,minLat,maxLon,maxLat]'),
    since: z.union([z.string().datetime(), z.date()]).optional(),
});

const PostReportsSchema = z.object({
    type: z.enum(['camp', 'medical_tent', 'water_point', 'latrine', 'hazard', 'checkpoint']),
    status: z.string().optional().default("unknown"),
    attrs: z.record(z.any()).default({}),
    note: z.string().optional().default(""),
    coords: z.object({lon: z.number().min(-180).max(180), lat: z.number().min(-90).max(90)})
})

server.tool("set-user-token", "Save a JWT for subsequent calls", 
    z.object({token: z.string()}),
    async({token}) => {
        userToken.token = token
        return { content: [{ type: 'text', text: 'Token saved' }] }
    }
)

server.tool("get-reports", "Get all the approved reports in a bounding box (a user's screen)", 
    GetReportsSchema, 
    async({bbox, since}) => {
    try {
        const params = {
            bbox: bbox.join(","), // backend expects comma-separated string
            ...(since && {
              since: typeof since === "string" ? since : since.toISOString(),
            }),
        };
        const {data} = await axios.get(`${process.env.API_BASE_URL}/reports`, {params})
        return {
            content:[
                {type: 'json', data}
            ]
        }
    } catch (error) {
        return {
            content: [
                {type: 'text', text: `Failed to retrieve reports`}
            ]
        }
    }
})

server.tool("post-reports", "Post a report (requires user token set via set-user-token)", 
    PostReportsSchema, 
    async({type, status, attrs, note, coords}) => {
    try {

        if (!userToken.token) {
            return {
              isError: true,
              content: [{ type: 'text', text: "No user token set. Call set-user-token first." }]
            };
        }

        const body = { type, status, attrs, note, coords };

        const {data} = await axios.post(`${process.env.API_BASE_URL}/reports`, 
            body,
            {
                headers: 
                {'Content-Type': 'application/json',
                'Authorization': `Bearer ${userToken.token}`}
            })
        return {
            content:[
                {type: 'json', data}
            ]
        }
    } catch (error) {
        const status = error?.response?.status;
        const msg = status === 401
        ? "Unauthorized: token missing/expired. Please call set-user-token again."
        : status === 403
          ? "Forbidden: user lacks permission."
          : `Failed to post report: ${error?.message || 'unknown error'}`;
        return {
            isError: true,
            content: [
                {type: 'text', text: msg}
            ]
        }
    }
})

server.tool("pending-reports", "Get all the pending reports in a bounding box - admin authentication required", 
    async() => {
    try {
        if (!userToken.token) {
            return {
              isError: true,
              content: [{ type: 'text', text: "No user token set. Call set-user-token first." }]
            };
        }
        const {data} = await axios.get(`${process.env.API_BASE_URL}/reports/pending`, {
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${userToken.token}`
            }
        })
        return {
            content:[
                {type: 'json', data}
            ]
        }
    } catch (error) {
        return {
            content: [
                {type: 'text', text: `Failed to retrieve pending reports`}
            ]
        }
    }
})

server.tool("approve-report", "Approve a pending report by ID (requires a mod JWT set via set-user-token).", 
    z.object({id: z.string()}),
    async({id}) => {
        try {
            if (!userToken.token) {
                return {
                  isError: true,
                  content: [{ type: 'text', text: "No user token set. Call set-user-token first." }]
                };
            }
            const {data} = await axios.post(`${process.env.API_BASE_URL}/reports/${id}/approve`, null, {
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${userToken.token}`
                }
            })
            return {
                content:[
                    {type: 'json', data}
                ]
            }

        } catch (error) {
            const status = error?.response?.status;
            const msg =
            status === 401
            ? "Unauthorized/expired token. Run set-user-token again."
            : status === 403
                ? "Forbidden: token is not a moderator."
                : status === 404
                ? "Report not found."
                : `Approve failed: ${error?.message || "unknown error"}`;
            return {
                content: [
                    {type: 'text', text: `Failed to approve report ${id}`}
                ]
            }
        }
    }
)


async function main() {
    // const transport = new StreamableHTTPServerTransport({
    //     host: '0.0.0.0',
    //     port: Number(process.env.MCP_PORT || 3001),
    //     path: '/sse',
    // })
    const transport = new StdioServerTransport()
    await server.connect(transport)
    console.log(`MCP server listening on http://localhost:${process.env.MCP_PORT || 3001}/mcp`);
}

main()