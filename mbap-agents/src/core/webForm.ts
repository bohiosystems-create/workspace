import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { audit } from "./audit.js";
import { handleQuoteText } from "./quoteText.js";
import { handleQuoteMail, quoteMailbox } from "./quoteJobs.js";
import { runAgent } from "./agent.js";
import { sendMail } from "./mail.js";
import { prelaunch, PRELAUNCH_TEXT } from "./prelaunch.js";
import { loadJson, saveJson } from "./persist.js";

/** Pre-launch form notes: at most 3 to one address in 24 hours, so the form cannot be used to flood someone's inbox from rfq@. */
export const PRELAUNCH_WEB_CAP = 3;
/** The same person sending exactly the same details again within 24 hours: answered at once on the page, no second email, no second record copy. */
function sameAsLast(email: string, lines: string[], now: Date): boolean {
  const fp = createHash("sha256").update(lines.join("\n").toLowerCase().replace(/\s+/g, " ")).digest("hex").slice(0, 32), t = now.getTime(), st = loadJson<Record<string, { fp: string; t: number }>>("prelaunch-web-last", {});
  const same = st[email]?.fp === fp && t - st[email].t < 86_400_000; if (same) return true;
  st[email] = { fp, t }; for (const k of Object.keys(st)) if (t - st[k].t >= 86_400_000) delete st[k]; saveJson("prelaunch-web-last", st); return false;
}
function prelaunchWebAllowed(email: string, now: Date): boolean {
  const st = loadJson<Record<string, number[]>>("prelaunch-web", {}), t = now.getTime(), l = (st[email] ?? []).filter((x) => t - x < 86_400_000);
  if (l.length >= PRELAUNCH_WEB_CAP) return false; l.push(t); st[email] = l; for (const k of Object.keys(st)) if (!st[k].some((x) => t - x < 86_400_000)) delete st[k]; saveJson("prelaunch-web", st); return true;
}

/**
 * RFQ from the website form: POST /api/rfq (JSON or form). Public, so: optional shared key (RFQ_FORM_KEY), a hidden honeypot field, a size limit,
 * at most 5 submissions per IP per hour, and a valid email address. It then runs through exactly the same pipeline as an emailed request, and every reply goes to the email given.
 */
