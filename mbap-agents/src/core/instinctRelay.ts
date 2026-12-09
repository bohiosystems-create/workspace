import { timingSafeEqual } from "node:crypto";
import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { sendMail } from "./mail.js";
import { scrubOutbound } from "./supplierSecrecy.js";

/**
 * Instinct as the sales agent. When a quote's channel is "instinct", MBAP does not write to the client itself: whatever the client should receive
 * (the approved quotation, requests for missing details, logistics updates) is queued here and read by Instinct through GET /api/v1/messages,
 * and, as a backup, emailed to INSTINCT_MAILBOX. Prices, approvals and releases stay with MBAP's code and with the owner.
 */
export interface RelayMsg { id: string; ts: string; kind: "quote" | "info" | "update"; quoteId?: string; jobId?: string; to: { name?: string; company?: string; email?: string; phone?: string }; subject: string; body: string; sent?: { at: string; mailId: string } }
/** What a client sent us that Instinct (the sales agent) must read and answer: a request, a reply, a question. */
export interface InboundMsg { id: string; ts: string; channel: "email" | "whatsapp" | "sms" | "web" | "phone"; from: string; subject?: string; text: string; openQuotes: string[] }
interface Store { seq: number; messages: RelayMsg[]; refs: Record<string, string>; inbound?: InboundMsg[]; iseq?: number }
const st = (): Store => loadJson<Store>("instinct", { seq: 0, messages: [], refs: {} });
const save = (s: Store) => { s.messages = s.messages.slice(-500); const k = Object.keys(s.refs); if (k.length > 800) for (const x of k.slice(0, k.length - 800)) delete s.refs[x]; saveJson("instinct", s); };

/** The key must be at least 24 characters: a short key never switches the API on. */
export const apiKey = () => (process.env.INSTINCT_API_KEY ?? "").trim();
export const apiEnabled = () => apiKey().length >= 24;
export function authOk(header: string | undefined): boolean {
  if (!apiEnabled()) return false; const m = /^Bearer\s+(.+)$/i.exec(header ?? ""); if (!m) return false;
  const a = Buffer.from(m[1].trim()), b = Buffer.from(apiKey()); return a.length === b.length && timingSafeEqual(a, b);
}
export async function relayToClient(m0: Omit<RelayMsg, "id" | "ts">, now = new Date()): Promise<string> { await queueRelay(m0, now); return "instinct"; }
/** Queues the message for the client and returns its id (M-00001). */
export async function queueRelay(m0: Omit<RelayMsg, "id" | "ts">, now = new Date()): Promise<string> {
  const who = m0.to.email ?? m0.to.phone ?? "client", m = { ...m0, subject: scrubOutbound(m0.subject, who, "Instinct", true), body: scrubOutbound(m0.body, who, "Instinct") }; // never a supplier's name or details
  const s = st(), msg: RelayMsg = { id: `M-${String(++s.seq).padStart(5, "0")}`, ts: now.toISOString(), ...m }; s.messages.push(msg); save(s); audit({ type: "instinct_message_queued", id: msg.id, kind: m.kind, quote: m.quoteId, job: m.jobId });
  const mb = process.env.INSTINCT_MAILBOX?.trim(); // backup: the same message by email, labelled with who it is for
  if (mb) { try { await sendMail({ to: mb, subject: `[for ${m.to.email ?? m.to.phone ?? "client"}] ${m.subject}`, body: m.body, kind: "care", ref: m.quoteId ?? m.jobId ?? msg.id, gate: { audience: "owner" } }); } catch (e) { audit({ type: "instinct_backup_mail_failed", id: msg.id, error: String(e).slice(0, 100) }); } }
  return msg.id;
}
/**
 * Text that only our own internal messages carry (the owner's "quote waiting" summary: margin, floor, cost, approval codes).
 * If it ever arrives as a client message (a forward, a reply that quotes our alert, our own mail read back), it must not reach Instinct.
 */
const INTERNAL = /\bMargin USD\s*-?\d|;\s*floor\s+\d+\.\d{3}|\bfloor\s+\d+\.\d{3}\)|To approve by email, reply to this message|\bQuote waiting:\s*Q-\d{4}|\bcostUsdPerL\b|\bbuyCost\b/i;
export const looksInternal = (t: string) => INTERNAL.test(t);
export const WITHHELD = "[withheld by m.b.a.p.: this message contained internal pricing text and was not passed on. The owner has been told.]";
export function queueInbound(m: Omit<InboundMsg, "id" | "ts">, now = new Date()): InboundMsg {
  const internal = looksInternal(`${m.subject ?? ""}\n${m.text}`);
  if (internal) { audit({ type: "inbound_internal_withheld", channel: m.channel, from: m.from.slice(0, 80) }); const to = (process.env.OWNER_MAILBOX || process.env.REPORT_TO || "").split(",")[0].trim(); if (to) void sendMail({ to, subject: "Withheld: internal text arrived as a client message", body: `A ${m.channel} message from ${m.from} contained text from our internal alerts (margin, floor or an approval code). It was NOT passed to Instinct. Check who sent it and why.`, kind: "report", ref: "withheld", gate: { audience: "owner" } }).catch(() => undefined); }
  const s = st(), msg: InboundMsg = { id: `I-${String((s.iseq = (s.iseq ?? 0) + 1)).padStart(5, "0")}`, ts: now.toISOString(), ...m, subject: internal ? undefined : m.subject, text: internal ? WITHHELD : m.text.slice(0, 4000) };
  s.inbound = [...(s.inbound ?? []), msg].slice(-500); saveJson("instinct", s); audit({ type: "instinct_inbound_queued", id: msg.id, channel: m.channel }); return msg;
}
export const inboundSince = (since?: string, limit = 200) => (st().inbound ?? []).filter((m) => !since || m.ts > since).slice(0, limit);
export const messagesSince = (since?: string, limit = 200) => st().messages.filter((m) => !since || m.ts > since).slice(0, limit);
export const inboundById = (id: string) => (st().inbound ?? []).find((m) => m.id === id);
export const refFor = (ref: string) => st().refs[ref];
export function setRef(ref: string, quoteId: string) { const s = st(); s.refs[ref] = quoteId; save(s); }
export const relayMsg = (id: string) => st().messages.find((m) => m.id === id);
export function markRelaySent(id: string, mailId: string, now = new Date()) { const s = st(), m = s.messages.find((x) => x.id === id); if (!m) return; m.sent = { at: now.toISOString(), mailId }; save(s); }
