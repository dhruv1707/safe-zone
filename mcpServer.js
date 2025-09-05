import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import z from "zod";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import axios from "axios";
import jwt from "jsonwebtoken";
import express from "express";
import { randomUUID } from "crypto";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { AsyncLocalStorage } from "async_hooks";
import cors from "cors";
import dotenv from "dotenv";
import util from "node:util";
import {
  KeyFromToken,
  setPendingList,
  getPendingList,
  removeFromList,
  shortId,
  idFromIndex,
  pendingByActor,
  parseShortId,
} from "./pendingList.js";

dotenv.config();

const app = express();

const transports = {};
app.use(express.json());
app.use(
  cors({
    origin: "*", // Configure appropriately for production, for example:
    // origin: ['https://your-remote-domain.com', 'https://your-other-remote-domain.com'],
    exposedHeaders: ["Mcp-Session-Id"],
    allowedHeaders: ["Content-Type", "mcp-session-id"],
  })
);
const server = new McpServer({
  name: "safezone_server",
  version: "1.0.0",
});

const als = new AsyncLocalStorage();

const sessions = new Map();

function normalizeArgsCtx(a, b) {
  // If the first param looks like a context, swap them.
  return looksLikeCtx(a)
    ? { args: b ?? {}, ctx: a }
    : { args: a ?? {}, ctx: b };
}

