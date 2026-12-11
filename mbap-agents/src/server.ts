import { withCostRef } from "./core/usage.js";
import { analytics } from "./core/analytics.js";
import { requestRefIn, aiCosts, openRouterAccount, instinctUsage, requestCosts } from "./core/aiCosts.js";
import { audit } from "./core/audit.js";
import { passwordMode, verifyLogin, panelUsername, startSession, readSession, endSession, sessionCookie, clearCookie, csrfOk } from "./core/panelAuth.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { loadJson, saveJson } from "./core/persist.js";
import { timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { agents } from "./agents/index.js";
import { getSession, saveSession, chatLog } from "./core/sessions.js";
import { handleWhatsApp, handleSms } from "./core/inbound.js";
import { handleWebRfq, corsHeaders } from "./core/webForm.js";
import { verifyTwilio, parseTwilio } from "./core/twilio.js";
import { graphConfigured } from "./core/mail.js";
import { lines } from "./core/lines.js";
import { mailboxOf } from "./core/mailboxes.js";
import { parseInbound, verifyHandshake, verifySignature, waConfigured } from "./core/whatsapp.js";
import * as QT from "./core/quoting.js";
import { isTestQuote } from "./core/supplierGuard.js";
import { computeDailyPrices, currentSheet, overrideRow, raiseFlags } from "./core/dailyPrice.js";
import { awaitingPrices, pendingPrices, decidePrice, pendingMessages, resolveMessage as resolveSupplierMessage, getSupplier, saveSupplier, setSupplierStatus } from "./core/procurement.js";
import { pendingOffers, sourcingView, decideOutreach, sourcingForInstinct, sendEnquiry, keepOrClose } from "./core/sourcing.js";
import * as LG from "./core/logistics.js";
import { apiEnabled, authOk } from "./core/instinctRelay.js";
import { quotesSince, messagesApi, inboundApi, handleEvent } from "./core/instinctApi.js";
import { sendQueued } from "./core/instinctSend.js";
import { supplierStatusList, setCadence } from "./core/supplierCadence.js";
import { addReport, listReports, getReport } from "./core/reports.js";
import { apiLockedOut, noteApiFail, noteApiUse, clearApiFails, decideAccept, pendingAccepts, noteApiEvent } from "./core/instinctGuard.js";
import { getAirport } from "./data/airports.js";
import { llmConfigured, provider } from "./core/models.js";
import { route, runAgent } from "./core/agent.js";
import { tick, startScheduler } from "./core/scheduler.js";
import { ALL_AGENT_IDS, getSettings, saveSettings } from "./core/settings.js";
import { speechToText, textToSpeech, voiceEnabled } from "./core/voice.js";
import type { AgentId } from "./core/types.js";
import { configWarnings } from "./core/configCheck.js";
import { phoneAgentEnabled, voiceAuthOk, voiceTurn, verifyElevenLabs, handlePostCall } from "./core/phoneAgent.js";

/**
 * Control panel + API. Run: npm run serve, open http://localhost:8787 (sign in with the panel password)
 *   GET  /api/state                 settings + integrations
 *   POST /api/cron/tick             run the scheduler once (for an external cron; bearer MBAP_API_TOKEN)
 *   POST /api/chat                  {session, message}   talk to the owner desk
 *   /api/v1/*                       Instinct's API (own key)
 * Sessions are in memory: use Redis/DB before running more than one instance.
 */
const here = dirname(fileURLToPath(import.meta.url));
const INTERNAL_ONLY = new Set(["owner-desk"]);
const json = (res: ServerResponse, code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
async function readBody(req: IncomingMessage, limit = 10_000_000): Promise<Buffer> {
  const chunks: Buffer[] = []; let n = 0;
  for await (const c of req) { n += (c as Buffer).length; if (n > limit) throw new Error("body too large"); chunks.push(c as Buffer); }
  return Buffer.concat(chunks);
}
/** Failed panel logins per address: 10 in 15 minutes locks that address out for 15 minutes. */
// kept on disk, so a restart does not wipe the count of wrong passwords
const fails = new Map<string, number[]>(Object.entries(loadJson<Record<string, number[]>>("login-fails", {})));
const saveFails = () => { const t = Date.now(); for (const [k, v] of fails) if (!v.some((x) => t - x < 900_000)) fails.delete(k); saveJson("login-fails", Object.fromEntries(fails)); };
/** What the server has seen of Cloudflare in front of it: shown in Settings when tellus is reachable without Cloudflare Access, or the real visitor address is not used. */
const edge = { cf: false, access: false, direct: false };
export const edgeWarnings = (): string[] => [
  ...(edge.cf && process.env.TRUST_PROXY !== "1" ? ["Security: tellus is behind Cloudflare but TRUST_PROXY=1 is not set on the server, so wrong-password lockouts count Cloudflare's address instead of the visitor's. Add TRUST_PROXY=1 to /etc/mbap/mbap.env and restart."] : []),
  ...(edge.cf && !edge.access ? ["Security: tellus is not behind Cloudflare Access (no Access sign-in was seen). In Cloudflare Zero Trust add an Access application for mbapenergy.com/tellus1 and mbapenergy.com/api/login (only those two: the rest of /api is the website form, Instinct and webhooks), so only you can reach the login."] : []),
  ...(process.env.PRELAUNCH !== "1" && !process.env.TURNSTILE_SECRET ? ["Security: the website quote form has no robot check (Cloudflare Turnstile). Set TURNSTILE_SITEKEY and TURNSTILE_SECRET before launch."] : []),
];
/** The visitor's address. Behind Cloudflare (TRUST_PROXY=1) it is CF-Connecting-IP, which Cloudflare sets itself. Never the first X-Forwarded-For entry: a visitor can write that one. */
const ipOf = (req: IncomingMessage) => String((process.env.TRUST_PROXY === "1" ? req.headers["cf-connecting-ip"] || String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1) : "") || req.socket.remoteAddress || "").trim();
export const lockedOut = (ip: string, now = Date.now()) => (fails.get(ip) ?? []).filter((t) => now - t < 900_000).length >= 10;
export const clearFails = () => { fails.clear(); saveFails(); clearApiFails(); };
export const noteFail = (ip: string, now = Date.now()) => { const l = (fails.get(ip) ?? []).filter((t) => now - t < 900_000); l.push(now); fails.set(ip, l); saveFails(); };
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
  if (path === "/api/cron/tick" && bearerOk(req)) return true;
  const s = readSession(req.headers.cookie); if (!s) return false;
  return req.method === "GET" || req.method === "HEAD" || csrfOk(String(req.headers["x-mbap-csrf"] ?? ""), s.csrf);
}

