import { audit } from "./audit.js";
import { prelaunch, testModeAddress } from "./prelaunch.js";
import { getSettings } from "./settings.js";
import { pollTargets } from "./mailboxes.js";
import { isTestQuote, supplierMailBlocked } from "./supplierGuard.js";
import { loadJson } from "./persist.js";

/**
 * THE outgoing gate. Every email, WhatsApp message and SMS the system sends passes through checkGate (sendMail, replyToMessage via
 * gatedReply, sendWhatsAppText / Document / Template and sendSms call it themselves and take a required `gate` argument), so a new
 * feature cannot send anything without saying who it is for. One place decides:
 *   - before launch (PRELAUNCH=1): nothing to a client except the fixed thank-you note or a TEST quote; nothing to a supplier or
 *     airport party about a quote (sourcing enquiries are only recorded); a TEST quote never reaches a real supplier
 *   - a channel that is not connected is refused (not written to a file and reported as sent) once real email is connected
 *   - the owner desk's replies stop when the owner desk is switched off in Settings
 *   - "owner" mail must really go to the owner, his own staff or our own mailboxes: anything else is treated as client mail
 */
export type Audience = "owner" | "client" | "supplier";
export interface Gate {
  audience: Audience;
  /** the client quote this concerns (decides TEST / prelaunch for clients, suppliers and airport parties) */
  quoteId?: string;
  /** a reply written by the owner desk (stops when the owner desk is switched off) */
  ownerDesk?: boolean;
  /** the fixed "we start in January 2027" note: the only thing a client may get before launch */
  prelaunchThanks?: boolean;
  /** the "received" note on the owner's own TEST request: before launch it may go only to an address in PRELAUNCH_TESTERS */
  testRequest?: boolean;
}
export type Channel = "email" | "whatsapp" | "sms";
export class GateBlocked extends Error { constructor(public why: string) { super(`HELD: ${why}`); this.name = "GateBlocked"; } }

const list = (v?: string) => (v ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
const digits = (n: string) => n.replace(/\D/g, "");
/** Addresses and numbers that are us: the owner, his aliases, report recipients, our own mailboxes, the Instinct mailbox. */
export function isInternal(to: string, ch: Channel): boolean {
  const t = to.trim().toLowerCase();
  if (ch === "email") return new Set([...list(process.env.OWNER_MAILBOX), ...list(getSettings().ownerEmail), ...list(process.env.REPORT_TO), ...list(process.env.OWNER_ALIASES),
    ...pollTargets(), ...list(process.env.MAIL_SENDER), ...list(process.env.QUOTE_MAILBOX), ...list(process.env.INSTINCT_MAILBOX)]).has(t);
  const d = digits(t); return !!d && [...list(process.env.OWNER_WHATSAPP), ...list(process.env.OWNER_PHONE)].map(digits).includes(d);
}
const mailLive = () => !!(process.env.MS_TENANT_ID && process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET && process.env.MAIL_SENDER) && process.env.MAIL_DRY_RUN !== "1";
const waLive = () => !!(process.env.WHATSAPP_TOKEN && (process.env.WHATSAPP_PHONE_ID || process.env.WHATSAPP_LINES)) && process.env.MAIL_DRY_RUN !== "1";
const smsLive = () => !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_NUMBER) && process.env.MAIL_DRY_RUN !== "1";
/** A channel is usable when it is connected, or when the whole system runs without real email (development and tests: everything goes to files). */
export const channelReady = (ch: Channel) => ch === "email" || !mailLive() || (ch === "whatsapp" ? waLive() : smsLive());
const quoteOf = (id?: string) => (id ? loadJson<{ quotes: { id: string; contact?: { company?: string }; requestText?: string }[] }>("quotes", { quotes: [] }).quotes.find((q) => q.id === id) : undefined);

/** Why this message must not go out, or null when it may. */
export function gateProblem(g: Gate, to: string, ch: Channel): string | null {
  if (!channelReady(ch)) return `${ch === "whatsapp" ? "WhatsApp" : "SMS"} is not connected`;
  const audience: Audience = g.audience === "owner" && !isInternal(to, ch) ? "client" : g.audience; // "owner" mail to an outside address is client mail
  if (prelaunch()) { // TEST MODE: nothing to anyone but us and the owner's own test addresses, whatever the message is
    if (!isInternal(to, ch) && !(ch === "email" && testModeAddress(to))) return "test mode: only the owner's own addresses get anything";
    return audience === "owner" && g.ownerDesk && !getSettings().agents["owner-desk"]?.enabled ? "the owner desk is switched off" : null; }
  if (audience === "owner") return g.ownerDesk && !getSettings().agents["owner-desk"]?.enabled ? "the owner desk is switched off" : null;
  if (audience === "supplier") return supplierMailBlocked(g.quoteId, to) ? `${isTestQuote(quoteOf(g.quoteId)) ? "TEST quote" : "before launch"}: nothing goes to suppliers or airport parties about this quote` : null;
  return null;
}
/** Called by every sender. Throws GateBlocked (and records it) when the message must not go out. */
export function checkGate(g: Gate | undefined, to: string, ch: Channel, what: string): void {
  const why = g ? gateProblem(g, to, ch) : "no audience given";
  if (!why) return;
  audit({ type: "outgoing_held", channel: ch, audience: g?.audience, quote: g?.quoteId, to: to.slice(0, 80), what: what.slice(0, 80), why });
  throw new GateBlocked(why);
}
export const isHeld = (e: unknown) => e instanceof GateBlocked;
