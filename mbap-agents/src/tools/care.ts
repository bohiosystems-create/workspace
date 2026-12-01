import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { ctx } from "../core/context.js";
import { audit } from "../core/audit.js";
import { customers } from "../data/store.js";
import { THEMES, getMemory, insights, lastContact, setThread, updateMemory, allMemory } from "../core/memory.js";
import { getSettings } from "../core/settings.js";
import { sendMail } from "../core/mail.js";
import { mailboxOf } from "../core/mailboxes.js";
import { isSuppressed } from "../core/outreach.js";
import { sendWhatsAppTemplate } from "../core/whatsapp.js";

const days = (iso?: string, now = new Date()) => (iso ? Math.floor((now.getTime() - Date.parse(iso)) / 864e5) : Infinity);
/** A customer talking to us may only ever touch THEIR OWN record. Enforced here, not in the prompt. */
function scope(requested?: string): { customer?: string; error?: string } {
  const c = ctx(); if (!c) return { error: "no run context" };
  if (c.session.actor.kind === "external") return c.session.actor.contactId ? { customer: c.session.actor.contactId } : { error: "unknown customer: cannot store or read memory" };
  return requested ? { customer: requested } : { error: "customer is required" };
}
const staffOnly = () => { const k = ctx()?.session.actor.kind; return k === "internal" || k === "system"; };

export const recordFeedback = betaZodTool({
  name: "record_feedback",
  description: "Save your ANALYSIS of what the customer just told you into long-term memory. Call it after every substantive feedback message. Be faithful: summary in your own words, a short verbatim quote, themes from the fixed list, concrete issues, and a followUp only if a human must act.",
  inputSchema: z.object({
    customer: z.string().optional().describe("Customer name (ignored when the customer is the one talking: it is taken from the conversation)"),
    channel: z.enum(["email", "whatsapp", "chat", "call"]), rating: z.number().min(0).max(10).optional().describe("0-10 likelihood to recommend, only if they gave one"),
    sentiment: z.enum(["positive", "neutral", "negative", "mixed"]), themes: z.array(z.enum(THEMES)).min(1),
    summary: z.string().max(600), quote: z.string().max(300).optional(), issues: z.array(z.string()).default([]), followUp: z.string().max(300).optional(),
  }),
  run: async (i) => {
    const s = scope(i.customer); if (s.error) return `REFUSED: ${s.error}`;
    if (!customers.has(s.customer!)) return "REFUSED: unknown customer";
    const f = { id: "FB-" + randomBytes(3).toString("hex"), date: new Date().toISOString(), channel: i.channel, rating: i.rating, sentiment: i.sentiment, themes: i.themes, summary: i.summary, quote: i.quote, issues: i.issues, followUp: i.followUp };
    updateMemory(s.customer!, (m) => { m.feedback.push(f); });
    audit({ type: "feedback_recorded", customer: s.customer, id: f.id, sentiment: f.sentiment });
    return `Saved ${f.id}.${i.followUp || i.sentiment === "negative" ? " Now call escalate_to_human so a person follows up." : ""}`;
  },
});

export const getCustomerMemory = betaZodTool({
  name: "get_customer_memory",
  description: "Read what MBAP remembers about a customer: your maintained profile, preferences and past feedback. Read it before engaging so you never ask what you already know.",
  inputSchema: z.object({ customer: z.string().optional() }),
  run: async ({ customer }) => { const s = scope(customer); if (s.error) return `REFUSED: ${s.error}`; const m = getMemory(s.customer!); return JSON.stringify({ ...m, feedback: m.feedback.slice(-10) }); },
});

export const updateCustomerProfile = betaZodTool({
  name: "update_customer_profile",
  description: "Rewrite the short profile of a customer (what they fly/ship, what they value, pain points, tone they like, best channel/time) and their preferences. Merge new learning into the existing profile; keep it under 120 words; facts only.",
  inputSchema: z.object({ customer: z.string().optional(), profile: z.string().max(900), preferences: z.array(z.string()).max(12) }),
  run: async (i) => { const s = scope(i.customer); if (s.error) return `REFUSED: ${s.error}`; if (!customers.has(s.customer!)) return "REFUSED: unknown customer"; updateMemory(s.customer!, (m) => { m.profile = i.profile; m.preferences = i.preferences; }); return "Profile updated."; },
});

