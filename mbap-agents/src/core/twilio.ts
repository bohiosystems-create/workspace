import { createHmac, timingSafeEqual } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { audit } from "./audit.js";
import { DATA_DIR } from "./persist.js";
import { recordUsage, withCostRef } from "./usage.js";
import { scrubOutbound } from "./supplierSecrecy.js";
import { checkGate, type Gate } from "./outgate.js";
import { takeDaily } from "./dailyCaps.js";

/**
 * Twilio: SMS in and out, and one information-only phone call to the owner. Env: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_NUMBER (the number clients text and we call from).
 * Not configured => everything goes to data-out/twilio-outbox.jsonl instead. Inbound webhooks are accepted only with a valid X-Twilio-Signature.
 */
export const twilioConfigured = () => !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_NUMBER) && process.env.MAIL_DRY_RUN !== "1";
export const ownerPhone = () => (process.env.OWNER_PHONE ?? "").trim(); // set on the server only: no personal number lives in the code
const plus = (n: string) => (n.trim().startsWith("+") ? n.trim() : "+" + n.replace(/\D/g, ""));
async function post(kind: "sms" | "call", form: Record<string, string>): Promise<string> {
  const id = `TW-${Date.now().toString(36)}`; recordUsage({ type: kind === "sms" ? "sms" : "voice_call", qty: 1 } as any);
  if (!twilioConfigured()) { mkdirSync(DATA_DIR(), { recursive: true }); appendFileSync(`${DATA_DIR()}/twilio-outbox.jsonl`, JSON.stringify({ id, ts: new Date().toISOString(), kind, ...form }) + "\n"); audit({ type: "twilio_sent", via: "outbox-stub", id, kind, to: form.To }); return id; }
  const sid = process.env.TWILIO_ACCOUNT_SID!, res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/${kind === "sms" ? "Messages" : "Calls"}.json`, { method: "POST", headers: { authorization: "Basic " + Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64"), "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ From: process.env.TWILIO_NUMBER!, ...form }) });
  if (!res.ok) throw new Error(`Twilio ${kind} failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  audit({ type: "twilio_sent", via: "twilio", id, kind, to: form.To }); return id;
}
export const sendSms = async (to: string, body: string, gate: Gate): Promise<string> => { checkGate(gate, to, "sms", "text"); if (gate.audience === "client" && !takeDaily("client_sms", new Date(), to)) return "REFUSED: the daily limit of SMS to clients is reached"; return withCostRef(gate.quoteId, () => post("sms", { To: plus(to), Body: scrubOutbound(body, to, "SMS").slice(0, 1500) })); };
const esc = (t: string) => t.replace(/[<>&"']/g, " ");
/** An information-only call: it says the message twice and ends. Nothing can be approved by phone. */
export const callOwner = (say: string) => !ownerPhone() ? Promise.reject(new Error("OWNER_PHONE is not set")) : post("call", { To: plus(ownerPhone()), Twiml: `<Response><Say voice="alice">${esc(say)}</Say><Pause length="1"/><Say voice="alice">${esc(say)}</Say></Response>` });

/** Twilio signs the full URL plus the POST parameters, sorted by name: base64(HMAC-SHA1(token, url + name1 + value1 + ...)). */
export function verifyTwilio(url: string, params: Record<string, string>, header: string | undefined, token = process.env.TWILIO_AUTH_TOKEN): boolean {
  if (!token || !header) return false; const data = url + Object.keys(params).sort().map((k) => k + params[k]).join(""), want = Buffer.from(createHmac("sha1", token).update(data).digest("base64")), got = Buffer.from(header);
  return want.length === got.length && timingSafeEqual(want, got);
}
export interface InboundSms { from: string; id: string; text: string }
export function parseTwilio(params: Record<string, string>): InboundSms | null { const from = (params.From ?? "").replace(/^whatsapp:/, ""); return params.MessageSid && from && params.Body ? { from, id: params.MessageSid, text: params.Body } : null; }
