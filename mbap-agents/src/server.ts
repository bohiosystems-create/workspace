import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { agents } from "./agents/index.js";
import { route, runAgent } from "./core/agent.js";
import { runDueReports, runReport, startScheduler } from "./core/reports.js";
import { ALL_AGENT_IDS, getSettings, saveSettings, setReportFormat, undoReportFormat } from "./core/settings.js";
import { speechToText, textToSpeech, voiceEnabled } from "./core/voice.js";
import type { AgentId, Session } from "./core/types.js";

/**
 * Control panel + API. Run: MBAP_API_TOKEN=... npm run serve, open http://localhost:8787
 *   GET  /                          control panel (static)
 *   GET  /api/state                 agents + settings
 *   POST /api/agents/:id            {enabled?, report?:{enabled?, time?, format?}, undoFormat?}
 *   POST /api/settings              {ownerEmail?}
 *   POST /api/chat                  {session, message, agent?, external?}   (also at /chat for channel adapters)
 *   POST /api/reports/:id/run       send that agent's report now
 *   POST /api/cron/reports          run any reports that are due (for an external cron)
 *   POST /api/stt  (audio body)     ElevenLabs speech-to-text
 *   POST /api/tts  {text}           ElevenLabs text-to-speech (audio/mpeg)
 * Sessions are in memory: use Redis/DB before running more than one instance.
 */
const here = dirname(fileURLToPath(import.meta.url));
const sessions = new Map<string, Session>();
const INTERNAL_ONLY = new Set(["cmo", "cfo", "legal"]);

const json = (res: ServerResponse, code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
async function readBody(req: IncomingMessage, limit = 10_000_000): Promise<Buffer> {
  const chunks: Buffer[] = []; let n = 0;
  for await (const c of req) { n += (c as Buffer).length; if (n > limit) throw new Error("body too large"); chunks.push(c as Buffer); }
  return Buffer.concat(chunks);
}
function authed(req: IncomingMessage): boolean {
  const token = process.env.MBAP_API_TOKEN; if (!token) return false;
  const got = Buffer.from(String(req.headers.authorization ?? "")), want = Buffer.from(`Bearer ${token}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://x");
    const path = url.pathname;
    if (req.method === "GET" && (path === "/" || path === "/index.html")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(readFileSync(join(here, "..", "ui", "index.html")));
    }
    if (!authed(req)) return json(res, 401, { error: process.env.MBAP_API_TOKEN ? "unauthorized" : "set MBAP_API_TOKEN to enable the API" });

    const s = getSettings();
    if (req.method === "GET" && path === "/api/state") {
      return json(res, 200, { ownerEmail: s.ownerEmail, timezone: s.timezone, voice: voiceEnabled(),
        agents: agents.map((a) => ({ id: a.id, name: a.name, audience: a.customerFacing ? "customer-facing" : "internal", model: a.model, tools: a.tools.length, ...s.agents[a.id] })) });
    }
    if (req.method === "POST" && path === "/api/settings") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}") as { ownerEmail?: string };
      if (b.ownerEmail !== undefined) { if (b.ownerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.ownerEmail)) return json(res, 400, { error: "invalid email" }); s.ownerEmail = b.ownerEmail; saveSettings(); }
      return json(res, 200, { ownerEmail: s.ownerEmail });
    }
    const m = /^\/api\/agents\/([a-z-]+)$/.exec(path);
    if (req.method === "POST" && m) {
      const id = m[1] as AgentId; if (!ALL_AGENT_IDS.includes(id)) return json(res, 404, { error: "unknown agent" });
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}") as { enabled?: boolean; undoFormat?: boolean; report?: { enabled?: boolean; time?: string; format?: string } };
      const c = s.agents[id];
      if (typeof b.enabled === "boolean") c.enabled = b.enabled;
      if (typeof b.report?.enabled === "boolean") c.report.enabled = b.report.enabled;
      if (b.report?.time) { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.report.time)) return json(res, 400, { error: "time must be HH:MM" }); c.report.time = b.report.time; }
      if (typeof b.report?.format === "string" && b.report.format.trim().length >= 20) setReportFormat(id, b.report.format);
      if (b.undoFormat) undoReportFormat(id);
      saveSettings();
      return json(res, 200, c);
    }
    const r = /^\/api\/reports\/([a-z-]+)\/run$/.exec(path);
    if (req.method === "POST" && r) {
      const id = r[1] as AgentId; if (!ALL_AGENT_IDS.includes(id)) return json(res, 404, { error: "unknown agent" });
      const out = await runReport(id); return json(res, 200, { sent: true, subject: out.subject, preview: out.markdown });
    }
    if (req.method === "POST" && path === "/api/cron/reports") return json(res, 200, { ran: await runDueReports() });

    if (req.method === "POST" && path === "/api/stt") {
      if (!voiceEnabled()) return json(res, 501, { error: "set ELEVENLABS_API_KEY" });
      return json(res, 200, { text: await speechToText(await readBody(req), String(req.headers["content-type"] ?? "audio/webm")) });
    }
    if (req.method === "POST" && path === "/api/tts") {
      if (!voiceEnabled()) return json(res, 501, { error: "set ELEVENLABS_API_KEY" });
      const { text } = JSON.parse((await readBody(req, 100_000)).toString()) as { text: string };
      const audio = await textToSpeech(text); res.writeHead(200, { "content-type": "audio/mpeg" }); return res.end(audio);
    }

    if (req.method === "POST" && (path === "/api/chat" || path === "/chat")) {
      const { session: sid, message, agent: want, external } = JSON.parse((await readBody(req, 1_000_000)).toString()) as { session: string; message: string; agent?: string; external?: boolean };
      if (!sid || !message) return json(res, 400, { error: "session and message required" });
      const sess = sessions.get(sid) ?? { id: sid, actor: { kind: external ? "external" : "internal" } as Session["actor"], history: [] };
      sessions.set(sid, sess);
      // Only agents the owner switched on can answer; external contacts can only ever reach customer-facing ones.
      let pool = agents.filter((a) => s.agents[a.id].enabled);
      if (sess.actor.kind === "external") pool = pool.filter((a) => !INTERNAL_ONLY.has(a.id));
      if (!pool.length) return json(res, 503, { error: "no agents available" });
      if (want && !pool.find((a) => a.id === want)) return json(res, 409, { error: `agent ${want} is switched off` });
      const agent = pool.find((a) => a.id === want) ?? (await route(pool, message));
      const out = await runAgent(agent, sess, message);
      return json(res, 200, { agent: out.agent, text: out.text });
    }
    json(res, 404, { error: "not found" });
  } catch (e) { console.error(e); json(res, 500, { error: String((e as Error).message ?? e).slice(0, 300) }); }
}).listen(Number(process.env.PORT ?? 8787), () => { console.log("MBAP control panel on :" + (process.env.PORT ?? 8787)); startScheduler(); });