function toNum(x) {
  if (x == null) return undefined;
  const v = typeof x === "string" ? parseFloat(x.trim()) : x;
  return Number.isFinite(v) ? v : undefined;
}
function extractLatLon(a) {
  if (a == null) return undefined;
  if (typeof a === "string") {
    const m = a.match(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
    return m ? { lat: +m[1], lon: +m[2] } : undefined;
  }
  if (Array.isArray(a) && a.length >= 2) {
    const la = toNum(a[0]),
      lo = toNum(a[1]);
    return la !== undefined && lo !== undefined
      ? { lat: la, lon: lo }
      : undefined;
  }
  if (typeof a === "object") {
    const cand = (lat, lon) => {
      const la = toNum(lat),
        lo = toNum(lon);
      return la !== undefined && lo !== undefined
        ? { lat: la, lon: lo }
        : undefined;
    };
    return (
      cand(a.lat, a.lon) ??
      cand(a.lat, a.lng ?? a.long ?? a.longitude) ??
      cand(a.latitude, a.longitude) ??
      cand(
        a?.center?.lat,
        a?.center?.lon ??
          a?.center?.lng ??
          a?.center?.long ??
          a?.center?.longitude
      ) ??
      cand(a?.center?.latitude, a?.center?.longitude) ??
      cand(
        a?.location?.lat,
        a?.location?.lon ??
          a?.location?.lng ??
          a?.location?.long ??
          a?.location?.longitude
      ) ??
      cand(a?.location?.latitude, a?.location?.longitude) ??
      (typeof a.text === "string" ? extractLatLon(a.text) : undefined) ??
      (typeof a.url === "string" ? extractLatLon(a.url) : undefined) ??
      (typeof a.query === "string" ? extractLatLon(a.query) : undefined) ??
      (typeof a.q === "string" ? extractLatLon(a.q) : undefined)
    );
  }
  return undefined;
}

const dump = (x) => util.inspect(x, { depth: 3, colors: false });

const looksLikeCtx = (o) =>
  !!o &&
  (typeof o?.sendRequest === "function" ||
    typeof o?.sendNotification === "function" ||
    "requestId" in o ||
    "sessionId" in o ||
    "requestInfo" in o);

const _tool = server.tool.bind(server);

server.tool = function instrumentedTool(...params) {
  const name = params[0];
  let schema, handler;

  // Support both overloads from callers
  if (typeof params[1] === "string" && typeof params[3] === "function") {
    // 4-arg legacy: (name, description, schema, handler) → downshift to 3-arg
    const description = params[1];
    schema = params[2];
    handler = params[3];
    if (schema && typeof schema.describe === "function")
      schema = schema.describe(description);
    console.log(`[TOOL-REG] ${name} (4→3 shim).`);
  } else if (typeof params[2] === "function") {
    // 3-arg modern: (name, schema, handler)
    schema = params[1];
    handler = params[2];
    console.log(`[TOOL-REG] ${name} (3-arg).`);
  } else {
    throw new Error(`instrumentedTool: unrecognized overload for ${name}`);
  }

  // One handler the SDK will call (whatever order it uses)
  return _tool(name, schema, async function universalHandler(p0, p1) {
    // Normalize param order robustly
    const firstIsCtx = looksLikeCtx(p0);
    const secondIsCtx = looksLikeCtx(p1);

    // Prefer the obvious cases first
    let ctx = firstIsCtx ? p0 : secondIsCtx ? p1 : undefined;
    let args = firstIsCtx ? p1 : p0;

    // If args is missing or still looks like ctx, try to recover raw args out of ctx
    const maybeRaw =
      (!looksLikeCtx(args) && args) ??
      ctx?.arguments ??
      ctx?.params?.arguments ??
      ctx?.tool?.arguments ??
      ctx?.requestBody?.params?.arguments ??
      als.getStore()?.rawArgsForTool;
    {
    }

    // Optional: Zod-validate if available
    if (schema?.safeParse) {
      const parsed = schema.safeParse(maybeRaw);
      if (!parsed.success) {
        console.error(`[TOOL-EXEC] ZOD FAIL for ${name}:`, parsed.error.issues);
        throw new Error("Invalid tool arguments");
      }
      args = parsed.data;
    } else {
      args = maybeRaw;
    }

    console.log(`\n[TOOL-EXEC] ${name}`);
    console.log(`[TOOL-EXEC] args:`, dump(args));
    console.log(
      `[TOOL-EXEC] ctx meta:`,
      ctx
        ? {
            sessionId: ctx.sessionId,
            requestId: ctx.requestId,
            hasSendReq: typeof ctx.sendRequest === "function",
          }
        : null
    );

    return handler(args, ctx); // ← ALWAYS call your handler as (args, ctx)
  });
};

app.post("/mcp", async (req, res) => {
  // Check for existing session ID
  const sessionId = req.headers["mcp-session-id"];
  const auth = req.get("authorization");
  const token = auth?.startsWith("Bearer ") ? auth.split(" ")[1] : undefined;
  let transport;
  console.log("Session Id: ", sessionId);

  if (sessionId) {
    const s =
      sessions.get(sessionId) ??
      (sessions.set(sessionId, {}), sessions.get(sessionId));
    if (token) {
      s.token = token;
    }
  }

  if (sessionId && transports[sessionId]) {
    // Reuse existing transport
    transport = transports[sessionId];
  } else if (!sessionId && isInitializeRequest(req.body)) {
    // New initialization request
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sessionId) => {
        // Store the transport by session ID
        transports[sessionId] = transport;
      },
      // DNS rebinding protection is disabled by default for backwards compatibility. If you are running this server
      // locally, make sure to set:
      // enableDnsRebindingProtection: true,
      // allowedHosts: ['127.0.0.1'],
    });

    // Clean up transport when closed
    transport.onclose = () => {
      if (transport.sessionId) {
        delete transports[transport.sessionId];
        sessions.delete(transport.sessionId);
      }
    };

    // ... set up server resources, tools, and prompts ...

    // Connect to the MCP server
    await server.connect(transport);
  } else {
    // Invalid request
    res.status(400).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Bad Request: No valid session ID provided",
      },
      id: null,
    });
    return;
  }
  console.log("MCP", {
    sessionId,
    method: req.body?.method,
    tool: req.body?.params?.name,
    hasAuth: !!req.get("authorization"),
  });

  if (
    req.body?.method === "tools/call" &&
    typeof req.body?.params?.name === "string"
  ) {
    // If you're using an alias shim, run it here first to rewrite to "set_user_location"
    // console.log("PRE tools/call raw:", JSON.stringify(req.body, null, 2));
    const name = req.body.params.name;
    const a = req.body.params.arguments || {};
    console.log("incoming tool call:", name, "raw args:", a);
    if (name === "set_user_location") {
      const n = extractLatLon(a);
      if (n && n.lat !== undefined && n.lon !== undefined) {
        req.body.params.arguments = { lat: n.lat, lon: n.lon }; // enforce the canonical shape
        console.log("normalized args ->", req.body.params.arguments);
      }
    }
    // console.log("PRE tools/call after normalize:", req.body.params.arguments);
  }
  if (
    req.body?.method === "tools/call" &&
    req.body.params?.name === "approve_report"
  ) {
    const a = req.body.params.arguments || {};
    const s = sessions.get(req.headers["mcp-session-id"]); // your session map

    // Map common variants to { index }
    if (a.index != null && typeof a.index === "string") {
      const m = a.index.match(/^#?(\d+)$/);
      if (m) a.index = Number(m[1]);
    }
    if (a.n != null && a.index == null) a.index = Number(a.n);
    if (a.number != null && a.index == null) a.index = Number(a.number);
    if (typeof a.index === "string") {
      const n = Number(a.index);
      if (Number.isFinite(n)) a.index = n;
    }

    // Map any single “…id” key to { id }
    if (!a.id) {
      const keys = Object.keys(a);
      const idish = keys.filter((k) =>
        k
          .toLowerCase()
          .replace(/[^a-z0-9]/g, "")
          .endsWith("id")
      );
      if (idish.length === 1) a.id = String(a[idish[0]]);
    }

    // Expand short ids like "68acf7…9efe" using your last list
    if (a.id && /…/.test(a.id) && Array.isArray(s?.pending)) {
      const m = String(a.id).match(/^([0-9a-f]{3,})…([0-9a-f]{3,})$/i);
      if (m) {
        const [, pre, suf] = m;
        const hits = s.pending.filter(
          (r) => r.id?.startsWith(pre) && r.id?.endsWith(suf)
        );
        a.id = hits.length === 1 ? hits[0].id : undefined;
      }
    }

    // Friendly default: if exactly one pending and args are {}, use index 1
    if (
      Object.keys(a).length === 0 &&
      Array.isArray(s?.pending) &&
      s.pending.length === 1
    ) {
      a.index = 1;
    }

    req.body.params.arguments = a;
    console.log("normalized approve_report args ->", req.body.params.arguments);
  }
  const rawArgsForTool =
    req.body?.method === "tools/call" ? req.body?.params?.arguments : undefined;
  console.log("req.body: ", req.body, typeof req.body?.params?.arguments?.lat);
  // Handle the request
  als.run({ sid: sessionId, rawArgsForTool }, async () => {
    await transport.handleRequest(req, res, req.body);
  });
});

