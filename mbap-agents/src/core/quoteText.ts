import { withCostRef, contactRef } from "./usage.js";
import { runAgent } from "./agent.js";
import { audit } from "./audit.js";
import { buildAck } from "./ackModel.js";
import { touchClient } from "./lifecycle.js";
import { takeDaily } from "./dailyCaps.js";
import { sendSms } from "./twilio.js";
import { sendWhatsAppText, waConfigured } from "./whatsapp.js";
import { suppress, isSuppressed } from "./outreach.js";
import { cfg, markProcessed, mayWrite, unwrite, openQuotesFor, recordPromise } from "./quoting.js";
import { QUOTE_INTENT } from "./quoteJobs.js";
import { quoteFromWords, replyTarget, askWhichRequest, handleClientReply, respondToClient } from "./directIntake.js";
import * as Q from "./quoting.js";
import * as L from "./logistics.js";

/** A quotation request by SMS (Twilio) or WhatsApp: the same pipeline as email, and every reply goes back on the channel it came in on. */
export const isQuoteText = (text: string) => QUOTE_INTENT.test(text);
const OPT_OUT = /^\s*(stop|unsubscribe|cancel|opt[\s-]?out|remove me)\b/i;
export async function handleQuoteText(m: { channel: "sms" | "whatsapp"; from: string; id: string; text: string; echo?: string }, run: typeof runAgent = runAgent, now = new Date()): Promise<"handled" | "skipped"> {
  return withCostRef(contactRef({ phone: m.from }), () => handleQuoteTextInner(m, run, now));
}
async function handleQuoteTextInner(m: { channel: "sms" | "whatsapp"; from: string; id: string; text: string; echo?: string }, run: typeof runAgent, now: Date): Promise<"handled" | "skipped"> {
  touchClient({ phone: m.from }, now); const num = m.from.replace(/\D/g, ""), key = (m.channel === "sms" ? "sms:" : "wa:") + num;
  if (!cfg().enabled || markProcessed(`q:${m.channel}:${m.id}`)) return "skipped";
  if (OPT_OUT.test(m.text)) { suppress(key, `stop by ${m.channel}`); return "handled"; } if (isSuppressed(key)) return "skipped";
  if (!takeDaily("ai_request", now, key)) return "skipped"; // a flood: not read by AI today (the owner was told)
  { const w = { phone: num }, open = openQuotesFor(w), job = L.listJobs().find((j) => j.status === "awaiting_details" && j.contact.phone?.replace(/\D/g, "") === num);
    const t = await replyTarget("", m.text, w); void open; void job; // a reference, the only live request, or the AI's reading of which one it is
    if (t.ask) { await askWhichRequest(t.ask, m.text, w, { channel: m.channel }); return "handled"; }
    const q = t.q;
    if (q) { try { audit({ type: "intake_reply", quote: q.id, channel: m.channel, result: await handleClientReply(q, m.text, w, { channel: m.channel }, now) }); } catch (e) { audit({ type: "intake_reply_failed", quote: q.id, error: String(e).slice(0, 160) }); } return "handled"; } } // a reply about a quote or job: no "received" note, no new quote
  recordPromise(key, new Date(now.getTime() + cfg().slaMinutes * 60_000), m.text, now);
  const say = async (t: string) => { if (m.channel === "sms") await sendSms(m.from, t, { audience: "client" }); else await sendWhatsAppText(m.from, t, { audience: "client" }); };
  let q: Q.Quote | undefined; try { q = await quoteFromWords(m.text, { phone: num }, { channel: m.channel }, now); } catch (e) { audit({ type: "intake_failed", channel: m.channel, error: String(e).slice(0, 160) }); } // drafted here: no Instinct hop
  if (q) { if (cfg().ackInstantly || q.status === "needs_info") await respondToClient(q, m.echo ?? m.text, "request", now); else await Q.notifyAfter(q, now); return "handled"; } // one message: the acknowledgement and any question together
  if (cfg().ackInstantly && mayWrite(key, now)) { try { await withCostRef(contactRef({ phone: num }), async () => say(await buildAck(m.echo ?? m.text, run, "short"))); } catch (e) { unwrite(key, now); audit({ type: "quote_ack_failed", channel: m.channel, error: String(e).slice(0, 120) }); } }
  return "handled";
}
