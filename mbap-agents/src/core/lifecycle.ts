import { audit } from "./audit.js";
import { sendMail } from "./mail.js";
import { mailboxOf } from "./mailboxes.js";
import { sendSms } from "./twilio.js";
import { sendWhatsAppText, waConfigured } from "./whatsapp.js";
import { isOwnerNumber } from "./lines.js";
import { chasesPaused, pauseChases, resumeChases } from "./pause.js";
import { listQuotes, cfg, mayWrite, type Quote } from "./quoting.js";
import { cases } from "./sourcing.js";
import { proposals } from "../data/ceilings.js";
import { listTasks } from "./procurement.js";
import { loadJson, saveJson } from "./persist.js";
import { getSettings } from "./settings.js";
import { utcDay } from "./clock.js";
import { nowInTz } from "./scheduler.js";

/** A short note to a client on the channel their request came in on (never a price, never a time promise). */
export async function sendClientNote(q: Quote, subject: string, body: string): Promise<void> {
  const to = q.contact.email ?? q.contact.phone ?? ""; if (!to || !mayWrite(to)) return;
  if (q.channel === "sms" && q.contact.phone) return void (await sendSms(q.contact.phone, `${body}\n\n${cfg().template.closing ?? ""}`.trim(), { audience: "client", quoteId: q.id }));
  if (q.channel === "whatsapp" || (!q.contact.email && q.contact.phone)) { await sendWhatsAppText(q.contact.phone!, body, { audience: "client", quoteId: q.id }); return; }
  if (q.channel === "instinct" || !q.contact.email) return; await sendMail({ to: q.contact.email, subject, body: `${body}\n\n${cfg().template.closing ?? ""}`.trim(), kind: "care", ref: q.id, from: q.mailbox ?? mailboxOf("sdr-ae"), gate: { audience: "client", quoteId: q.id } });
}

/** The client wrote: the hourly chase stops until we have sent something new. */
export function touchClient(c: { email?: string; phone?: string }, now = new Date()) {
  const t = loadJson<Record<string, string>>("client-touch", {}); const k = (c.email ?? c.phone ?? "").toLowerCase().replace(/^\+/, ""); if (k) { t[k] = now.toISOString(); saveJson("client-touch", t); }
}
const lastTouch = (q: Quote) => { const t = loadJson<Record<string, string>>("client-touch", {}), k = (q.contact.email ?? q.contact.phone ?? "").toLowerCase().replace(/^\+/, ""); return t[k] ? Date.parse(t[k]) : 0; };
const state = () => loadJson<Record<string, { n: number; at: string }>>("client-chases", {});

/** Every hour (08:00 to 20:00 owner time) a client who has not answered a sent quotation, and whose quotation is still valid, is asked if they want to proceed. */
export async function clientChases(now = new Date()): Promise<string[]> {
  const out: string[] = [], { hm, date } = nowInTz(getSettings().timezone, now); if (hm < "08:00" || hm >= "20:00") return out;
  const every = cfg().clientChaseMinutes * 60_000, s = state();
  for (const q of listQuotes("sent", now)) {
    if (q.confirmed || !q.sent || (q.validUntil && q.validUntil < utcDay(now))) continue;
    const last = Math.max(Date.parse(q.sent.at), lastTouch(q), s[q.id] ? Date.parse(s[q.id].at) : 0); if (now.getTime() - last < every) continue;
    if ((s[q.id]?.n ?? 0) >= 8) continue;
    try { await sendClientNote(q, `Re: your fuel quotation ${q.id}`, `We sent you quotation ${q.id} and have not heard back. Would you like to go ahead? If you need a different quantity, date or price, tell us and we will come back to you.`); s[q.id] = { n: (s[q.id]?.n ?? 0) + 1, at: now.toISOString() }; out.push(q.id); } catch (e) { audit({ type: "client_chase_failed", id: q.id, error: String(e).slice(0, 100) }); }
  }
  if (out.length) { saveJson("client-chases", s); audit({ type: "client_chased", quotes: out }); } return out;
}

/** Everything waiting for the owner, in one message. It also pauses his reminders for an hour. */
export function recapText(now = new Date()): string {
  const lines: string[] = [], pend = listQuotes("pending_owner", now);
  for (const q of pend) lines.push(`Quote ${q.id}: ${q.airport ?? "?"} ${q.litres?.toLocaleString("en-US") ?? "?"} L ${q.contact.company ?? q.contact.email ?? q.contact.phone ?? ""}, ${q.priceUsdPerL !== undefined ? `${q.priceUsdPerL}/L` : "no price yet"}. approve ${q.id} / decline ${q.id}`);
  for (const c of cases(true)) { const rep = c.outreaches.filter((o) => o.reply && !o.approved && !o.rejected); for (const o of rep) lines.push(`Supplier ${o.id}: ${o.name} at ${c.airport}, ${o.reply!.priceUsdPerL ?? "no price"} USD/L. approve ${o.id} / reject ${o.id}`); if (c.extraAskedAt && !c.extraApproved) lines.push(`More outreach for ${c.id} (${c.airport}): approve more ${c.id}`); if (!rep.length && !c.outreaches.length) lines.push(`Sourcing ${c.id} (${c.airport}): searching, nothing for you yet`); }
  for (const p of proposals("pending")) lines.push(`Ceiling ${p.id}: ${p.icao} ${p.usdPerL.toFixed(4)} USD/L (source: ${p.source.slice(0, 60)}). approve ${p.id} / reject ${p.id}`);
  for (const t of listTasks("open").slice(0, 8)) lines.push(`Task ${t.id}: ${t.title.slice(0, 100)}`);
  pauseChases(60, now); return lines.length ? `${lines.length} waiting for you:\n${lines.join("\n")}\n\nReminders are paused for an hour.` : "Nothing is waiting for you. Reminders are paused for an hour.";
}
/** Owner WhatsApp, answered by code: "recap", "pause reminders 3h", "resume reminders". */
export async function lifecycleCommand(from: string, text: string): Promise<string | null> {
  if (!isOwnerNumber(from)) return null; const t = text.trim();
  if (/^recap\b/i.test(t)) return recapText();
  const p = /^(?:pause|stop|silence)\s+(?:the\s+)?(?:reminders?|chases?|chasing)(?:\s+for\s+(\d+)\s*(h|hours?|m|min|minutes?))?\s*$/i.exec(t); if (p) { const n = Number(p[1] ?? 1), min = /^h/i.test(p[2] ?? "h") ? n * 60 : n; return pauseChases(min); }
  if (/^(resume|restart|start)\s+(the\s+)?(reminders?|chases?|chasing)\s*$/i.test(t)) return resumeChases();
  return null;
}
export { chasesPaused };