const handleSessionRequest = async (req, res) => {
  const sessionId = req.headers["mcp-session-id"];
  if (!sessionId || !transports[sessionId]) {
    res.status(400).send("Invalid or missing session ID");
    return;
  }

  const transport = transports[sessionId];
  await transport.handleRequest(req, res);
};
app.get("/mcp", handleSessionRequest);
app.delete("/mcp", handleSessionRequest);

// const closedSessions = new Set();
// app.use((req, res, next) => req.path === '/mcp' ? next() : express.json()(req, res, next));

// app.use((req, _res, next) => {
//     console.log(`[TRACE] ${req.method} ${req.path} sid=${req.get('mcp-session-id')||'(none)'} auth=${!!req.get('authorization')}`);
//     next();
// });

// app.use(cors({
//     origin: "*",
//     allowedHeaders: ["Content-Type", "Authorization", "Mcp-Session-Id", "mcp-session-id"],
//     exposedHeaders: ["Mcp-Session-Id", "mcp-session-id"],
// }));

// app.all('/mcp', (req, res) => transport.handleRequest(req, res, server));

// app.post('/mcp', async (req, res) => {
//     const hdrSid   = req.get('mcp-session-id') || req.get("Mcp-Session-Id") || undefined;
//     const auth  = req.get('authorization'); // "Bearer <jwt>"
//     const token = auth?.startsWith('Bearer ') ? auth.split(' ')[1] : undefined;
//     const sid = hdrSid || randomUUID();
//     // const method = req.body?.method;
//     // // console.log("Token: ", token)
//     let body;
//     try {
//         const chunks = [];
//         for await (const ch of req) chunks.push(ch);
//         body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
//     } catch {
//         return res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
//     }
//     const method = body?.method;
//     const id = body?.id ?? null;