const hits = new Map<string, number[]>();
const clean = (v: unknown, n: number) => String(v ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, n);
export const corsHeaders = (origin: string | undefined) => { const allow = (process.env.RFQ_ALLOWED_ORIGIN ?? "").split(",").map((x) => x.trim()).filter(Boolean); return allow.length && origin && (allow.includes(origin) || allow.includes("*")) ? { "access-control-allow-origin": origin, "access-control-allow-headers": "content-type,x-rfq-key", "access-control-allow-methods": "POST,OPTIONS", vary: "origin" } : {}; };
/** Cloudflare Turnstile: the browser widget gives a one-time token, we confirm it with Cloudflare. Off unless TURNSTILE_SECRET is set. */
export async function turnstileOk(token: string | undefined, ip: string, f: typeof fetch = fetch): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET; if (!secret) return true; if (!token) return false;
  try { const r = await f("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: new URLSearchParams({ secret, response: token, remoteip: ip }), signal: AbortSignal.timeout(8000) }); return !!((await r.json()) as { success?: boolean }).success; } catch { return false; }
}
export async function handleWebRfq(b: Record<string, unknown>, ip: string, key: string | undefined, run: typeof runAgent = runAgent, now = new Date(), f: typeof fetch = fetch): Promise<{ code: number; body: unknown }> {
  if (process.env.RFQ_FORM_KEY && key !== process.env.RFQ_FORM_KEY) return { code: 401, body: { error: "unauthorized" } };
  if (clean(b.website ?? b.company_url ?? b.hp, 50)) return { code: 200, body: { ok: true } }; // honeypot: bots fill it, the answer looks the same
  const t = (hits.get(ip) ?? []).filter((x) => now.getTime() - x < 3_600_000); if (t.length >= 5) return { code: 429, body: { error: "too many requests" } }; t.push(now.getTime()); hits.set(ip, t);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((x) => now.getTime() - x < 3_600_000)) hits.delete(k); // old addresses are forgotten, so the list cannot grow without end
  if (!(await turnstileOk(clean(b["cf-turnstile-response"] ?? b.turnstile, 2000), ip, f))) return { code: 403, body: { error: "captcha failed" } };
  const email = clean(b.email, 120).toLowerCase(), phone = clean(b.phone, 30), digits = phone.replace(/\D/g, ""), goodEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
  if (!goodEmail && !(digits.length >= 8 && digits.length <= 15)) return { code: 400, body: { error: "a valid email address or phone number is required" } };
  const F: [string, string][] = [["Name", "name"], ["Company", "company"], ["Phone", "phone"], ["Airport", "airport"], ["Uplift date", "uplift_date"], ["Quantity", "quantity"], ["Unit", "unit"], ["Aircraft", "aircraft"], ["Product", "product"], ["Message", "message"]];
  const lines = F.map(([l, k]) => [l, clean(b[k] ?? b[k.replace(/_./g, (m) => m[1].toUpperCase())], k === "message" ? 1500 : 120)]).filter(([, v]) => v).map(([l, v]) => `${l}: ${v}`);
  { const qi = lines.findIndex((l) => l.startsWith("Quantity: ")), ui = lines.findIndex((l) => l.startsWith("Unit: ")); if (qi >= 0 && ui >= 0) { lines[qi] += " " + lines[ui].slice(6); lines.splice(ui, 1); } } // "Quantity: 5000 litres" on one line, so code can read it
  if (lines.length < 2) return { code: 400, body: { error: "please tell us the airport and the quantity" } };
  const mailbox = quoteMailbox(), id = `web-${randomUUID()}`, text = `Request received through the website form.\n${lines.join("\n")}`;
  // what the "received" note repeats back: the fields only (airport, date, quantity...), never the free-text message, so nobody can make rfq@ send their own words to someone else
  const echo = lines.filter((l) => !/^Message:/.test(l)).join("\n");
  if (prelaunch() && goodEmail && sameAsLast(email, lines, now)) { audit({ type: "prelaunch_reply_skipped", via: "web", reason: "same details sent again" }); return { code: 200, body: { ok: true, message: "Thank you for getting in touch with m.b.a.p. We will be starting operations in January 2027. We have already sent you a confirmation email for these details." } }; }
  // every web request also lands in the quote mailbox (rfq@) as a record, whatever happens next; "Reply" goes to the client. Our own mail read back is skipped by the poller.
  if (mailbox) void sendMail({ to: mailbox, from: mailbox, ...(goodEmail ? { replyTo: email } : {}), subject: `Website request: ${clean(b.airport, 40) || "fuel"}${goodEmail ? ` from ${email}` : phone ? ` from ${phone}` : ""}`, body: `${text}\n${goodEmail ? `Email: ${email}` : ""}\n\nReference ${id}. This is a record copy: the client has been answered automatically, or will be once quoting is on.`, kind: "report", ref: id, gate: { audience: "owner" } }).catch((e) => audit({ type: "web_rfq_record_failed", error: String(e).slice(0, 120) }));
  if (prelaunch()) { // not open yet: every enquiry with an email gets the fixed thank-you note, nothing is quoted (the record copy above still goes to rfq@)
    if (goodEmail && !prelaunchWebAllowed(email, now)) { audit({ type: "prelaunch_reply_skipped", via: "web", reason: "3 already sent to this address today" }); return { code: 200, body: { ok: true, message: "Thank you for getting in touch with m.b.a.p. We will be starting operations in January 2027. We have already sent you a confirmation email today." } }; }
    if (goodEmail) { void sendMail({ to: email, from: mailbox || undefined, subject: "Thank you for getting in touch with m.b.a.p.", body: PRELAUNCH_TEXT, kind: "report", ref: "prelaunch-web", gate: { audience: "client", prelaunchThanks: true } }).then(() => audit({ type: "prelaunch_reply_sent", via: "web" })).catch((e) => audit({ type: "prelaunch_reply_failed", via: "web", error: String(e).slice(0, 120) })); }
    audit({ type: "web_rfq", id, prelaunch: true });
    return { code: 200, body: { ok: true, message: goodEmail ? "Thank you for getting in touch with m.b.a.p. We will be starting operations in January 2027. We have sent you a confirmation email." : "Thank you for getting in touch with m.b.a.p. We will be starting operations in January 2027. From then on, feel free to get in touch with any fuel request." } };
  }
  if (!goodEmail) { void handleQuoteText({ channel: "sms", from: "+" + digits, id, text, echo }, run, now).catch((e) => audit({ type: "web_rfq_failed", error: String(e).slice(0, 120) })); audit({ type: "web_rfq", id, channel: "sms" }); return { code: 200, body: { ok: true, message: "Thank you. We have received your request and will reply by text message." } }; }
  void handleQuoteMail({ id, subject: "Website fuel request", from: email, body: text, echo }, mailbox, run, now).catch((e) => audit({ type: "web_rfq_failed", error: String(e).slice(0, 120) }));
  audit({ type: "web_rfq", id }); return { code: 200, body: { ok: true, message: "Thank you. We have received your request and will reply by email." } };
}
