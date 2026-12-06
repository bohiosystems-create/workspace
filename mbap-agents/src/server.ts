import { audit } from "./core/audit.js";
import { passwordMode, verifyPassword, startSession, readSession, endSession, sessionCookie, clearCookie, csrfOk } from "./core/panelAuth.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { agents } from "./agents/index.js";
import { attachFullEnrich, fullenrichStatus } from "./core/fullenrich.js";
import { getSession } from "./core/sessions.js";
import { handleWhatsApp, handleSms } from "./core/inbound.js";
import { handleWebRfq, corsHeaders } from "./core/webForm.js";
import { verifyTwilio, parseTwilio } from "./core/twilio.js";
import { listDrafts, resolveDraft } from "./core/outreach.js";
import { insights, allMemory } from "./core/memory.js";
import { runCareIfDue } from "./core/careJobs.js";
import { addExpense, allExpenses, analyzeCosts, baseFromActuals, removeExpense, sensitivity, ALL_CATS } from "./core/ledger.js";
import { buildPnl, readExport } from "./core/pnlExcel.js";
import { advise, costForMonth, forecast, inventory, upsertItem } from "./core/itcosts.js";
import { itRunning, itSummary, runItIfDue } from "./core/itJobs.js";
import { loadCatalog } from "./core/modelCatalog.js";
import { listFindings } from "./core/toolFindings.js";
import { CAPEX_CATS, addCapex, budgetVsActual, capexSchedule, listBudgets, listCapex, opexForecast, planForecast, removeCapex, saveBudget, updateCapex } from "./core/planning.js";
import { runMarketIfDue, marketRunning, marketSummary } from "./core/marketJobs.js";
import { procurementOverview, procurementRunning, runProcurementIfDue } from "./core/procurementJobs.js";
import { resolveMessage, resolveTask, setSupplierStatus } from "./core/procurement.js";
import { marketingRunning, marketingState, runMarketingIfDue } from "./core/marketingJobs.js";
import { addRanks, seedAirportTargets, setOperatingAirports, decideCampaign, decideContent, getContent, parseSearchConsoleCsv } from "./core/marketing.js";
import { runSdrIfDue, runRegWatchIfDue, sdrRunning, sdrSummary, watchRunning } from "./core/sdrJobs.js";
import { graphConfigured } from "./core/mail.js";
import { lines } from "./core/lines.js";
import { mailboxOf } from "./core/mailboxes.js";
import { parseInbound, verifyHandshake, verifySignature, waConfigured } from "./core/whatsapp.js";
import { loadJson } from "./core/persist.js";
import * as QT from "./core/quoting.js";
import { computeDailyPrices, currentSheet, overrideRow, raiseFlags } from "./core/dailyPrice.js";
import { awaitingPrices } from "./core/procurement.js";
import * as LG from "./core/logistics.js";
import * as PL from "./core/priceList.js";
import { apiEnabled, authOk } from "./core/instinctRelay.js";
import { quotesSince, messagesApi, handleEvent } from "./core/instinctApi.js";
import { logisticsRunning, runLogisticsIfDue } from "./core/logisticsJobs.js";
import { runPriceCollect } from "./core/procurementJobs.js";
import { getAirport } from "./data/airports.js";
import { llmConfigured, provider } from "./core/models.js";
import { route, runAgent } from "./core/agent.js";
import { runDueReports, runReport, startScheduler } from "./core/reports.js";
import { ALL_AGENT_IDS, getSettings, saveSettings, setReportFormat, undoReportFormat } from "./core/settings.js";
import { speechToText, textToSpeech, voiceEnabled } from "./core/voice.js";
import type { AgentId } from "./core/types.js";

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
const INTERNAL_ONLY = new Set(["cmo", "cfo", "legal", "travel-pa", "market-researcher", "it-manager", "procurement", "marketing", "logistics"]);