//     if (closedSessions.has(sid) && method !== "initialize") {
//         return res.status(404).json({ jsonrpc: "2.0", id, error: { code: -32004, message: "Session not found (closed)" }});
//     }
//     if (sid && token) sessions.set(sid, token);
//     // Make initialize idempotent per SID
//     if (method === "initialize" && sid && initCache.has(sid)) {
//         res.setHeader("Mcp-Session-Id", sid);
//         return res.status(200).json({ jsonrpc: "2.0", id, result: initCache.get(sid) });
//     }

//     if (method === 'initialize') {
//         const _end = res.end;
//         res.end = function (chunk, encoding, cb) {
//           try {
//             const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : (chunk ? String(chunk) : '');
//             if (text) {
//               const payload = JSON.parse(text);
//               if (payload?.result) {
//                 initCache.set(sid, payload.result)   // mark this SID as initialized
//               }
//             }
//           } catch { /* ignore */ }
//           return _end.call(this, chunk, encoding, cb);
//         };
//     }

//     if (method === "initialize") {
//         if (!sid) sid = randomUUID();
//         res.setHeader("Mcp-Session-Id", sid);
//     }

//     // if (sid && method === "initialize" && initializedSids.has(sid)) {
//     //     // echo the SID so client keeps using it
//     //     res.setHeader("Mcp-Session-Id", sid);
//     //     return res.status(200).json({
//     //         jsonrpc: '2.0',
//     //         id: req.body?.id ?? null,
//     //         result: { ok: true }
//     //     })
//     // }
//     // console.log("Sessions map: ", sessions)
//     als.run({ sid, token }, async () => {
//         await transport.handleRequest(req, res, body);  // terminal handler
//     });
//     // next();
// });

// app.post('/mcp', (req, res) => transport.handleRequest(req, res, req.body));

// app.get('/mcp',  (req, res) => transport.handleRequest(req, res));

// app.delete('/mcp',(req, res) => {
//     const sid = req.get("mcp-session-id") || undefined;
//     sessions.delete(sid)
//     initCache.delete(sid);
//     closedSessions.add(sid);
//     return res.sendStatus(204);
// })

app.use((req, _res, next) => {
  const m = req.body?.method;
  const name = req.body?.params?.name;
  console.log(
    `[RPC] ${m}${name ? ` (${name})` : ""} sid=${
      req.get("mcp-session-id") || "(none)"
    }`
  );
  next();
});

function sess(ctx) {
  const store = als.getStore() ?? ctx ?? {};
  const sid = store.sid;
  if (!sid) return store; // fallback if no session id
  const entry = sessions.get(sid) ?? { sid };
  // proxy so writes auto-persist
  return new Proxy(entry, {
    get(t, k) {
      return t[k];
    },
    set(t, k, v) {
      t[k] = v;
      sessions.set(sid, t);
      return true;
    },
  });
}

function coerceGetReports(input) {
  if (input == null) return {};
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      return {};
    }
  }
  console.log("input from coerce method: ", input);
  return input && typeof input === "object" ? input : {};
}

const GetReportsSchema = z.object({
  // bbox: z.array(z.number()).length(4, 'bbox must be [minLon,minLat,maxLon,maxLat]'),
  center: z.object({ lat: z.number(), lon: z.number() }).optional(),
  lat: z.coerce.number().optional(), // <-- add
  lon: z.coerce.number().optional(),
  raw: z.any().optional(),
  radius_m: z.number().positive().max(20000).default(2000),
  since: z.union([z.string().datetime(), z.date()]).optional(),
});

// const SetLocationSchema = z.union([
//     z.object({
//       lat: z.coerce.number(),
//       lon: z.coerce.number(),
//     }),
//     z.object({
//       raw: z.any(), // string "43.65,-79.38" or a WA message object/URL
//     })
// ]);
const SetLocationSchema = z.union([
  z.object({ lat: z.coerce.number(), lon: z.coerce.number() }).passthrough(),
  z.object({ raw: z.any() }).passthrough(),
]);

