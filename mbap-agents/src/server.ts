import { createServer } from "node:http";
import { agents } from "./agents/index.js";
import { route, runAgent } from "./core/agent.js";
import type { Session } from "./core/types.js";

/**
 * POST /chat {session, message, agent?, external?}  -> {agent, text}
 * One endpoint for every channel adapter (WhatsApp, email, web widget, Teams).
 * In-memory sessions: swap for Redis/DB before running more than one instance.
 */
const sessions = new Map<string, Session>();
const INTERNAL_ONLY = new Set(["cmo", "cfo", "legal"]);

createServer(async (req, res) => {
  const send = (code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.method !== "POST" || req.url !== "/chat") return send(404, { error: "not found" });
  const token = process.env.MBAP_API_TOKEN;
  if (!token || req.headers.authorization !== `Bearer ${token}`) return send(401, { error: "unauthorized (set MBAP_API_TOKEN)" });
  try {
    let raw = ""; for await (const c of req) raw += c;
    const { session: sid, message, agent: want, external } = JSON.parse(raw) as { session: string; message: string; agent?: string; external?: boolean };
    if (!sid || !message) return send(400, { error: "session and message required" });
    const s = sessions.get(sid) ?? { id: sid, actor: { kind: external ? "external" : "internal" } as Session["actor"], history: [] };
    sessions.set(sid, s);
    // External contacts can only ever reach the customer-facing agents.
    const pool = s.actor.kind === "external" ? agents.filter((a) => !INTERNAL_ONLY.has(a.id)) : agents;
    const agent = (want && pool.find((a) => a.id === want)) || (await route(pool, message));
    const r = await runAgent(agent, s, message);
    send(200, { agent: r.agent, text: r.text });
  } catch (e) { console.error(e); send(500, { error: "internal error" }); }
}).listen(Number(process.env.PORT ?? 8787), () => console.log("mbap-agents listening"));