const json = (res: ServerResponse, code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
async function readBody(req: IncomingMessage, limit = 10_000_000): Promise<Buffer> {
  const chunks: Buffer[] = []; let n = 0;
  for await (const c of req) { n += (c as Buffer).length; if (n > limit) throw new Error("body too large"); chunks.push(c as Buffer); }
  return Buffer.concat(chunks);
}
/** Failed panel logins per address: 10 in 15 minutes locks that address out for 15 minutes. */
const fails = new Map<string, number[]>();
const ipOf = (req: IncomingMessage) => String((process.env.TRUST_PROXY === "1" ? req.headers["x-forwarded-for"] : "") || req.socket.remoteAddress || "").split(",")[0].trim();
export const lockedOut = (ip: string, now = Date.now()) => (fails.get(ip) ?? []).filter((t) => now - t < 900_000).length >= 10;
export const clearFails = () => fails.clear();
export const noteFail = (ip: string, now = Date.now()) => { const l = (fails.get(ip) ?? []).filter((t) => now - t < 900_000); l.push(now); fails.set(ip, l); };
const SEC_HEADERS: Record<string, string> = { "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer", "permissions-policy": "camera=(), geolocation=(), payment=()", "strict-transport-security": "max-age=31536000; includeSubDomains", "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'", "cache-control": "no-store" };
const bearerOk = (req: IncomingMessage): boolean => {
  const token = process.env.MBAP_API_TOKEN; if (!token || token.length < 32) return false;
  const got = Buffer.from(String(req.headers.authorization ?? "")), want = Buffer.from(`Bearer ${token}`);
  return got.length === want.length && timingSafeEqual(got, want);
};
const isHttps = (req: IncomingMessage) => !!(req.socket as { encrypted?: boolean }).encrypted || (process.env.TRUST_PROXY === "1" && String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() === "https");
/** With MBAP_PASSWORD_HASH set, the panel needs a signed-in session (and the CSRF header for changes); the bearer token then opens only the external cron route. Without it, the old token login applies. */
function authed(req: IncomingMessage, path = ""): boolean {
  if (!passwordMode()) return bearerOk(req);
  if (path === "/api/cron/reports" && bearerOk(req)) return true;
  const s = readSession(req.headers.cookie); if (!s) return false;
  return req.method === "GET" || req.method === "HEAD" || csrfOk(String(req.headers["x-mbap-csrf"] ?? ""), s.csrf);
}

createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SEC_HEADERS)) res.setHeader(k, v);
  try {
    const url = new URL(req.url ?? "/", "http://x");
    const path = url.pathname;
    if (req.method === "GET" && (path === "/" || path === "/index.html")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(readFileSync(join(here, "..", "ui", "index.html")));
    }
    // Meta WhatsApp webhook: public URL, but every POST must carry a valid HMAC signature.
    if (path === "/webhooks/whatsapp") {
      if (req.method === "GET") { const c = verifyHandshake(url.searchParams); res.writeHead(c ? 200 : 403, { "content-type": "text/plain" }); return res.end(c ?? "forbidden"); }
      if (req.method === "POST") {
        const raw = await readBody(req, 2_000_000);
        if (!verifySignature(raw, String(req.headers["x-hub-signature-256"] ?? ""))) { audit({ type: "webhook_bad_signature", hook: "whatsapp", ip: ipOf(req) }); return json(res, 401, { error: "bad signature" }); }
        res.writeHead(200); res.end("ok"); // answer Meta immediately, process after
        for (const m of parseInbound(JSON.parse(raw.toString()))) void handleWhatsApp(m.from, m.text, m.id, { phoneId: m.phoneId, mediaId: m.mediaId, file: m.file }).catch((e) => console.error("whatsapp inbound:", e));
        return;
      }
    }
    if (path === "/api/rfq") { // website form: public, guarded in handleWebRfq
      const cors = corsHeaders(String(req.headers.origin ?? "")); if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
      if (req.method === "POST") { const raw = (await readBody(req, 20_000)).toString(), ct = String(req.headers["content-type"] ?? ""); let b: Record<string, unknown>; try { b = ct.includes("json") ? JSON.parse(raw || "{}") : Object.fromEntries(new URLSearchParams(raw)); } catch { res.writeHead(400, cors); return res.end("{}"); }
        const r = await handleWebRfq(b, String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "").split(",")[0].trim(), String(req.headers["x-rfq-key"] ?? "") || undefined); res.writeHead(r.code, { "content-type": "application/json", ...cors }); return res.end(JSON.stringify(r.body)); }
    }
    if (path === "/webhooks/twilio" && req.method === "POST") { // Twilio SMS: public URL, every POST must carry a valid X-Twilio-Signature
      const raw = (await readBody(req, 200_000)).toString(), params = Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>, base = (process.env.PUBLIC_URL ?? "").replace(/\/$/, "");
      if (!verifyTwilio(`${base}/webhooks/twilio`, params, String(req.headers["x-twilio-signature"] ?? ""))) { audit({ type: "webhook_bad_signature", hook: "twilio", ip: ipOf(req) }); return json(res, 401, { error: "bad signature" }); }
      res.writeHead(200, { "content-type": "text/xml" }); res.end("<Response/>"); const m = parseTwilio(params);
      if (m) void handleSms(m.from, m.text, m.id).catch((e) => console.error("sms inbound:", e)); return;
    }
    if (path.startsWith("/api/v1/")) { // Instinct: its own key, never the panel token
      if (!apiEnabled()) return json(res, 404, { error: "not enabled" }); if (!authOk(String(req.headers.authorization ?? ""))) return json(res, 401, { error: "unauthorized" });
      const since = url.searchParams.get("since") || undefined; if (since && Number.isNaN(Date.parse(since))) return json(res, 400, { error: "since must be an ISO timestamp" });
      if (req.method === "GET" && path === "/api/v1/quotes") return json(res, 200, quotesSince(since)); if (req.method === "GET" && path === "/api/v1/messages") return json(res, 200, messagesApi(since));
      if (req.method === "POST" && path === "/api/v1/events") { let b: unknown; try { b = JSON.parse((await readBody(req, 100_000)).toString() || "{}"); } catch { return json(res, 400, { error: "invalid JSON" }); } const r = await handleEvent(b); return json(res, r.status, r.body); }
      return json(res, 404, { error: "unknown endpoint" });
    }
    if (path === "/api/login" && req.method === "POST") {
      const ip = ipOf(req); if (!passwordMode()) return json(res, 404, { error: "password login is not set up: run npm run set-password" });
      if (lockedOut(ip)) { audit({ type: "panel_locked_out", ip }); return json(res, 429, { error: "too many failed attempts: try again in 15 minutes" }); }
      let b: { password?: unknown } = {}; try { b = JSON.parse((await readBody(req, 2_000)).toString() || "{}"); } catch { return json(res, 400, { error: "invalid JSON" }); }
      if (typeof b.password !== "string" || b.password.length > 200 || !verifyPassword(b.password)) { noteFail(ip); audit({ type: "panel_login_failed", ip, path }); return json(res, 401, { error: "wrong password" }); }
      const s = startSession(); audit({ type: "panel_login_ok", ip }); res.setHeader("set-cookie", sessionCookie(s.id, isHttps(req))); return json(res, 200, { ok: true, csrf: s.csrf });
    }
    if (path === "/api/session" && req.method === "GET") { const s = readSession(req.headers.cookie); return passwordMode() && s ? json(res, 200, { ok: true, csrf: s.csrf }) : json(res, 401, { error: "signed out", passwordMode: passwordMode() }); }
    if (path === "/api/logout" && req.method === "POST") { const s = readSession(req.headers.cookie); if (s && csrfOk(String(req.headers["x-mbap-csrf"] ?? ""), s.csrf)) { endSession(req.headers.cookie); audit({ type: "panel_logout", ip: ipOf(req) }); } res.setHeader("set-cookie", clearCookie(isHttps(req))); return json(res, 200, { ok: true }); }
    { const ip = ipOf(req); if (lockedOut(ip)) { audit({ type: "panel_locked_out", ip }); return json(res, 429, { error: "too many failed attempts: try again in 15 minutes" }); } if (!authed(req, path)) { noteFail(ip); audit({ type: "panel_login_failed", ip, path }); } }
    if (!authed(req, path)) return json(res, 401, { error: passwordMode() || process.env.MBAP_API_TOKEN ? "unauthorized" : "set MBAP_PASSWORD_HASH (npm run set-password) to enable the panel" });

    const s = getSettings();
    if (req.method === "GET" && path === "/api/state") {
      return json(res, 200, { ownerEmail: s.ownerEmail, timezone: s.timezone, voice: voiceEnabled(), care: s.care, sdr: s.sdr,
        whatsappLines: Object.values(lines()).length, integrations: { llm: { provider: provider(), configured: llmConfigured() }, microsoft365: graphConfigured(), whatsapp: waConfigured(), fullenrich: fullenrichStatus, elevenlabs: voiceEnabled() },
        prospects: loadJson<unknown[]>("prospects", []).length,
        agents: agents.map((a) => ({ id: a.id, name: a.name, audience: a.customerFacing ? "customer-facing" : "internal", model: a.model, tools: a.tools.length, canEmail: a.tools.some((t) => t.name === "send_email"), mailbox: mailboxOf(a.id) ?? null, ...s.agents[a.id] })) });
    }
    if (req.method === "POST" && path === "/api/settings") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}") as { ownerEmail?: string };
      if (b.ownerEmail !== undefined) { if (b.ownerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.ownerEmail)) return json(res, 400, { error: "invalid email" }); s.ownerEmail = b.ownerEmail; saveSettings(); }
      return json(res, 200, { ownerEmail: s.ownerEmail });
    }
    const m = /^\/api\/agents\/([a-z-]+)$/.exec(path);
    if (req.method === "POST" && m) {
      const id = m[1] as AgentId; if (!ALL_AGENT_IDS.includes(id)) return json(res, 404, { error: "unknown agent" });
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}") as { enabled?: boolean; emailMode?: string; undoFormat?: boolean; report?: { enabled?: boolean; time?: string; format?: string } };
      const c = s.agents[id];
      if (typeof b.enabled === "boolean") c.enabled = b.enabled;
      if (b.emailMode === "ask" || b.emailMode === "send") c.emailMode = b.emailMode;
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

    if (req.method === "GET" && path === "/api/drafts") return json(res, 200, listDrafts());
    const dr = /^\/api\/drafts\/(DR-[a-f0-9]+)\/(approve|reject)$/.exec(path);
    if (req.method === "POST" && dr) { try { return json(res, 200, { result: await resolveDraft(dr[1], dr[2] === "approve") }); } catch (e) { return json(res, 409, { error: String((e as Error).message) }); } }
    if (req.method === "GET" && path === "/api/memory") return json(res, 200, { insights: insights(30), customers: allMemory().map((m) => ({ customer: m.customer, profile: m.profile, preferences: m.preferences, optedOut: !!m.optedOut, lastAsked: m.lastAsked, feedback: m.feedback.slice(-5) })) });
    if (req.method === "GET" && path === "/api/plan") {
      const q = url.searchParams, num = (k: string) => (q.get(k) !== null && q.get(k) !== "" && Number.isFinite(Number(q.get(k))) ? Number(q.get(k)) : undefined);
      const months = Math.min(36, Math.max(1, Math.round(num("months") ?? 12))), growth = num("growth") ?? 0, infl = num("inflation") ?? 0, open = num("openingCash");
      try {
        const base = planForecast({ months, openingCash: open, scenarios: [{ name: "Base", litresGrowthPctPerMonth: growth, opexInflationPctAnnual: infl }] }), a = base.scenarios[0].assumptions;
        const plan = planForecast({ months, openingCash: open, scenarios: [{ name: "Base", litresGrowthPctPerMonth: growth, opexInflationPctAnnual: infl }, { name: "Downside: volume -20%, buy cost +1c", litresPerMonth: a.litresPerMonth * 0.8, buyPerLitre: a.buyPerLitre + 0.01, litresGrowthPctPerMonth: growth, opexInflationPctAnnual: infl }] });
        let variance: unknown = null; try { const v = budgetVsActual("YTD"); variance = "error" in v ? null : v; } catch { variance = null; }
        return json(res, 200, { plan, opex: opexForecast({ months, inflationPctAnnual: infl }), capex: capexSchedule(plan.from, months), budgets: listBudgets(), variance, capexCategories: CAPEX_CATS });
      } catch (e) { return json(res, 400, { error: String((e as Error).message) }); }
    }
    if (req.method === "POST" && path === "/api/plan/capex") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}");
      if (b.remove) return json(res, removeCapex(String(b.remove)) ? 200 : 404, { ok: true });
      if (b.id && ["planned", "committed", "spent", "cancelled"].includes(b.status)) return json(res, updateCapex(String(b.id), { status: b.status }) ? 200 : 404, { ok: true });
      if (String(b.name ?? "").length < 3 || !CAPEX_CATS.includes(b.category) || !(Number(b.amountUsd) > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(b.date ?? "")) return json(res, 400, { error: "name, category, a positive amount and a date (YYYY-MM-DD) are required" });
      const r = addCapex({ name: String(b.name).slice(0, 120), category: b.category, amountUsd: Number(b.amountUsd), date: b.date, status: ["planned", "committed", "spent"].includes(b.status) ? b.status : "planned" });
      return r.ok ? json(res, 200, { ...r.item, needsApproval: r.needsApproval }) : json(res, 400, { error: r.error });
    }
    if (req.method === "POST" && path === "/api/plan/budget") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}");
      if (String(b.name ?? "").length < 3 || !(Number(b.year) >= 2025 && Number(b.year) <= 2035)) return json(res, 400, { error: "a name and a year (2025-2035) are required" });
      return json(res, 200, saveBudget(String(b.name).slice(0, 60), Number(b.year), { inflationPctAnnual: Number(b.inflationPctAnnual) || 0 }));
    }
    if (req.method === "GET" && path === "/api/finance/pnl.xlsx") {
      try { const f = await buildPnl(url.searchParams.get("period") || "last-month", { compare: url.searchParams.get("compare") !== "0" });
        res.writeHead(200, { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${f.file}"`, "x-file-name": f.file }); return res.end(readExport(f.file)!); }
      catch (e) { return json(res, 400, { error: String((e as Error).message) }); }
    }
    const fl = /^\/api\/files\/([^/]+)$/.exec(path);
    if (req.method === "GET" && fl) { const bytes = readExport(decodeURIComponent(fl[1])); if (!bytes) return json(res, 404, { error: "no such file" }); res.writeHead(200, { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${decodeURIComponent(fl[1])}"` }); return res.end(bytes); }
    if (req.method === "GET" && path === "/api/finance") {
      const period = url.searchParams.get("period") || "last-month";
      // No P&L figures here on purpose: P&Ls are issued only as Excel files (/api/finance/pnl.xlsx).
      try { const { base, source } = baseFromActuals(url.searchParams.get("baseline") || "last-quarter");
        return json(res, 200, { period, costs: analyzeCosts(period), sensitivity: { source, ...sensitivity(base) }, expenses: allExpenses().slice(-60).reverse(), categories: ALL_CATS }); }
      catch (e) { return json(res, 400, { error: String((e as Error).message) }); }
    }
    if (req.method === "POST" && path === "/api/finance/expense") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}");
      if (b.remove) return json(res, removeExpense(String(b.remove)) ? 200 : 404, { ok: true });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date) || !ALL_CATS.includes(b.category) || !(Number(b.amountUsd) > 0) || String(b.vendor ?? "").length < 2) return json(res, 400, { error: "date (YYYY-MM-DD), category, vendor and a positive amount are required" });
      return json(res, 200, addExpense({ date: b.date, category: b.category, vendor: String(b.vendor).slice(0, 80), description: String(b.description ?? "").slice(0, 200), amountUsd: Number(b.amountUsd), recurring: b.recurring === "monthly" || b.recurring === "annual" ? b.recurring : null, endDate: /^\d{4}-\d{2}-\d{2}$/.test(b.endDate ?? "") ? b.endDate : undefined }));
    }
    if (req.method === "GET" && path === "/api/it") {
      const month = new Date().toISOString().slice(0, 7);
      return json(res, 200, { settings: s.it, month: costForMonth(month), forecast: forecast(), advice: advise(), inventory: inventory(), findings: listFindings(60), catalogue: loadCatalog().fetched || null, ...itSummary() });
    }
    if (req.method === "POST" && path === "/api/it") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}") as Partial<typeof s.it>;
      if (typeof b.enabled === "boolean") s.it.enabled = b.enabled;
      if (b.time) { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time)) return json(res, 400, { error: "time must be HH:MM" }); s.it.time = b.time; }
      if (typeof b.budgetMonthlyUsd === "number" && b.budgetMonthlyUsd >= 0 && b.budgetMonthlyUsd <= 1_000_000) s.it.budgetMonthlyUsd = b.budgetMonthlyUsd;
      if (Number.isInteger(b.scanDay) && b.scanDay! >= 1 && b.scanDay! <= 7) s.it.scanDay = b.scanDay!;
      saveSettings(); return json(res, 200, s.it);
    }
    if (req.method === "POST" && path === "/api/it/item") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}"), cur = inventory().find((x) => x.id === b.id);
      if (!cur) return json(res, 404, { error: "unknown item" });
      const num = (v: unknown) => (v === null ? null : typeof v === "number" && v >= 0 ? v : undefined), c = num(b.costUsd), u = num(b.unitCostUsd);
      return json(res, 200, upsertItem({ ...cur, ...(c !== undefined ? { costUsd: c } : {}), ...(u !== undefined ? { unitCostUsd: u } : {}), ...(["monthly", "annual", "usage", "free"].includes(b.billing) ? { billing: b.billing } : {}) }));
    }
    if (req.method === "POST" && path === "/api/it/run-now") { // code only: fast
      if (itRunning()) return json(res, 409, { error: "already running" }); if (!s.agents["it-manager"].enabled) return json(res, 409, { error: "the IT manager is switched off" });
      return json(res, 200, { result: await runItIfDue(new Date(), { daily: true }) });
    }
    if (req.method === "POST" && path === "/api/it/scan-now") {
      if (itRunning()) return json(res, 409, { error: "already running" }); if (!s.agents["it-manager"].enabled) return json(res, 409, { error: "the IT manager is switched off" });
      void runItIfDue(new Date(), { scan: true }).catch((e) => console.error("it scan:", e)); return json(res, 200, { started: true });
    }
    if (req.method === "GET" && path === "/api/market") return json(res, 200, { ...marketSummary(), settings: s.market });
    if (req.method === "POST" && path === "/api/market") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}") as { enabled?: boolean; time?: string; airports?: string[] };
      if (typeof b.enabled === "boolean") s.market.enabled = b.enabled;
      if (b.time) { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time)) return json(res, 400, { error: "time must be HH:MM" }); s.market.time = b.time; }
      if (Array.isArray(b.airports)) { const codes = b.airports.map((c) => String(c).trim().toUpperCase()).filter(Boolean); const bad = codes.find((c) => !getAirport(c)); if (bad) return json(res, 400, { error: `unknown airport code ${bad}` }); if (codes.length > 30) return json(res, 400, { error: "at most 30 airports" }); s.market.airports = codes.map((c) => getAirport(c)!.icao); }
      saveSettings(); return json(res, 200, s.market);
    }
    if (req.method === "POST" && path === "/api/market/run-now") {
      if (marketRunning()) return json(res, 409, { error: "already running" });
      if (!s.agents["market-researcher"].enabled) return json(res, 409, { error: "the market researcher is switched off" });
      void runMarketIfDue(new Date(), true).catch((e) => console.error("market scan:", e)); // takes minutes: background
      return json(res, 200, { started: true });
    }
    if (req.method === "GET" && path === "/api/quotes") return json(res, 200, { ...QT.quotesOverview(), sheet: currentSheet(), pricing: s.pricing, awaitingSuppliers: awaitingPrices() });
    if (req.method === "POST" && path === "/api/quotes/settings") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}") as Record<string, any>, c = s.quotes;
      for (const k of ["enabled", "autoSend", "autoSendKnownOnly", "ackInstantly"] as const) if (typeof b[k] === "boolean") c[k] = b[k];
      for (const [k, lo, hi] of [["maxAutoLitres", 1, 5e6], ["validityDays", 1, 30], ["slaMinutes", 5, 480], ["nudgeMinutes", 1, 120]] as const) { if (b[k] === undefined) continue; const v = Number(b[k]); if (!Number.isFinite(v) || v < lo || v > hi) return json(res, 400, { error: `${k} must be between ${lo} and ${hi}` }); c[k] = v; }
      if (b.template && typeof b.template === "object") for (const k of Object.keys(c.template) as (keyof typeof c.template)[]) if (typeof b.template[k] === "string") c.template[k] = b.template[k].slice(0, 600);
      if (Array.isArray(b.airports)) { const out = []; for (const a of b.airports) { const ap = getAirport(String(a?.icao ?? "")); if (!ap) return json(res, 400, { error: `unknown airport ${a?.icao}` }); out.push({ icao: ap.icao, minLitres: a.minLitres ? Number(a.minLitres) : undefined, leadHours: a.leadHours ? Number(a.leadHours) : undefined, note: a.note ? String(a.note).slice(0, 200) : undefined }); } c.airports = out; }
      saveSettings(); return json(res, 200, { settings: c, templateMissing: QT.templateMissing() });
    }
    if (req.method === "POST" && path === "/api/quotes/client-price") { const b = JSON.parse((await readBody(req, 5_000)).toString() || "{}") as Record<string, any>, r = await QT.setClientPrice(String(b.id ?? ""), Number(b.usdPerL)); return r.startsWith("REFUSED") || r === "unknown quote" ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "POST" && path === "/api/quotes/decision") {
      const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>, id = String(b.id ?? "");
      if (b.decision === "decline") { const r = QT.declineQuote(id, b.note, "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
      if (b.decision !== "approve" && b.decision !== "edit") return json(res, 400, { error: "decision must be approve, edit or decline" });
      if (b.priceUsdPerL !== undefined || b.litres !== undefined || b.validityDays !== undefined) { const e = QT.editQuote(id, { priceUsdPerL: b.priceUsdPerL === undefined ? undefined : Number(b.priceUsdPerL), litres: b.litres === undefined ? undefined : Number(b.litres), validityDays: b.validityDays === undefined ? undefined : Number(b.validityDays) }, "internal"); if (e.startsWith("REFUSED")) return json(res, 400, { error: e }); }
      if (b.decision === "edit") return json(res, 200, { result: "updated" });
      const r = await QT.approveQuote(id, "internal"); return r.startsWith("REFUSED") || r.startsWith("FAILED") ? json(res, 400, { error: r }) : json(res, 200, { result: r });
    }
    if (req.method === "POST" && path === "/api/prices/settings") {
      const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>, c = s.pricing;
      for (const k of ["requestDaily", "requestAutoSend"] as const) if (typeof b[k] === "boolean") c[k] = b[k];
      for (const [k, lo, hi] of [["absoluteFloorUsdPerL", 0, 0.01], ["quoteMaxAgeDays", 0, 14], ["spikePct", 0.1, 50], ["collectEveryHours", 1, 12], ["maxCounters", 0, 6]] as const) { if (b[k] === undefined) continue; const v = Number(b[k]); if (!Number.isFinite(v) || v < lo || v > hi) return json(res, 400, { error: `${k} must be between ${lo} and ${hi}` }); c[k] = v; }
      if (b.salesStart !== undefined) { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.salesStart)) || Number.isNaN(Date.parse(String(b.salesStart)))) return json(res, 400, { error: "salesStart must be YYYY-MM-DD" }); c.salesStart = String(b.salesStart); }
      if (b.feeUsdPerL !== undefined) { const v = b.feeUsdPerL; if (!Array.isArray(v) || v.length !== 12 || v.some((x: unknown) => !(Number(x) > 0 && Number(x) <= 1))) return json(res, 400, { error: "feeUsdPerL needs 12 fees (quarters 1 to 12), each above 0 and at most 1 USD per litre" }); c.feeUsdPerL = v.map(Number); }
      if (b.actualLitres !== undefined) { const v = b.actualLitres; if (!Array.isArray(v) || v.length !== 12 || v.some((x: unknown) => x !== null && !(Number.isFinite(Number(x)) && Number(x) >= 0))) return json(res, 400, { error: "actualLitres needs 12 entries (quarters 1 to 12): litres invoiced, or null if not entered yet" }); c.actualLitres = v.map((x: unknown) => (x === null ? null : Number(x))); }
      saveSettings(); const sh = computeDailyPrices(); return json(res, 200, { pricing: c, sheet: sh });
    }
    if (req.method === "POST" && path === "/api/prices/compute") { const sh = computeDailyPrices(); await raiseFlags(sh); return json(res, 200, sh); }
    if (req.method === "POST" && path === "/api/prices/collect") { if (!s.agents.procurement.enabled) return json(res, 409, { error: "the procurement agent is switched off" }); void runPriceCollect().catch((e) => console.error("collect:", e)); return json(res, 200, { started: true }); }
    if (req.method === "POST" && path === "/api/prices/override") {
      const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>;
      const r = overrideRow(String(b.icao ?? ""), { sell: b.sellUsdPerL ? Number(b.sellUsdPerL) : undefined, floor: b.floorUsdPerL ? Number(b.floorUsdPerL) : undefined }, "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r });
    }
    if (req.method === "GET" && path === "/api/pricelist") return json(res, 200, PL.priceListOverview());
    if (req.method === "POST" && path === "/api/pricelist") {
      const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>, c = s.priceList;
      for (const k of ["enabled", "requireApproval", "benchmark"] as const) if (typeof b[k] === "boolean") c[k] = b[k];
      if (b.time !== undefined) { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.time))) return json(res, 400, { error: "time must be HH:MM" }); c.time = String(b.time); }
      for (const [k, lo, hi] of [["benchmarkMaxAgeDays", 1, 60], ["benchmarkMinSources", 1, 5]] as const) { if (b[k] === undefined) continue; const v = Number(b[k]); if (!Number.isFinite(v) || v < lo || v > hi) return json(res, 400, { error: `${k} must be between ${lo} and ${hi}` }); c[k] = v; }
      saveSettings(); return json(res, 200, c);
    }
    if (req.method === "POST" && path === "/api/pricelist/recipient") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as { name?: string; company?: string; email?: string; airports?: string[]; remove?: string }; const r = b.remove ? PL.removeRecipient(b.remove, "internal") : PL.saveRecipient(b, "internal"); return json(res, r.startsWith("REFUSED") ? 400 : 200, { result: r }); }
    if (req.method === "POST" && path === "/api/pricelist/decide") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as { id?: string; approve?: boolean; note?: string }; const r = b.approve ? await PL.approveBatch(String(b.id), "internal") : PL.declineBatch(String(b.id), b.note ?? "", "internal"); return json(res, r.startsWith("REFUSED") ? 400 : 200, { result: r }); }
    if (req.method === "POST" && path === "/api/pricelist/prepare") return json(res, 200, { result: await PL.runPriceListIfDue(new Date(), true) });
    if (req.method === "GET" && path === "/api/logistics") return json(res, 200, { ...LG.logisticsOverview(), running: logisticsRunning() });
    if (req.method === "POST" && path === "/api/logistics") {
      const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>, c = s.logistics;
      for (const k of ["enabled", "autoSend", "customerUpdates"] as const) if (typeof b[k] === "boolean") c[k] = b[k];
      for (const [k, lo, hi] of [["chaseHours", 1, 48], ["maxChases", 0, 5], ["checkMinutes", 5, 120]] as const) { if (b[k] === undefined) continue; const v = Number(b[k]); if (!Number.isFinite(v) || v < lo || v > hi) return json(res, 400, { error: `${k} must be between ${lo} and ${hi}` }); c[k] = v; }
      saveSettings(); return json(res, 200, c);
    }
    if (req.method === "POST" && path === "/api/logistics/message") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as { id?: string; approve?: boolean }; const r = await LG.resolveMessage(String(b.id ?? ""), b.approve === true, "internal"); return r.startsWith("REFUSED") || r.startsWith("FAILED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "POST" && path === "/api/logistics/dispatch") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as { jobId?: string }; return json(res, 200, { result: await LG.dispatchJob(String(b.jobId ?? ""), "internal") }); }
    if (req.method === "POST" && path === "/api/logistics/party") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>; const r = LG.saveParty(b as any, "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "POST" && path === "/api/logistics/party/remove") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as { id?: string }; const r = LG.removeParty(String(b.id ?? ""), "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "POST" && path === "/api/logistics/job") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>; const r = await LG.updateJob(String(b.id ?? ""), { status: b.status, confirmedSlot: b.confirmedSlot, releaseRef: b.releaseRef, refuellerContact: b.refuellerContact, actualLitres: b.actualLitres ? Number(b.actualLitres) : undefined, deliveryDoc: b.deliveryDoc, note: b.note }, "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "POST" && path === "/api/logistics/confirm") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>; const r = await LG.confirmSale(b as any, "panel"); return r.ok ? json(res, 200, { job: r.job.id, status: r.job.status, missing: r.missing }) : json(res, 400, { error: r.error }); }
    if (req.method === "POST" && path === "/api/logistics/run-now") { if (logisticsRunning()) return json(res, 409, { error: "already running" }); if (!s.agents.logistics.enabled) return json(res, 409, { error: "the logistics agent is switched off" }); void runLogisticsIfDue(new Date(), true).catch((e) => console.error("logistics:", e)); return json(res, 200, { started: true }); }
    if (req.method === "GET" && path === "/api/procurement") return json(res, 200, procurementOverview());
    if (req.method === "POST" && path === "/api/procurement") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}") as Record<string, unknown>, c = s.procurement;
      if (typeof b.enabled === "boolean") c.enabled = b.enabled; if (typeof b.autoSend === "boolean") c.autoSend = b.autoSend;
      if (typeof b.time === "string") { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time)) return json(res, 400, { error: "time must be HH:MM" }); c.time = b.time; }
      for (const [k, lo, hi] of [["dailyCap", 1, 50], ["challengeEveryDays", 7, 365], ["rfqEveryDays", 7, 365], ["escalateSavingsUsdYear", 0, 1e9], ["expiryWarnDays", 7, 365], ["scanDay", 1, 7]] as const) {
        if (b[k] === undefined) continue; const v = Number(b[k]); if (!Number.isFinite(v) || v < lo || v > hi) return json(res, 400, { error: `${k} must be between ${lo} and ${hi}` }); (c as unknown as Record<string, number>)[k] = v;
      }
      saveSettings(); return json(res, 200, c);
    }
    if (req.method === "POST" && path === "/api/procurement/run-now") {
      if (procurementRunning()) return json(res, 409, { error: "already running" });
      if (!s.agents.procurement.enabled) return json(res, 409, { error: "the procurement agent is switched off" });
      void runProcurementIfDue(new Date(), true).catch((e) => console.error("procurement:", e)); return json(res, 200, { started: true });
    }
    if (req.method === "POST" && path === "/api/procurement/task") {
      const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as { id?: string; approve?: boolean; note?: string };
      const r = resolveTask(String(b.id ?? ""), b.approve === true, b.note, "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r });
    }
    if (req.method === "POST" && path === "/api/procurement/message") {
      const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as { id?: string; approve?: boolean };
      try { return json(res, 200, { result: await resolveMessage(String(b.id ?? ""), b.approve === true) }); } catch (e) { return json(res, 400, { error: String((e as Error).message) }); }
    }
    if (req.method === "POST" && path === "/api/procurement/supplier") {
      const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as { id?: string; status?: string };
      if (!["incumbent", "approved", "prospect", "blocked"].includes(String(b.status))) return json(res, 400, { error: "bad status" });
      const r = setSupplierStatus(String(b.id ?? ""), b.status as "approved", "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r });
    }
    if (req.method === "GET" && path === "/api/marketing") return json(res, 200, marketingState());
    if (req.method === "POST" && path === "/api/marketing") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}") as Record<string, unknown>, c = s.marketing;
      if (typeof b.enabled === "boolean") c.enabled = b.enabled;
      if (typeof b.time === "string") { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time)) return json(res, 400, { error: "time must be HH:MM" }); c.time = b.time; }
      if (Array.isArray(b.airports)) {
        const list = (b.airports as unknown[]).map((x) => (typeof x === "string" ? { icao: x.trim().toUpperCase() } : { icao: String((x as { icao?: string }).icao ?? "").trim().toUpperCase(), city: (x as { city?: string }).city }));
        const r = setOperatingAirports(list, "internal"); if (r.startsWith("REFUSED")) return json(res, 400, { error: r });
      }
      for (const [k, lo, hi] of [["aiProbeDays", 1, 60], ["probesPerRun", 1, 60], ["auditDays", 1, 60], ["maxDraftsPerWeek", 1, 14], ["airportPagesPerWeek", 1, 30], ["flagBudgetUsd", 0, 1e9]] as const) {
        if (b[k] === undefined) continue; const v = Number(b[k]); if (!Number.isFinite(v) || v < lo || v > hi) return json(res, 400, { error: `${k} must be between ${lo} and ${hi}` }); (c as unknown as Record<string, number>)[k] = v;
      }
      saveSettings(); return json(res, 200, c);
    }
    if (req.method === "POST" && path === "/api/marketing/seed") return json(res, 200, seedAirportTargets());
    if (req.method === "POST" && path === "/api/marketing/run-now") {
      if (marketingRunning()) return json(res, 409, { error: "already running" });
      if (!s.agents.marketing.enabled) return json(res, 409, { error: "the marketing agent is switched off" });
      void runMarketingIfDue(new Date(), true).catch((e) => console.error("marketing:", e)); return json(res, 200, { started: true });
    }
    if (req.method === "POST" && path === "/api/marketing/csv") {
      const b = JSON.parse((await readBody(req, 2_000_000)).toString() || "{}") as { csv?: string; date?: string };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date))) return json(res, 400, { error: "date must be YYYY-MM-DD (the last day of the export)" });
      const p = parseSearchConsoleCsv(String(b.csv ?? ""), String(b.date)); if (!p.rows.length) return json(res, 400, { error: "no rows found: expected columns Query, Clicks, Impressions, Position" });
      return json(res, 200, { imported: addRanks(p.rows), skipped: p.skipped });
    }
    if (req.method === "GET" && path.startsWith("/api/marketing/content/")) { const c = getContent(decodeURIComponent(path.slice(23))); return c ? json(res, 200, c) : json(res, 404, { error: "not found" }); }
    if (req.method === "POST" && path === "/api/marketing/content") {
      const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as { id?: string; decision?: string; note?: string };
      if (!["approved", "published", "rejected", "needs_changes"].includes(String(b.decision))) return json(res, 400, { error: "bad decision" });
      const r = decideContent(String(b.id ?? ""), b.decision as "approved", b.note, "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r });
    }
    if (req.method === "POST" && path === "/api/marketing/campaign") {
      const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as { id?: string; decision?: string; note?: string };
      if (!["approved", "rejected", "done"].includes(String(b.decision))) return json(res, 400, { error: "bad decision" });
      const r = decideCampaign(String(b.id ?? ""), b.decision as "approved", b.note, "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r });
    }
    if (req.method === "GET" && path === "/api/sdr") return json(res, 200, { ...sdrSummary(), running: sdrRunning() || watchRunning() });
    if (req.method === "POST" && path === "/api/sdr") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}") as Partial<typeof s.sdr>;
      if (typeof b.enabled === "boolean") s.sdr.enabled = b.enabled;
      if (typeof b.autoSend === "boolean") s.sdr.autoSend = b.autoSend;
      if (b.time) { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time)) return json(res, 400, { error: "time must be HH:MM" }); s.sdr.time = b.time; }
      if (Number.isInteger(b.watchHours) && b.watchHours! >= 0 && b.watchHours! <= 24) s.sdr.watchHours = b.watchHours!;
      if (Number.isInteger(b.newPerDay) && b.newPerDay! >= 0 && b.newPerDay! <= 50) s.sdr.newPerDay = b.newPerDay!;
      if (Number.isInteger(b.followupsPerDay) && b.followupsPerDay! >= 0 && b.followupsPerDay! <= 100) s.sdr.followupsPerDay = b.followupsPerDay!;
      saveSettings(); return json(res, 200, s.sdr);
    }
    if (req.method === "POST" && path === "/api/sdr/watch-now") {
      if (watchRunning()) return json(res, 409, { error: "already running" });
      if (!s.agents["sdr-ae"].enabled) return json(res, 409, { error: "the sales agent is switched off" });
      void runRegWatchIfDue(new Date(), true).catch((e) => console.error("reg watch:", e));
      return json(res, 200, { started: true });
    }
    if (req.method === "POST" && path === "/api/sdr/run-now") {
      if (sdrRunning()) return json(res, 409, { error: "already running" });
      if (!s.agents["sdr-ae"].enabled) return json(res, 409, { error: "the sales agent is switched off" });
      void runSdrIfDue(new Date(), true).catch((e) => console.error("sdr run:", e)); // takes minutes: run in the background
      return json(res, 200, { started: true });
    }
    if (req.method === "GET" && path === "/api/prospects") return json(res, 200, loadJson<unknown[]>("prospects", []));
    if (req.method === "POST" && path === "/api/care") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}") as Partial<typeof s.care>;
      if (typeof b.enabled === "boolean") s.care.enabled = b.enabled;
      if (b.time) { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time)) return json(res, 400, { error: "time must be HH:MM" }); s.care.time = b.time; }
      if (b.channel === "whatsapp" || b.channel === "email") s.care.channel = b.channel;
      if (Number.isInteger(b.dailyCap) && b.dailyCap! >= 1 && b.dailyCap! <= 100) s.care.dailyCap = b.dailyCap!;
      if (Number.isInteger(b.cadenceDays) && b.cadenceDays! >= 14 && b.cadenceDays! <= 365) s.care.cadenceDays = b.cadenceDays!;
      saveSettings(); return json(res, 200, s.care);
    }
    if (req.method === "POST" && path === "/api/care/run-now") return json(res, 200, { result: (await runCareIfDue(new Date(), true)) ?? "not run (care agent is switched off or already running)" });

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
      const sess = getSession(sid, external ? { kind: "external" } : { kind: "internal" });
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
}).listen(Number(process.env.PORT ?? 8787), process.env.HOST ?? "127.0.0.1", () => { console.log("MBAP control panel on :" + (process.env.PORT ?? 8787)); if (!passwordMode()) console.warn("WARNING: MBAP_PASSWORD_HASH is not set, so nobody can sign in to the panel. Run: npm run set-password"); startScheduler(); void attachFullEnrich(agents, ["sdr-ae", "procurement"]); });