const PostReportsSchema = z.object({
  type: z
    .enum(["camp", "tent", "water_point", "latrine", "hazard", "checkpoint"])
    .describe(
      "The type of essential service. The user can choose any of the above. Prompt the user to choose any of these."
    ),
  status: z
    .string()
    .optional()
    .default("unknown")
    .describe(
      `The current status of the service given through "type". Eg: active or pending.`
    ),
  attrs: z.record(z.any()).default({}).optional(),
  note: z.string().optional().default(""),
  coords: z
    .object({
      lon: z.number().min(-180).max(180),
      lat: z.number().min(-90).max(90),
    })
    .optional()
    .describe(
      `The location where the service/report is located. The location is given as: "{lon, lat}"`
    ),
});

const ApproveArgs = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .describe(
        `Report id. Accepts short form of the id like "68acf7…9efe" or "68acf7...9efe".`
      )
      .optional(),
    index: z.coerce
      .number()
      .int()
      .min(1)
      .describe("1-based index from the most recent pending list.")
      .optional(),
  })
  .default({});

server.tool(
  "validate",
  "Validate token and return phone digits (e.g., 14165551234).",
  z.object({}).optional(),
  async (_args, ctx) => {
    // const store = als.getStore() || {};
    // const sid   = store.sid;
    // const token = store.token
    const s = sess(ctx); // -> looks up by ALS store sid or ctx.sid
    const token = s.token ?? ctx?.token;
    console.log("Sid: ", s);
    // const token = sid ? sessions.get(sid) : undefined;
    console.log("[validate] invoked; token len:", token, s);
    try {
      const payload = jwt.decode(token, process.env.JWT_SECRET, {
        algorithms: ["HS256"],
        scope: "mcp",
      });
      console.log("Payload: ", payload);
      const phone_digits = String(payload.sub || "").replace(/\D/g, "");
      console.log("Phone digits: ", phone_digits);
      if (!phone_digits) {
        await als.disable();
        return {
          isError: true,
          content: [{ type: "text", text: "phone_digits missing" }],
        };
      }
      sess(ctx).token = token;
      console.log("Almost about to end");
      return { content: [{ type: "text", text: phone_digits }] };
    } catch (error) {
      await als.disable();
      return {
        isError: true,
        content: [{ type: "text", text: "invalid/expired token" }],
      };
    }
  }
);

const SetLocationArgs = z
  .object({
    lat: z.coerce.number().optional(),
    lon: z.coerce.number().optional(),
    // keep schema simple for JSON-schema conversion; parse fancy stuff in code
    raw: z.string().optional(),
  })
  .describe(
    `Save the user's current location.
  YOU MUST provide either:
  - {"lat": <number>, "lon": <number>}
  - {"raw": <"lat,lon" string OR the WhatsApp message object/URL>}
  If you don't have coordinates, DO NOT call this tool—ask the user to share a location pin first.`
  );

server.tool("set_user_location", SetLocationArgs, async (args, ctx) => {
  console.log("args: ", args);
  // const { args, ctx } = normalizeArgsCtx(maybeArgs, maybeCtx);
  // console.log("[set_user_location] param0 keys:", Object.keys(maybeArgs || {}));
  // console.log("[set_user_location] param1 keys:", Object.keys(maybeCtx   || {}));
  // console.log("[set_user_location] looksLikeCtx(param0)?", looksLikeCtx(maybeArgs));

  // console.log("[set_user_location] a:", args);
  // console.log("[set_user_location] argsIn typeof:", typeof args, "argsIn:", args);
  const s = sess(ctx);
  let lat = Number.isFinite(args?.lat) ? Number(args?.lat) : undefined;
  let lon = Number.isFinite(args?.lon) ? Number(args?.lon) : undefined;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    const source = "raw" in args ? args.raw : args;
    console.log("source: ", source);
    const loc = extractLatLon(source);
    console.log("loc from extracLatLon: ", loc);
    if (loc) {
      if (!Number.isFinite(lat)) lat = loc.lat;
      if (!Number.isFinite(lon)) lon = loc.lon;
    }
  }
  console.log("=> lat:", lat, "lon:", lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `Couldn't read a location. Pass {"lat": <num>, "lon": <num>} or {"raw": "43.651,-79.383" / message / URL}.`,
        },
      ],
    };
  }
  s.lastLoc = { lat, lon, at: Date.now() };
  console.log("s from set-user-location tool", s);
  return { content: [{ type: "text", text: "Location saved." }] };
});