export const markOptedOut = betaZodTool({
  name: "mark_opted_out",
  description: "The customer asked us to stop feedback requests / surveys. Stops all future outreach to them.",
  inputSchema: z.object({ customer: z.string().optional() }),
  run: async ({ customer }) => { const s = scope(customer); if (s.error) return `REFUSED: ${s.error}`; updateMemory(s.customer!, (m) => { m.optedOut = true; }); return "Recorded. No further feedback requests will be sent."; },
});

export const feedbackInsights = betaZodTool({
  name: "feedback_insights",
  description: "Aggregate analysis across all customers over the last N days vs the N days before: rating, sentiment mix, top themes, recent negatives and open follow-ups. Staff only.",
  inputSchema: z.object({ days: z.number().int().min(7).max(365).default(30) }),
  run: async ({ days }) => (staffOnly() ? JSON.stringify(insights(days)) : "REFUSED: not available to customers."),
});

export const customersDue = betaZodTool({
  name: "customers_due_for_checkin",
  description: "Customers who have not been asked for feedback within the cadence, have a contact on file and have not opted out. Staff only.",
  inputSchema: z.object({}),
  run: async () => {
    if (!staffOnly()) return "REFUSED: not available to customers.";
    const cfg = getSettings().care;
    return JSON.stringify([...customers.values()].filter((c) => { const m = getMemory(c.name); return !m.optedOut && days(lastContact(c.name)) >= cfg.cadenceDays; })
      .map((c) => ({ customer: c.name, contactName: c.contactName, whatsapp: !!c.whatsapp, email: !!c.email, language: c.language ?? "en", daysSinceLastContact: Number.isFinite(days(lastContact(c.name))) ? days(lastContact(c.name)) : null })));
  },
});

export async function sendFeedbackRequest(i: { customer: string; channel: "whatsapp" | "email"; emailSubject?: string; emailBody?: string }, now = new Date()) {
  const k = ctx()?.session.actor.kind; if (k !== "internal" && k !== "system") return "REFUSED: only MBAP staff or the scheduled outreach job can start feedback requests.";
  const c = customers.get(i.customer); if (!c) return "REFUSED: unknown customer.";
  const cfg = getSettings().care, m = getMemory(c.name);
  if (m.optedOut) return "REFUSED: customer opted out of feedback requests.";
  if (days(m.lastAsked, now) < 14) return `REFUSED: asked on ${m.lastAsked?.slice(0, 10)}; wait at least 14 days.`;
  const today = now.toISOString().slice(0, 10);
  if (allMemory().filter((x) => x.lastAsked?.startsWith(today)).length >= cfg.dailyCap) return `REFUSED: daily cap of ${cfg.dailyCap} feedback requests reached.`;
  if (i.channel === "whatsapp") {
    if (!c.whatsapp) return "REFUSED: no WhatsApp number on file for this customer.";
    await sendWhatsAppTemplate(c.whatsapp, [c.contactName ?? c.name]);
    setThread("whatsapp", c.whatsapp, c.name);
  } else {
    const to = c.email; if (!to) return "REFUSED: no contact email on file.";
    if (isSuppressed(to)) return "REFUSED: that address unsubscribed.";
    if (!i.emailSubject || !i.emailBody || i.emailBody.length < 40) return "REFUSED: provide emailSubject and a meaningful emailBody.";
    await sendMail({ to, subject: i.emailSubject, body: `${i.emailBody}\n\n--\nMBAP Customer Care. Just reply to this email. If you would rather not receive feedback requests, reply "unsubscribe".`, kind: "care", ref: c.name, from: mailboxOf("customer-care") });
    setThread("email", to, c.name);
  }
  updateMemory(c.name, (x) => { x.lastAsked = now.toISOString(); x.lastChannel = i.channel; });
  return `Feedback request sent to ${c.name} via ${i.channel}.`;
}

export const sendFeedbackRequestTool = betaZodTool({
  name: "send_feedback_request",
  description: "Send a feedback request to a customer's contact on file. WhatsApp uses MBAP's pre-approved template (you write nothing); email uses your short, warm, personal message that asks for a 0-10 rating and one open comment. Limits (14-day gap, daily cap, opt-outs) are enforced for you.",
  inputSchema: z.object({ customer: z.string(), channel: z.enum(["whatsapp", "email"]), emailSubject: z.string().optional(), emailBody: z.string().optional() }),
  run: async (i) => sendFeedbackRequest(i),
});