const SITE = join(here, "..", "site"), MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8" };
/** The public site allows what its pages use: Google Fonts, and Cloudflare Turnstile on the quote form. Everything else stays 'self'. */
const SITE_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-src https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self' mailto:";
function sitePage(path: string): { headers: Record<string, string>; body: Buffer | string } | null {
  let rel: string; try { rel = decodeURIComponent(path); } catch { return null; }
  if (rel.includes("\0") || rel.includes("..") || rel.includes("\\")) return null;
  if (rel === "/") rel = "/index.html"; else if (!/\.[a-z0-9]+$/i.test(rel)) rel += ".html"; // /quote -> quote.html
  const file = join(SITE, rel); if (!file.startsWith(SITE + "/") || /\.md$/i.test(file) || !existsSync(file) || !statSync(file).isFile()) return null;
  const ext = file.slice(file.lastIndexOf(".")).toLowerCase(), type = MIME[ext]; if (!type) return null;
  let body: Buffer | string = readFileSync(file);
  if (ext === ".html" && body.toString().includes("<!--AIRPORTS-->")) { // the airfields we serve, name first and the code in brackets: "Kinshasa (FZAA)"
    const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const opts = getSettings().marketing.airports.map((a) => ({ icao: a.icao, label: `${a.city || getAirport(a.icao)?.name || a.icao} (${a.icao})` })).sort((a, b) => a.label.localeCompare(b.label));
    body = body.toString().replace("<!--AIRPORTS-->", opts.map((o) => `<option value="${esc(o.label)}">${esc(o.label)}</option>`).join("")); }
  if (ext === ".html" && body.toString().includes("<!--TURNSTILE-->")) { const k = (process.env.TURNSTILE_SITEKEY ?? "").replace(/[^\w-]/g, ""); body = body.toString().replace("<!--TURNSTILE-->", k ? `<div class="cf-turnstile" data-sitekey="${k}"></div><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>` : ""); }
  return { headers: { "content-type": type, "content-security-policy": SITE_CSP, "cache-control": ext === ".html" ? "no-cache" : "public, max-age=86400" }, body };
}

createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SEC_HEADERS)) res.setHeader(k, v);
  if (req.headers["cf-connecting-ip"]) { edge.cf = true; if (req.headers["cf-access-jwt-assertion"]) edge.access = true; }
  try {
    const url = new URL(req.url ?? "/", "http://x");
    const path = url.pathname;
    // The agent's control panel ("tellus"): its own address. It still needs the password (and Cloudflare Access in front of it).
    if (req.method === "GET" && (path === "/tellus1" || path === "/tellus1/")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex, nofollow", "cache-control": "no-store" }); return res.end(readFileSync(join(here, "..", "ui", "index.html")));
    }
    // The public website (site/): static files, no secrets in them.
    if ((req.method === "GET" || req.method === "HEAD") && !path.startsWith("/api/") && !path.startsWith("/webhooks/")) { const f = sitePage(path); if (f) { res.writeHead(200, f.headers); return res.end(req.method === "HEAD" ? undefined : f.body); } }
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
        const r = await handleWebRfq(b, ipOf(req), String(req.headers["x-rfq-key"] ?? "") || undefined); res.writeHead(r.code, { "content-type": "application/json", ...cors }); return res.end(JSON.stringify(r.body)); }
    }
    if (path === "/webhooks/twilio" && req.method === "POST") { // Twilio SMS: public URL, every POST must carry a valid X-Twilio-Signature
      const raw = (await readBody(req, 200_000)).toString(), params = Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>, base = (process.env.PUBLIC_URL ?? "").replace(/\/$/, "");
      if (!verifyTwilio(`${base}/webhooks/twilio`, params, String(req.headers["x-twilio-signature"] ?? ""))) { audit({ type: "webhook_bad_signature", hook: "twilio", ip: ipOf(req) }); return json(res, 401, { error: "bad signature" }); }
      res.writeHead(200, { "content-type": "text/xml" }); res.end("<Response/>"); const m = parseTwilio(params);
      if (m) void handleSms(m.from, m.text, m.id).catch((e) => console.error("sms inbound:", e)); return;
    }
    if (/^\/api\/voice\/llm(\/v1)?(\/chat\/completions)?\/?$/.test(path) && req.method === "POST") { // phone agent brain, called by ElevenLabs with its own key
      if (!phoneAgentEnabled()) return json(res, 404, { error: "not enabled" }); if (!voiceAuthOk(String(req.headers.authorization ?? ""))) { audit({ type: "voice_bad_key", ip: ipOf(req) }); return json(res, 401, { error: "unauthorized" }); }
      let b: any; try { b = JSON.parse((await readBody(req, 300_000)).toString() || "{}"); } catch { return json(res, 400, { error: "invalid JSON" }); }
      if (b?.stream === false) { let out = ""; await voiceTurn(b, (s) => { out += s; }); res.writeHead(200, { "content-type": "application/json" }); return res.end(out); }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" }); await voiceTurn(b, (s) => { res.write(s); }); return res.end();
    }
    if (path === "/webhooks/elevenlabs" && req.method === "POST") { // after each call: signed by ElevenLabs
      const raw = (await readBody(req, 5_000_000)).toString();
      if (!verifyElevenLabs(raw, String(req.headers["elevenlabs-signature"] ?? ""))) { audit({ type: "webhook_bad_signature", hook: "elevenlabs", ip: ipOf(req) }); return json(res, 401, { error: "bad signature" }); }
      json(res, 200, { ok: true }); let p: unknown; try { p = JSON.parse(raw); } catch { return; } void handlePostCall(p).catch((e) => console.error("post-call:", e)); return;
    }
    if (path.startsWith("/api/v1/")) { // Instinct: its own key, never the panel token
      if (!apiEnabled()) return json(res, 404, { error: "not enabled" }); const ip = ipOf(req);
      if (apiLockedOut(ip)) return json(res, 429, { error: "too many failed attempts: try again in 15 minutes" });
      if (!authOk(String(req.headers.authorization ?? ""))) { await noteApiFail(ip, path); return json(res, 401, { error: "unauthorized" }); }
      noteApiUse(ip, req.method ?? "GET", path);
      const since = url.searchParams.get("since") || undefined; if (since && Number.isNaN(Date.parse(since))) return json(res, 400, { error: "since must be an ISO timestamp" });
      if (req.method === "GET" && path === "/api/v1/quotes") return json(res, 200, quotesSince(since)); if (req.method === "GET" && path === "/api/v1/messages") return json(res, 200, messagesApi(since)); if (req.method === "GET" && path === "/api/v1/inbound") return json(res, 200, inboundApi(since));
      if (req.method === "GET" && path === "/api/v1/sourcing") return json(res, 200, { cases: sourcingForInstinct() });
      { const sc = /^\/api\/v1\/sourcing\/(S-\d{4})\/candidates$/.exec(path); if (req.method === "POST" && sc) { let b: any; try { b = JSON.parse((await readBody(req, 20_000)).toString() || "{}"); } catch { return json(res, 400, { error: "invalid JSON" }); }
        const name = typeof b?.name === "string" ? b.name.trim().slice(0, 100) : "", email = typeof b?.email === "string" ? b.email.trim().toLowerCase().slice(0, 120) : "", src = typeof b?.sourceUrl === "string" ? b.sourceUrl.trim().slice(0, 300) : "";
        if (!name || !email) return json(res, 400, { error: "name and email are required" }); if (!/^https:\/\/\S+$/.test(src)) return json(res, 400, { error: "sourceUrl (https) is required: the page where you found this supplier" });
        const r = await sendEnquiry(sc[1], { name, email, sourceUrl: src, foundBy: "instinct" }); noteApiEvent(`sourcing ${sc[1]}: candidate ${email.split("@")[1]} -> ${r.split("\n")[0].slice(0, 80)}`);
        return json(res, r.startsWith("REFUSED") ? 400 : 200, r.startsWith("REFUSED") ? { error: r } : { result: r.startsWith("TEST") ? "test_only" : r.startsWith("already") ? "duplicate" : "sent", detail: r.split("\n")[0] }); } }
      { const sm = /^\/api\/v1\/messages\/(M-\d{5})\/send$/.exec(path); if (req.method === "POST" && sm) { const r = await sendQueued(sm[1]); return json(res, r.status, r.body); } }
      if (req.method === "POST" && path === "/api/v1/reports") { let b: unknown; try { b = JSON.parse((await readBody(req, 1_000_000)).toString() || "{}"); } catch { return json(res, 400, { error: "invalid JSON" }); } const r = addReport(b); if (r.status === 200) noteApiEvent(`report ${(r.body as any).id}: ${String((b as any).title ?? "").slice(0, 100)}`); return json(res, r.status, r.body); }
      if (req.method === "POST" && path === "/api/v1/usage") { let b: unknown; try { b = JSON.parse((await readBody(req, 200_000)).toString() || "{}"); } catch { return json(res, 400, { error: "invalid JSON" }); } const r = instinctUsage(b); return json(res, r.status, r.body); }
      if (req.method === "POST" && path === "/api/v1/events") { let b: unknown; try { b = JSON.parse((await readBody(req, 100_000)).toString() || "{}"); } catch { return json(res, 400, { error: "invalid JSON" }); } const r = await handleEvent(b); return json(res, r.status, r.body); }
      return json(res, 404, { error: "unknown endpoint" });
    }
    if (path === "/api/login" && req.method === "POST") {
      const ip = ipOf(req); if (!passwordMode()) return json(res, 404, { error: "password login is not set up: run npm run set-password" });
      if (lockedOut(ip)) { audit({ type: "panel_locked_out", ip }); return json(res, 429, { error: "too many failed attempts: try again in 15 minutes" }); }
      if (!panelUsername()) return json(res, 404, { error: "no panel username is set: run npm run set-password" });
      let b: { username?: unknown; password?: unknown } = {}; try { b = JSON.parse((await readBody(req, 2_000)).toString() || "{}"); } catch { return json(res, 400, { error: "invalid JSON" }); }
      if (!verifyLogin(b.username, b.password)) { noteFail(ip); audit({ type: "panel_login_failed", ip, path }); return json(res, 401, { error: "wrong username or password" }); }
      const s = startSession(); audit({ type: "panel_login_ok", ip }); res.setHeader("set-cookie", sessionCookie(s.id, isHttps(req))); return json(res, 200, { ok: true, csrf: s.csrf });
    }
    if (path === "/api/session" && req.method === "GET") { const s = readSession(req.headers.cookie); return passwordMode() && s ? json(res, 200, { ok: true, csrf: s.csrf }) : json(res, 401, { error: "signed out", passwordMode: passwordMode() }); }
    if (path === "/api/logout" && req.method === "POST") { const s = readSession(req.headers.cookie); if (s && csrfOk(String(req.headers["x-mbap-csrf"] ?? ""), s.csrf)) { endSession(req.headers.cookie); audit({ type: "panel_logout", ip: ipOf(req) }); } res.setHeader("set-cookie", clearCookie(isHttps(req))); return json(res, 200, { ok: true }); }
    if (!path.startsWith("/api/")) { res.writeHead(404, { "content-type": "text/html; charset=utf-8" }); return res.end("<!doctype html><meta charset=utf-8><title>Not found</title><p style=\"font:16px Verdana,sans-serif;padding:40px\">Page not found. <a href=\"/\">Back to m.b.a.p.</a></p>"); } // a mistyped address on the public site is not a failed panel login
    { const ip = ipOf(req); if (lockedOut(ip)) { audit({ type: "panel_locked_out", ip }); return json(res, 429, { error: "too many failed attempts: try again in 15 minutes" }); } if (!authed(req, path)) { noteFail(ip); audit({ type: "panel_login_failed", ip, path }); } }
    if (!authed(req, path)) return json(res, 401, { error: passwordMode() || process.env.MBAP_API_TOKEN ? "unauthorized" : "set MBAP_PASSWORD_HASH (npm run set-password) to enable the panel" });

    const s = getSettings();
    if (req.method === "GET" && path === "/api/state") {
      return json(res, 200, { ownerEmail: s.ownerEmail, timezone: s.timezone, voice: voiceEnabled(),
        whatsappLines: Object.values(lines()).length, integrations: { llm: { provider: provider(), configured: llmConfigured() }, microsoft365: graphConfigured(), whatsapp: waConfigured(), elevenlabs: voiceEnabled(), instinct: apiEnabled() },
        setup: ((m) => [...edgeWarnings(), ...(m.length ? [`No refueller on file for ${m.join(", ")}: add one in Logistics (+) before launch, or nobody can be asked to fuel there.`] : [])])(LG.airportsWithoutRefueller()),
        agents: agents.map((a) => ({ id: a.id, name: a.name, audience: "internal", model: a.model, tools: a.tools.length, mailbox: mailboxOf(a.id) ?? null, ...s.agents[a.id] })) });
    }
    if (req.method === "POST" && path === "/api/settings") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}") as { ownerEmail?: string };
      if (b.ownerEmail !== undefined) { if (b.ownerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.ownerEmail)) return json(res, 400, { error: "invalid email" }); s.ownerEmail = b.ownerEmail; saveSettings(); }
      return json(res, 200, { ownerEmail: s.ownerEmail });
    }
    const am = /^\/api\/agents\/([a-z-]+)$/.exec(path);
    if (req.method === "POST" && am) {
      const id = am[1] as AgentId; if (!ALL_AGENT_IDS.includes(id)) return json(res, 404, { error: "unknown agent" });
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}") as { enabled?: boolean; emailMode?: string }, c = s.agents[id];
      if (typeof b.enabled === "boolean") c.enabled = b.enabled;
      if (b.emailMode === "ask" || b.emailMode === "send") c.emailMode = b.emailMode;
      saveSettings(); return json(res, 200, c);
    }
    if (req.method === "POST" && path === "/api/cron/tick") return json(res, 200, { ran: await tick() });

    if (req.method === "GET" && path === "/api/quotes") { const sh = currentSheet(); return json(res, 200, { ...QT.quotesOverview(), sheet: sh && { ...sh, rows: sh.rows.map((r) => { const ap = getAirport(r.icao); return { ...r, iata: ap?.iata ?? null, airportName: ap?.name ?? null }; }) }, pricing: s.pricing, awaitingSuppliers: awaitingPrices() }); }
    if (req.method === "POST" && path === "/api/quotes/answering") { // on by default; off only with the owner's password (a stray click or an open laptop cannot stop the quotes)
      const b = JSON.parse((await readBody(req, 5_000)).toString() || "{}") as Record<string, any>, { passwordMode, verifyPassword } = await import("./core/panelAuth.js");
      if (b.on === true) { s.quotes.enabled = true; saveSettings(); audit({ type: "quotes_answering", on: true }); return json(res, 200, { result: "on" }); }
      if (b.on !== false) return json(res, 400, { error: "on must be true or false" });
      if (!passwordMode() || typeof b.password !== "string" || !verifyPassword(b.password)) { audit({ type: "quotes_answering_refused" }); return json(res, 403, { error: passwordMode() ? "Wrong password: quotation requests are still answered." : "Set a tellus password first (npm run set-password): it is needed to turn this off." }); }
      s.quotes.enabled = false; saveSettings(); audit({ type: "quotes_answering", on: false }); return json(res, 200, { result: "off" }); }
    if (req.method === "POST" && path === "/api/quotes/settings") {
      const b = JSON.parse((await readBody(req, 100_000)).toString() || "{}") as Record<string, any>, c = s.quotes;
      for (const k of ["autoSend", "autoSendKnownOnly", "ackInstantly", "autoConfirmAccept"] as const) if (typeof b[k] === "boolean") c[k] = b[k]; // answering on/off has its own switch, with the password to turn it off
      for (const [k, lo, hi] of [["maxAutoLitres", 1, 5e6], ["validityDays", 1, 30], ["slaMinutes", 5, 480], ["nudgeMinutes", 1, 120]] as const) { if (b[k] === undefined) continue; const v = Number(b[k]); if (!Number.isFinite(v) || v < lo || v > hi) return json(res, 400, { error: `${k} must be between ${lo} and ${hi}` }); c[k] = v; }
      if (b.template && typeof b.template === "object") for (const k of Object.keys(c.template) as (keyof typeof c.template)[]) if (typeof b.template[k] === "string") c.template[k] = b.template[k].slice(0, 600);
      if (Array.isArray(b.airports)) { const out = []; for (const a of b.airports) { const ap = getAirport(String(a?.icao ?? "")); if (!ap) return json(res, 400, { error: `unknown airport ${a?.icao}` }); out.push({ icao: ap.icao, minLitres: a.minLitres ? Number(a.minLitres) : undefined, leadHours: a.leadHours ? Number(a.leadHours) : undefined, note: a.note ? String(a.note).slice(0, 200) : undefined }); } c.airports = out; }
      saveSettings(); return json(res, 200, { settings: c, templateMissing: QT.templateMissing() });
    }
    if (req.method === "POST" && path === "/api/quotes/client-price") { const b = JSON.parse((await readBody(req, 5_000)).toString() || "{}") as Record<string, any>, r = await QT.setClientPrice(String(b.id ?? ""), Number(b.usdPerL)); return r.startsWith("REFUSED") || r === "unknown quote" ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "GET" && path === "/api/reports") { const id = url.searchParams.get("id"); if (id) { const r = getReport(id); return r ? json(res, 200, r) : json(res, 404, { error: "unknown report" }); } return json(res, 200, { reports: listReports() }); }
    if (req.method === "GET" && path === "/api/instinct/accepts") return json(res, 200, { accepts: pendingAccepts().map((p) => { const q = QT.getQuote(p.quoteId); return { ...p, code: undefined, client: q ? q.contact.company ?? q.contact.name ?? q.contact.email ?? q.contact.phone : undefined, airport: q?.airport, litres: q?.litres, priceUsdPerL: q?.priceUsdPerL, validUntil: q?.validUntil, test: q ? isTestQuote(q) : false }; }) });
    if (req.method === "POST" && path === "/api/instinct/accept") { const b = JSON.parse((await readBody(req, 5_000)).toString() || "{}") as Record<string, any>; if (b.decision !== "confirm" && b.decision !== "refuse") return json(res, 400, { error: "decision must be confirm or refuse" }); const r = await decideAccept(String(b.quoteId ?? "").toUpperCase(), b.decision === "confirm"); return /no acceptance is waiting|not recorded/.test(r) ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "POST" && path === "/api/quotes/decision") {
      const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>, id = String(b.id ?? "");
      if (b.decision === "decline") { const r = QT.declineQuote(id, b.note, "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
      if (b.decision !== "approve" && b.decision !== "edit") return json(res, 400, { error: "decision must be approve, edit or decline" });
      if (b.priceUsdPerL !== undefined || b.litres !== undefined || b.validityDays !== undefined) { const e = QT.editQuote(id, { priceUsdPerL: b.priceUsdPerL === undefined ? undefined : Number(b.priceUsdPerL), litres: b.litres === undefined ? undefined : Number(b.litres), validityDays: b.validityDays === undefined ? undefined : Number(b.validityDays) }, "internal"); if (e.startsWith("REFUSED")) return json(res, 400, { error: e }); }
      if (b.decision === "edit") return json(res, 200, { result: "updated" });
      const r = await QT.approveQuote(id, "internal"); return r.startsWith("REFUSED") || r.startsWith("FAILED") ? json(res, 400, { error: r }) : json(res, 200, { result: r });
    }
    if (req.method === "POST" && path === "/api/prices/fee") { // the one fee every quote uses (or back to the quarterly plan)
      const b = JSON.parse((await readBody(req, 2_000)).toString() || "{}") as Record<string, any>, c = s.pricing;
      if (b.mode === "plan") c.fixedFeeUsdPerL = null;
      else { const v = Number(b.usdPerL); if (!(Number.isFinite(v) && v > 0 && v <= 0.2)) return json(res, 400, { error: "the fee must be above 0 and at most 0.2 USD per litre" });
        if (v < (c.absoluteFloorUsdPerL ?? 0)) return json(res, 400, { error: `the fee cannot be below the absolute floor fee (${c.absoluteFloorUsdPerL} USD/L)` }); c.fixedFeeUsdPerL = +v.toFixed(6); }
      saveSettings(); audit({ type: "fee_set", fixed: c.fixedFeeUsdPerL ?? null }); const sh = computeDailyPrices(); return json(res, 200, { pricing: c, sheet: sh, result: c.fixedFeeUsdPerL ? `Every new quote now uses a fee of ${c.fixedFeeUsdPerL} USD per litre.` : "New quotes use the quarterly plan again." }); }
    if (req.method === "POST" && path === "/api/prices/settings") {
      const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>, c = s.pricing;
      for (const k of ["requestDaily", "requestAutoSend", "chaseLate"] as const) if (typeof b[k] === "boolean") c[k] = b[k];
      for (const [k, lo, hi] of [["absoluteFloorUsdPerL", 0, 0.01], ["quoteMaxAgeDays", 0, 14], ["spikePct", 0.1, 50], ["collectEveryHours", 1, 12], ["maxCounters", 0, 6]] as const) { if (b[k] === undefined) continue; const v = Number(b[k]); if (!Number.isFinite(v) || v < lo || v > hi) return json(res, 400, { error: `${k} must be between ${lo} and ${hi}` }); c[k] = v; }
      if (b.salesStart !== undefined) { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.salesStart)) || Number.isNaN(Date.parse(String(b.salesStart)))) return json(res, 400, { error: "salesStart must be YYYY-MM-DD" }); c.salesStart = String(b.salesStart); }
      if (b.feeUsdPerL !== undefined) { const v = b.feeUsdPerL; if (!Array.isArray(v) || v.length !== 12 || v.some((x: unknown) => !(Number(x) > 0 && Number(x) <= 1))) return json(res, 400, { error: "feeUsdPerL needs 12 fees (quarters 1 to 12), each above 0 and at most 1 USD per litre" }); c.feeUsdPerL = v.map(Number); }
      if (b.actualLitres !== undefined) { const v = b.actualLitres; if (!Array.isArray(v) || v.length !== 12 || v.some((x: unknown) => x !== null && !(Number.isFinite(Number(x)) && Number(x) >= 0))) return json(res, 400, { error: "actualLitres needs 12 entries (quarters 1 to 12): litres invoiced, or null if not entered yet" }); c.actualLitres = v.map((x: unknown) => (x === null ? null : Number(x))); }
      saveSettings(); const sh = computeDailyPrices(); return json(res, 200, { pricing: c, sheet: sh });
    }
    if (req.method === "GET" && path === "/api/prices/pending") return json(res, 200, { prices: pendingPrices(), offers: pendingOffers(), messages: pendingMessages().map((m) => ({ id: m.id, supplier: getSupplier(m.supplierId)?.name ?? m.supplierId, to: m.to, kind: m.kind, subject: m.subject, body: m.body, created: m.created })), sourcing: sourcingView() });
    if (req.method === "POST" && path === "/api/prices/decide") { const b = JSON.parse((await readBody(req, 5_000)).toString() || "{}") as Record<string, any>; const id = String(b.id ?? ""), ok = b.approve === true;
      const r = /^S-\d{4}\.\d+$/i.test(id) ? await decideOutreach(id, ok) : await decidePrice(id, ok, "internal"); if (/^(REFUSED|no enquiry)/.test(r)) return json(res, 400, { error: r }); if (ok && !/^S-/i.test(id)) computeDailyPrices(); return json(res, 200, { result: r }); }
    if (req.method === "GET" && path === "/api/ai-costs") { const q = url.searchParams; return json(res, 200, { ...aiCosts({ from: q.get("from") ?? undefined, to: q.get("to") ?? undefined, group: (q.get("group") ?? "day") as any }, { ...Object.fromEntries(agents.map((a) => [a.id, a.name])) }, new Date()), perRequest: requestCosts({ from: q.get("from") ?? undefined, to: q.get("to") ?? undefined }), account: await openRouterAccount() }); }
    if (req.method === "GET" && path === "/api/analytics") { const q = url.searchParams; return json(res, 200, analytics({ from: q.get("from") ?? undefined, to: q.get("to") ?? undefined, group: (q.get("group") ?? "day") as any })); }
    if (req.method === "POST" && path === "/api/sourcing/decide") { const b = JSON.parse((await readBody(req, 5_000)).toString() || "{}") as Record<string, any>; const r = await keepOrClose(String(b.id ?? ""), b.keep === true); return /^REFUSED/.test(r) ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "POST" && path === "/api/procurement/resolve") { const b = JSON.parse((await readBody(req, 5_000)).toString() || "{}") as Record<string, any>; try { return json(res, 200, { result: await resolveSupplierMessage(String(b.id ?? ""), b.send === true) }); } catch (e) { return json(res, 400, { error: String((e as Error).message ?? e).slice(0, 200) }); } }
    if (req.method === "POST" && path === "/api/suppliers/save") { const b = JSON.parse((await readBody(req, 5_000)).toString() || "{}") as Record<string, any>, str = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : undefined);
      const name = str(b.name, 100), country = str(b.country, 60) ?? "unknown", category = ["fuel_supply", "depot_into_plane", "logistics", "other"].includes(b.category) ? b.category : "fuel_supply", airports = String(b.airports ?? "").toUpperCase().split(/[^A-Z]+/).filter((x) => /^[A-Z]{4}$/.test(x));
      if (!name) return json(res, 400, { error: "name is required" }); const r = saveSupplier({ name, country, category, airports, email: str(b.email, 120), contactName: str(b.contactName, 80), phone: str(b.phone, 30) }, "internal"); if (!r.ok) return json(res, 400, { error: r.error });
      const status = ["approved", "incumbent", "prospect", "blocked"].includes(b.status) ? b.status : undefined; if (status) setSupplierStatus(r.id, status, "internal"); return json(res, 200, { result: `${name} saved${status ? " as " + status : ""}`, id: r.id }); }
    if (req.method === "POST" && path === "/api/suppliers/status") { const b = JSON.parse((await readBody(req, 2_000)).toString() || "{}") as Record<string, any>; if (!["approved", "incumbent", "prospect", "blocked"].includes(b.status)) return json(res, 400, { error: "status must be approved, incumbent, prospect or blocked" }); const r = setSupplierStatus(String(b.id ?? ""), b.status, "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "GET" && path === "/api/suppliers/prices") return json(res, 200, { suppliers: supplierStatusList(), chaseLate: s.pricing.chaseLate });
    if (req.method === "POST" && path === "/api/suppliers/cadence") { const b = JSON.parse((await readBody(req, 5_000)).toString() || "{}") as Record<string, any>; const r = setCadence(String(b.id ?? ""), b.clear ? null : { every: b.every, weekday: b.weekday === undefined ? undefined : Number(b.weekday), dayOfMonth: b.dayOfMonth === undefined ? undefined : Number(b.dayOfMonth) }, "owner"); return r === "saved" || r === "cleared" ? json(res, 200, { result: r }) : json(res, 400, { error: r }); }
    if (req.method === "POST" && path === "/api/prices/compute") { const sh = computeDailyPrices(); await raiseFlags(sh); return json(res, 200, sh); }
    if (req.method === "POST" && path === "/api/prices/override") {
      const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>;
      const r = overrideRow(String(b.icao ?? ""), { sell: b.sellUsdPerL ? Number(b.sellUsdPerL) : undefined, floor: b.floorUsdPerL ? Number(b.floorUsdPerL) : undefined }, "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r });
    }
    if (req.method === "GET" && path === "/api/logistics") { const D = await import("./core/documents.js"), o = LG.logisticsOverview() as Record<string, any>; return json(res, 200, { ...o, contractNotes: Object.fromEntries(D.listDocs().filter((d) => d.status === "read").flatMap((d) => d.airports ?? []).filter((v, i, a) => a.indexOf(v) === i).map((icao) => [icao, D.notesFor(icao)])) }); }
    if (req.method === "GET" && path === "/api/documents") { const D = await import("./core/documents.js"), P = await import("./core/procurement.js"); const { getAirport } = await import("./data/airports.js"), nm = (i: string | null) => { const a = i ? getAirport(i) : undefined; return a ? `${a.name} (${a.icao})` : i ?? "any airport"; }; return json(res, 200, { docs: D.listDocs().map((d) => ({ ...d, sha: undefined, airportNames: (d.airports ?? []).map(nm) })), prices: P.latestPrices().map((p) => ({ ...p, place: nm(p.airport) })) }); }
    if (req.method === "POST" && path === "/api/documents/upload") { const D = await import("./core/documents.js"); let b: any; try { b = JSON.parse((await readBody(req, 15_000_000)).toString() || "{}"); } catch { return json(res, 400, { error: "invalid upload" }); }
      const r = D.addDocument(String(b.name ?? "").slice(0, 200), Buffer.from(String(b.data ?? ""), "base64")); return typeof r === "string" ? json(res, 400, { error: r }) : json(res, 200, { doc: r }); }
    if (req.method === "POST" && (path === "/api/documents/delete" || path === "/api/documents/reread" || path === "/api/prices/undo")) { const b = JSON.parse((await readBody(req, 2_000)).toString() || "{}") as Record<string, any>, id = String(b.id ?? "").toUpperCase();
      if (path === "/api/prices/undo") { const P = await import("./core/procurement.js"), r = await P.undoAutoPrice(id, "internal"); if (r.startsWith("REFUSED")) return json(res, 400, { error: r }); computeDailyPrices(); return json(res, 200, { result: r }); }
      const D = await import("./core/documents.js"); if (!D.getDoc(id)) return json(res, 400, { error: "unknown document" });
      if (path === "/api/documents/delete") return json(res, 200, { result: D.deleteDocument(id) });
      if (D.isReading(id)) return json(res, 400, { error: `${id} is being read right now: wait for it to finish.` }); void D.readDocument(id).catch(() => undefined); return json(res, 200, { result: "reading again" }); }
    if (req.method === "GET" && path === "/api/documents/file") { const D = await import("./core/documents.js"), f = D.docFile(String(url.searchParams.get("id") ?? "").toUpperCase()); if (!f) return json(res, 404, { error: "not found" });
      res.writeHead(200, { "content-type": f.type, "content-disposition": `inline; filename="${f.name.replace(/[^\w .()-]/g, "_")}"`, "cache-control": "no-store", "x-content-type-options": "nosniff", ...(f.type === "application/pdf" ? {} : { "content-security-policy": "sandbox" }), "x-robots-tag": "noindex" }); return res.end(readFileSync(f.path)); }
    if (req.method === "POST" && path === "/api/logistics") {
      const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>, c = s.logistics;
      for (const k of ["enabled", "autoSend", "customerUpdates"] as const) if (typeof b[k] === "boolean") c[k] = b[k];
      for (const [k, lo, hi] of [["chaseHours", 1, 48], ["maxChases", 0, 5], ["checkMinutes", 5, 120]] as const) { if (b[k] === undefined) continue; const v = Number(b[k]); if (!Number.isFinite(v) || v < lo || v > hi) return json(res, 400, { error: `${k} must be between ${lo} and ${hi}` }); c[k] = v; }
      saveSettings(); return json(res, 200, c);
    }
    if (req.method === "POST" && path === "/api/logistics/message") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as { id?: string; approve?: boolean }; const r = await LG.resolveMessage(String(b.id ?? ""), b.approve === true, "internal"); return r.startsWith("REFUSED") || r.startsWith("FAILED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "POST" && path === "/api/logistics/dispatch") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as { jobId?: string }; return json(res, 200, { result: await LG.dispatchJob(String(b.jobId ?? ""), "internal") }); }
    if (req.method === "POST" && path === "/api/logistics/airfield") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>; const r = LG.setAirfield(String(b.icao ?? ""), b.by, typeof b.note === "string" ? b.note : undefined, "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "GET" && path === "/api/quotes/pdf") { // the quotation PDF exactly as the client gets (or got) it, to look at in tellus
      const Qm = await import("./core/quoting.js"), q = Qm.getQuote((url.searchParams.get("id") ?? "").trim().toUpperCase());
      if (!q) return json(res, 404, { error: "unknown quote" }); if (q.priceUsdPerL === undefined) return json(res, 400, { error: `${q.id} has no price yet, so there is no quotation to show` });
      const pdf = await Qm.quotePdfFor(q); res.writeHead(200, { "content-type": "application/pdf", "content-disposition": `inline; filename="Quotation-${q.id}.pdf"`, "cache-control": "no-store", "x-robots-tag": "noindex" }); return res.end(pdf); }
    if (req.method === "GET" && path === "/api/notices") { const C = await import("./core/supplierChoice.js"); return json(res, 200, { notices: C.openNotices() }); }
    if (req.method === "POST" && (path === "/api/notices/choose" || path === "/api/notices/dismiss")) { const b = JSON.parse((await readBody(req, 5_000)).toString() || "{}") as Record<string, any>, C = await import("./core/supplierChoice.js");
      const n = C.openNotices().find((x) => x.id === b.id); if (!n) return json(res, 409, { error: "already answered" });
      const r = path.endsWith("choose") ? await C.chooseForRef(n.ref, String(b.supplierId ?? ""), "internal") : C.dismissNotice(n.id, "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "GET" && path === "/api/suppliers/volumes") { const V = await import("./core/supplierVolume.js"), { getQuote } = await import("./core/quoting.js");
      const waiting = LG.listJobs().filter((j) => !j.supplierId && j.status !== "fuelled" && j.status !== "cancelled" && (j.supplierRec?.candidates ?? 0) > 1).map((j) => ({ id: j.id, airport: j.airport, airportName: j.airportName, litres: j.details.litres ?? j.quotedLitres, status: j.status, rec: V.recommendSupplier(j.airport, j.details.litres ?? j.quotedLitres, { sellUsdPerL: getQuote(j.quoteId)?.priceUsdPerL }) }));
      const chosen = LG.listJobs().filter((j) => j.supplierChoice).slice(0, 30).map((j) => ({ id: j.id, airport: j.airport, supplier: j.supplierName, by: j.supplierChoice!.by, followedRec: j.supplierChoice!.followedRec, at: j.supplierChoice!.at, status: j.status }));
      return json(res, 200, { ...V.supplierVolumes(), waiting, chosen }); }
    if (req.method === "GET" && path === "/api/suppliers/recommend") { const V = await import("./core/supplierVolume.js"), icao = (url.searchParams.get("icao") ?? "").trim().toUpperCase(), litres = Number(url.searchParams.get("litres") ?? 10000);
      const { getAirport } = await import("./data/airports.js"); if (!getAirport(icao)) return json(res, 400, { error: "unknown airport" }); return json(res, 200, V.recommendSupplier(icao, litres > 0 && litres < 1e7 ? litres : 10000)); }
    if (req.method === "POST" && path === "/api/suppliers/choose") { const b = JSON.parse((await readBody(req, 5_000)).toString() || "{}") as Record<string, any>; const r = await LG.chooseSupplier(String(b.jobId ?? ""), String(b.supplierId ?? ""), "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "POST" && path === "/api/suppliers/policy") { const b = JSON.parse((await readBody(req, 5_000)).toString() || "{}") as Record<string, any>, V = await import("./core/supplierVolume.js");
      const r = b.supplierId ? V.setBaseline(String(b.supplierId), Number(b.litres), typeof b.note === "string" ? b.note : undefined, "internal") : V.setVolumePolicy({ maxPremiumUsdPerL: b.maxPremiumUsdPerL === undefined ? undefined : Number(b.maxPremiumUsdPerL), maxShare: b.maxShare === undefined ? undefined : Number(b.maxShare) }, "internal");
      return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "GET" && path === "/api/airports/search") { const q = (url.searchParams.get("q") ?? "").trim().slice(0, 60); const { searchAirports, getAirport } = await import("./data/airports.js"), { countryOf } = await import("./data/countries.js"); const hits = q.length < 2 ? [] : [...new Map([getAirport(q), ...searchAirports(q, 10)].filter(Boolean).map((a) => [a!.icao, a!])).values()].slice(0, 10); return json(res, 200, { airports: hits.map((a) => ({ icao: a.icao, iata: a.iata, name: a.name, country: countryOf(a.icao).country })) }); }
    if (req.method === "POST" && path === "/api/logistics/party") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>; const r = LG.saveParty(b as any, "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "POST" && path === "/api/logistics/party/remove") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as { id?: string }; const r = LG.removeParty(String(b.id ?? ""), "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "POST" && path === "/api/logistics/job") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>; const r = await LG.updateJob(String(b.id ?? ""), { status: b.status, confirmedSlot: b.confirmedSlot, releaseRef: b.releaseRef, refuellerContact: b.refuellerContact, actualLitres: b.actualLitres ? Number(b.actualLitres) : undefined, deliveryDoc: b.deliveryDoc, note: b.note }, "internal"); return r.startsWith("REFUSED") ? json(res, 400, { error: r }) : json(res, 200, { result: r }); }
    if (req.method === "POST" && path === "/api/logistics/confirm") { const b = JSON.parse((await readBody(req, 20_000)).toString() || "{}") as Record<string, any>; const r = await LG.confirmSale(b as any, "panel"); return r.ok ? json(res, 200, { job: r.job.id, status: r.job.status, missing: r.missing }) : json(res, 400, { error: r.error }); }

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
      // The owner has ONE ongoing conversation per desk, saved on the server (it survives restarts, other tabs and other devices).
      const sess = external ? getSession(sid, { kind: "external" }) : getSession(`owner:${want ?? "desk"}`, { kind: "internal" });
      // Only agents the owner switched on can answer; external contacts can only ever reach customer-facing ones.
      let pool = agents.filter((a) => s.agents[a.id].enabled);
      if (sess.actor.kind === "external") pool = pool.filter((a) => !INTERNAL_ONLY.has(a.id));
      if (!pool.length) return json(res, 503, { error: "no agents available" });
      if (want && !pool.find((a) => a.id === want)) return json(res, 409, { error: `agent ${want} is switched off` });
      const out = await withCostRef(requestRefIn(message), async () => { const agent = pool.find((a) => a.id === want) ?? (await route(pool, message)); return runAgent(agent, sess, message); }); // owner-desk work about one request is counted on it
      saveSession(sess, { user: message, reply: out.text });
      return json(res, 200, { agent: out.agent, text: out.text });
    }
    if (req.method === "GET" && path === "/api/chat/history") { const a = url.searchParams.get("agent") ?? "desk"; return json(res, 200, { lines: chatLog(`owner:${a}`) }); }
    json(res, 404, { error: "not found" });
  } catch (e) { console.error(e); if (!res.headersSent) json(res, 500, { error: "something went wrong" }); else res.end(); } // details stay in the server log, never sent to the caller
}).listen(Number(process.env.PORT ?? 8787), process.env.HOST ?? "127.0.0.1", () => { console.log("MBAP control panel on :" + (process.env.PORT ?? 8787)); if (!passwordMode()) console.warn("WARNING: MBAP_PASSWORD_HASH is not set, so nobody can sign in to the panel. Run: npm run set-password"); for (const w of configWarnings()) console.warn("WARNING: " + w); startScheduler(); });