server.tool(
  "set_user_token",
  "Save a JWT for subsequent calls",
  z.object({ token: z.string() }),
  async ({ token }, ctx) => {
    const s = sess(ctx);
    s.token = token;
    return { content: [{ type: "text", text: "Token saved" }] };
  }
);

server.tool(
  "get_reports",
  `Get approved reports within a radius (meters).
If "center" is omitted, use the most recent saved location from set_user_location.
If you have a message or URL containing coordinates, pass it in "raw".
If you have neither saved location nor coords, DO NOT call this tool—ask the user for a pin or call set_user_location first.`,
  GetReportsSchema,
  async (input, ctx) => {
    try {
      console.log("[get_reports] raw input type:", typeof input, "raw:", input);
      const { center, raw, radius_m, since } = coerceGetReports(input);
      console.log("[get_reports] normalized:", {
        center,
        raw,
        radius_m,
        since,
      });
      const s = sess(ctx);
      const source = center ?? raw ?? s.lastLoc;
      const c = extractLatLon(source);
      console.log("s from get-reports tool", s, c);
      if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "No location found. Call set_user_location with {lat,lon} or {raw}, or provide 'center'/'raw' here.",
            },
          ],
        };
      }

      console.log("c.lat check: ", Number.isFinite(c.lat));
      if (raw) s.lastLoc = { lat: c.lat, lon: c.lon, at: Date.now() };

      const latDelta = radius_m / 111320;
      const lonDelta = radius_m / (111320 * Math.cos((c.lat * Math.PI) / 180));

      const bbox = [
        c.lon - lonDelta,
        c.lat - latDelta,
        c.lon + lonDelta,
        c.lat + latDelta,
      ];
      console.log("bbox from get_reports: ", bbox);
      const params = {
        bbox: bbox.join(","), // backend expects comma-separated string
        ...(since && {
          since: typeof since === "string" ? since : since.toISOString(),
        }),
      };
      if (!s.token) {
        return {
          isError: true,
          content: [
            { type: "text", text: "Not linked. Run /mcp connect again." },
          ],
        };
      }
      const { data } = await axios.get(
        `${process.env.API_BASE_URL}/api/reports`,
        { params, headers: { Authorization: `Bearer ${s.token}` } }
      );
      const payload = {
        features: data,
        message: `✅ Found ${
          Array.isArray(data) ? data.length : data?.length ?? 0
        } pending reports. Returning JSON.`,
      };
      return {
        isError: false,
        content: [
          {
            type: "text",
            text: "```json\n" + JSON.stringify(payload) + "\n```",
          },
        ],
      };
    } catch (error) {
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to retrieve reports` }],
      };
    }
  }
);

server.tool(
  "post_reports",
  "Post a report with type, status and location being required, but attrs and note being optional. " +
    "If the required args are not provided prompt the user to give those arguments - namely type, status and location. " +
    "If the location is not provided use the last saved location and if that's not there too, prompt the user to send his location." +
    "Once the user passes a location always put it in the form of what's expected in the schema aka 'coords' object.",
  PostReportsSchema,
  async ({ type, status, attrs, note, coords }, ctx) => {
    try {
      const s = sess(ctx);
      console.log("s from post-reports: ", s);
      if (!s.token) {
        return {
          isError: true,
          content: [
            { type: "text", text: "Not linked. Run /mcp connect again." },
          ],
        };
      }
      const loc = coords ?? s.lastLoc;
      if (!loc?.lat || !loc?.lon) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "I need a location. Share your location or run set-location first.",
            },
          ],
        };
      }
      if (!type || !status) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text:
                "To create a report, I need:\n• type (e.g., 'hazard', 'medical', 'camp', ...)\n• status (e.g., 'active', 'resolved')\n" +
                "Optionally: attrs (JSON), note (string).",
            },
          ],
        };
      }
      const body = {
        type,
        status,
        attrs: attrs ?? {},
        note: note ?? "",
        coords: { lat: loc.lat, lon: loc.lon },
      };

      const { data } = await axios.post(
        `${process.env.API_BASE_URL}/api/reports`,
        body,
        {
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${s.token}`,
          },
        }
      );
      const payload = {
        features: data,
        message: `Report created with the following attributes: ${data}`,
      };
      return {
        content: [
          {
            type: "text",
            text: "```json\n" + JSON.stringify(payload) + "\n```",
          },
        ],
      };
    } catch (error) {
      const status = error?.response?.status;
      const msg =
        status === 401
          ? "Unauthorized: token missing/expired. Please call set-user-token again."
          : status === 403
          ? "Forbidden: user lacks permission."
          : `Failed to post report: ${error?.message || "unknown error"}`;
      return {
        isError: true,
        content: [{ type: "text", text: msg }],
      };
    }
  }
);

server.tool(
  "pending_reports",
  "Admin-only: fetch the moderation queue (pending reports). " +
    "No arguments. Authentication is handled automatically via the Bearer token from /mcp connect. " +
    "Always call this directly when the user asks for pending/moderation queue. " +
    "If the result says 401/403, tell the user they need to reconnect as an admin.",
  z.object({}).optional().nullable().default({}),
  async (_, ctx) => {
    try {
      const s = sess(ctx);
      console.log("s from pending reports: ", s);
      if (!s.token) {
        return {
          isError: true,
          content: [
            { type: "text", text: "Not linked. Run /mcp connect again." },
          ],
        };
      }
      console.log("pending-reports called", {
        sid: sess(ctx)?.sessionId,
        hasToken: !!sess(ctx)?.token,
      });
      const decoded = jwt.decode(s.token, process.env.JWT_SECRET);
      const role = decoded.role;
      s.role = role;
      console.log("Role: ", role);
      if (role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Admin access required to view the pending reports",
            },
          ],
        };
      }
      const { data } = await axios.get(
        `${process.env.API_BASE_URL}/api/reports/pending`,
        {
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${s.token}`,
          },
        }
      );
      // const preview = data.features.slice(0, 10).map((r, i) => {
      //     const id  = r.id || r._id || "?";
      //     const sid = String(id).slice(0, 8);
      //     return `${i + 1}) ${r.type ?? "report"} (${r.status ?? "pending"}) — id: ${id}`;
      //   }).join("\n");
      const ids = (data.features ?? [])
        .map((r) => String(r.id ?? r._id ?? ""))
        .filter(Boolean);

      const key = KeyFromToken(s.token, decoded);
      setPendingList(key, ids);

      const lines = (data.features ?? [])
        .slice(0, 10)
        .map((r, i) => {
          const id = ids[i];
          const title = String(r.type ?? "report");
          const status = String(r.status ?? "pending");
          return `${i + 1}) ${title} (${status}) — ID: ${shortId(id)}`;
        })
        .join("\n");

      console.log("Data from pending reports: ", data, data.features.length);
      return {
        isError: false,
        content: [
          {
            type: "text",
            text: `✅ Found ${data.features.length} pending reports.\n${
              lines || "(no items)"
            }\n\n If you want to approve/reject any report reply with the id (preferred), or say: approve report #<number>.`,
          },
        ],
      };
    } catch (error) {
      console.log(error);
      const status =
        error?.response?.status ?? // Axios
        error?.status ?? // some libs
        error?.statusCode ?? // Node/http
        null;
      if (status === 401) {
        return {
          isError: true,
          content: [{ type: "text", text: "Please login first as an admin." }],
        };
      } else if (status === 403) {
        return {
          isError: true,
          content: [{ type: "text", text: "Forbidden: admin role required." }],
        };
      }
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to retrieve pending reports` }],
      };
    }
  }
);

server.tool(
  "approve_report",
  `Approve a pending report. Args: {id?: string, index?: number}. Prefer "index". Do NOT pass truncated IDs.
    Examples:
     • "approve report #2" → { index: 2 }
     • "approve the first report" → { index: 1 }
     • "approve id 0123abcd..." → { id: "0123abcd..." }
    `,
  ApproveArgs,
  async ({ id, index }, ctx) => {
    try {
      const s = sess(ctx);
      console.log("s from approve_report: ", s);

      if (!s.token) {
        return {
          isError: true,
          content: [
            { type: "text", text: "Not linked. Run /mcp connect again." },
          ],
        };
      }
      const decoded = jwt.decode(s.token, process.env.JWT_SECRET);
      const key = KeyFromToken(s.token, decoded);
      const list = getPendingList(key) || [];
      console.log("list from the key: ", list);
      let reportId = id?.trim();
      if (id) {
        const short = parseShortId(id);
        if (short) {
          const matches = list.filter(
            (el) => el.startsWith(short.pre) && el.endsWith(short.suf)
          );
          if (matches.length === 1) {
            id = matches[0];
          } else if (matches.length === 0) {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: `No pending report with id ${id}. Get your pending list of reports again.`,
                },
              ],
            };
          } else {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: "Please give the report # or the id to be approved.",
                },
              ],
            };
          }
        }
      }

      if (!id && index != null) {
        id = idFromIndex(list, index);
        if (!id)
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `No pending report at #${index}. Run "pending reports" again.`,
              },
            ],
          };
      }

      if (!id) {
        return {
          isError: true,
          content: [{ type: "text", text: `Missing report id/index.` }],
        };
      }

      // id = Number(id)

      console.log("Report id: ", id, typeof id);
      const role = decoded.role;
      s.role = role;
      console.log("Role: ", role);
      if (s.role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Admin access required to approve the pending report: ${id}`,
            },
          ],
        };
      }
      console.log(
        "POST approve: ",
        `${process.env.API_BASE_URL}/api/reports/${encodeURIComponent(
          id
        )}/approve`
      );

      const { data } = await axios.post(
        `${process.env.API_BASE_URL}/api/reports/${encodeURIComponent(
          id
        )}/approve`,
        undefined,
        {
          headers: {
            Authorization: `Bearer ${s.token}`,
          },
        }
      );
      console.log("Data from approve report endpoint: ", data);
      removeFromList(key, id);

      return {
        isError: false,
        content: [
          {
            type: "text",
            text: `✅ Approved report ${
              index ? `#${index}` : `ID ${shortId(id)}`
            }.`,
          },
        ],
      };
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
          { type: "text", text: `Failed to approve report ${shortId(id)}` },
        ],
      };
    }
  }
);

// const transport = new StreamableHTTPServerTransport({
//     sessionIdGenerator: () => randomUUID(),      // required for sessioned servers
//     onsessioninitialized: (sid) => {
//         initializedSids.add(sid);
//         console.log("[session] initialized:", sid);
//     },
//     // Optional hardening while local:
//     // enableDnsRebindingProtection: true,
//     // allowedHosts: ['127.0.0.1','localhost'],
// });
// await server.connect(transport);

const PORT = Number(process.env.MCP_PORT || 3001);

app.listen(PORT, () => {
  console.log(`MCP server running on port ${PORT}`);
});

app.get("/mcp/health", (_req, res) => res.send("OK"));

// async function main() {
//     console.log(process.env.MCP_PORT)
//     const transport = new StreamableHTTPServerTransport({
//         host: '127.0.0.1',
//         port: process.env.MCP_PORT || 3001,
//         path: '/mcp',
//     })
//     // const transport = new StdioServerTransport()
//     await server.connect(transport)
//     console.log(`MCP server listening on http://127.0.0.1:${process.env.MCP_PORT || 3001}/mcp`);
//     process.stdin.resume();
// }
// main().catch(err => (console.error('[boot error]', err), process.exit(1)));
