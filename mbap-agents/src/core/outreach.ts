import { randomBytes } from "node:crypto";
import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { sendMail } from "./mail.js";
import { replyToMessage } from "./graph.js";
import { mailboxOf } from "./mailboxes.js";
import { getSettings } from "./settings.js";
import { PRICING } from "../knowledge/pricing.js";
import { looksLikePnl } from "./pnlGuard.js";
import { MAX_TOUCHES, FOLLOWUP_GAPS, digits, isOpen, loadProspects, recordTouch } from "./prospectStore.js";
import type { AgentId } from "./types.js";

/**
 * Outbound messages to people outside MBAP. The rules here are enforced in CODE; the model cannot talk its way past them.
 *  - Owner-prompted email (send_email): from the owner's mailbox, owner BCC'd.
 *  - Daily SDR job (queueProspectOutreach): recipients come ONLY from the saved prospect's contacts; email is sent only if the owner turned on
 *    "send automatically", otherwise it waits in Drafts. WhatsApp to prospects is NEVER sent by API: WhatsApp's business policy needs prior opt-in
 *    and approved templates, so it is a draft with a click-to-chat link that the owner sends from their own WhatsApp.
 */
export type DraftKind = "outreach" | "reply" | "followup";
export interface Draft {
  id: string; agent: AgentId; channel: "email" | "whatsapp"; to: string; subject: string; body: string; kind: DraftKind; ref?: string;
  prospectId?: string; anchor?: string; waLink?: string; /** answer an existing Outlook thread from this agent mailbox */ replyTo?: { mailbox: string; messageId: string }; created: string; status: "pending" | "sent" | "rejected"; resolved?: string;
}
interface OutreachState { drafts: Draft[]; sent: { ts: string; agent: AgentId; to: string; kind: string }[]; suppressed: { email: string; ts: string; reason: string }[]; queued: { date: string; first: number; followup: number } }

const st = (): OutreachState => { const s = loadJson<OutreachState>("outreach", { drafts: [], sent: [], suppressed: [], queued: { date: "", first: 0, followup: 0 } }); s.queued ??= { date: "", first: 0, followup: 0 }; return s; };
const save = (s: OutreachState) => saveJson("outreach", s);
const norm = (e: string) => e.trim().toLowerCase();
export const DAILY_COLD_CAP = () => Number(process.env.OUTREACH_DAILY_CAP ?? 30);
const COLD_COOLDOWN_DAYS = 14;

export const ownerName = () => process.env.OWNER_NAME ?? "the MBAP team";
export const ownerMailbox = () => process.env.OWNER_MAILBOX || getSettings().ownerEmail || undefined;

export function isSuppressed(addr: string) { const a = addr.startsWith("wa:") ? addr : norm(addr); return st().suppressed.some((x) => x.email === a); }
export function suppress(addr: string, reason: string) {
  const a = addr.startsWith("wa:") ? addr : norm(addr);
  const s = st(); if (!s.suppressed.some((x) => x.email === a)) s.suppressed.push({ email: a, ts: new Date().toISOString(), reason }); save(s);
  audit({ type: "suppressed", email: a, reason });
}

const FOOTER = () => `\n\n--\nSent on behalf of ${ownerName()}, MBAP. If you would rather not hear from us, reply "unsubscribe" and we will stop.`;
const WA_FOOTER = "\n\nReply STOP and we won't message again.";

/** Internal numbers must never leave the building. */
const LEAK = new RegExp(`${PRICING.buyCost.toFixed(3)}|buy cost|our margin|cost price|partner (fee|rate)|depot (fee|rate)`, "i");
const content = (subject: string, body: string): string | null =>
  LEAK.test(subject + " " + body) ? "message mentions MBAP's internal cost/margin figures, which are never shared externally: rewrite without them"
  : looksLikePnl(subject + "\n" + body) ? "the message contains P&L lines: P&Ls are issued only as Excel files (send_pnl_excel)"
  : subject.length < 3 || body.length < 20 ? "subject or body too short" : body.length > 1500 ? "message too long: keep it short" : null;

export function checkSendable(a: { to: string; subject: string; body: string; kind: DraftKind }, now = new Date()): string | null {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(a.to)) return "invalid recipient address";
  if (isSuppressed(a.to)) return "recipient has unsubscribed: do not contact";
  const c = content(a.subject, a.body); if (c) return c;
  if (a.kind === "outreach") {
    const s = st(), day = now.toISOString().slice(0, 10);
    if (s.sent.filter((x) => x.kind === "outreach" && x.ts.startsWith(day)).length >= DAILY_COLD_CAP()) return `daily cold-outreach cap (${DAILY_COLD_CAP()}) reached; continue tomorrow`;
    const recent = s.sent.find((x) => x.to === norm(a.to) && x.kind === "outreach" && now.getTime() - Date.parse(x.ts) < COLD_COOLDOWN_DAYS * 864e5);
    if (recent) return `already contacted on ${recent.ts.slice(0, 10)}; wait ${COLD_COOLDOWN_DAYS} days between cold emails`;
  }
  return null;
}

async function deliverEmail(d: { agent: AgentId; to: string; subject: string; body: string; kind: DraftKind; ref?: string; replyTo?: Draft["replyTo"] }) {
  const body = d.kind === "reply" ? d.body : d.body + FOOTER();
  const owner = ownerMailbox(), own = mailboxOf(d.agent); // each agent writes from its own mailbox when it has one
  if ((d as Draft).replyTo) { const r = (d as Draft).replyTo!; await replyToMessage(r.mailbox, r.messageId, body); const s = st(); s.sent.push({ ts: new Date().toISOString(), agent: d.agent, to: norm(d.to), kind: "reply" }); save(s); return `reply-${Date.now().toString(36)}`; }
  const id = await sendMail({ to: d.to, subject: d.subject, body, kind: d.kind === "reply" ? "onbehalf" : "outreach", ref: d.ref ?? d.agent, from: own ?? owner, bcc: owner ? [owner] : undefined });
  const s = st(); s.sent.push({ ts: new Date().toISOString(), agent: d.agent, to: norm(d.to), kind: d.kind }); save(s);
  return id;
}

/** Owner-prompted email. mode "send": deliver now. mode "ask": park as a draft for approval. */
export async function submitEmail(a: { agent: AgentId; to: string; subject: string; body: string; kind: "outreach" | "reply"; ref?: string }) {
  const problem = checkSendable(a);
  if (problem) return `REFUSED: ${problem}.`;
  if (getSettings().agents[a.agent].emailMode === "ask") {
    const s = st(); const d: Draft = { id: "DR-" + randomBytes(3).toString("hex"), channel: "email", ...a, created: new Date().toISOString(), status: "pending" };
    s.drafts.push(d); save(s); audit({ type: "draft_queued", id: d.id, agent: a.agent, to: a.to });
    return `Draft ${d.id} saved for the owner's approval in the control panel (this agent is set to "draft, I approve"). It has NOT been sent.`;
  }
  const mail = await deliverEmail(a);
  if (a.ref?.startsWith("PR-") && a.kind === "outreach") recordTouch(a.ref, { date: new Date().toISOString(), channel: "email", kind: "first", subject: a.subject });
  return `Sent to ${a.to} from the owner's mailbox (${mail}).`;
}

/** Owner-prompted reply inside an existing Outlook thread (reply to the sender only). Follows the agent's send/draft setting. */
export async function submitReply(a: { agent: AgentId; mailbox: string; messageId: string; to: string; subject: string; body: string }) {
  const problem = checkSendable({ to: a.to, subject: a.subject, body: a.body, kind: "reply" });
  if (problem) return `REFUSED: ${problem}.`;
  if (getSettings().agents[a.agent].emailMode === "ask") {
    const s = st(); const d: Draft = { id: "DR-" + randomBytes(3).toString("hex"), agent: a.agent, channel: "email", to: a.to, subject: a.subject, body: a.body, kind: "reply", replyTo: { mailbox: a.mailbox, messageId: a.messageId }, created: new Date().toISOString(), status: "pending" };
    s.drafts.push(d); save(s); audit({ type: "draft_queued", id: d.id, agent: a.agent, to: a.to, reply: true });
    return `Draft ${d.id} saved for the owner's approval in the control panel (this agent is set to "draft, I approve"). It has NOT been sent.`;
  }
  await deliverEmail({ ...a, kind: "reply", replyTo: { mailbox: a.mailbox, messageId: a.messageId } });
  return `Reply sent to ${a.to} from ${a.mailbox}.`;
}

// ---- Daily SDR job: queue (or send) first touches and follow-ups for saved prospects
export interface QueueArgs { prospectId: string; channel: "email" | "whatsapp"; contact: string; subject?: string; body: string; kind: "first" | "followup"; anchorId?: string }
export async function queueProspectOutreach(a: QueueArgs, now = new Date()): Promise<string> {
  const cfg = getSettings().sdr;
  const p = loadProspects().find((x) => x.id === a.prospectId);
  if (!p) return "REFUSED: unknown prospect.";
  if (!isOpen(p)) return `REFUSED: prospect is ${p.status}; do not contact.`;
  const person = p.contacts.find((c) => (a.channel === "email" ? c.email?.toLowerCase() === a.contact.trim().toLowerCase() : c.phone && digits(c.phone) === digits(a.contact)));
  if (!person) return "REFUSED: that contact is not saved on this prospect. Contacts must come from FullEnrich or an official source and be saved with save_prospect first.";
  const addr = a.channel === "email" ? person.email! : person.phone!;
  if (isSuppressed(a.channel === "email" ? addr : "wa:" + digits(addr))) return "REFUSED: this contact unsubscribed.";
  const last = p.touches.at(-1);
  if (a.kind === "first" && p.touches.length) return "REFUSED: already contacted: use kind followup when due.";
  if (a.kind === "followup") {
    if (!last || p.touches.length >= MAX_TOUCHES) return `REFUSED: no follow-up allowed (max ${MAX_TOUCHES} touches).`;
    const gap = FOLLOWUP_GAPS[p.touches.length - 1], days = Math.floor((now.getTime() - Date.parse(last.date)) / 864e5);
    if (days < gap) return `REFUSED: follow-up not due until ${gap} days after the last touch (${days} so far).`;
  }
  const subject = a.channel === "email" ? (a.subject ?? "") : "WhatsApp";
  const bad = content(subject, a.body); if (bad) return `REFUSED: ${bad}.`;
  if (a.channel === "email" && (!a.subject || a.subject.length < 3)) return "REFUSED: email needs a subject.";
  const s = st(), day = now.toISOString().slice(0, 10);
  if (s.queued.date !== day) s.queued = { date: day, first: 0, followup: 0 };
  const cap = a.kind === "first" ? cfg.newPerDay : cfg.followupsPerDay;
  if (s.queued[a.kind] >= cap) return `REFUSED: today's ${a.kind === "first" ? "new outreach" : "follow-up"} cap (${cap}) is reached. Stop.`;
  if (s.drafts.some((d) => d.status === "pending" && d.prospectId === p.id)) return "REFUSED: a draft for this prospect is already waiting for approval.";
  const anchor = a.anchorId;
  const kind: DraftKind = a.kind === "first" ? "outreach" : "followup";

  if (a.channel === "email" && cfg.autoSend) {
    const problem = checkSendable({ to: addr, subject, body: a.body, kind: a.kind === "first" ? "outreach" : "reply" }, now);
    if (problem) return `REFUSED: ${problem}.`;
    await deliverEmail({ agent: "sdr-ae", to: addr, subject, body: a.body, kind, ref: p.id });
    recordTouch(p.id, { date: now.toISOString(), channel: "email", kind: a.kind, subject, anchor });
    const s2 = st(); s2.queued = s.queued; s2.queued[a.kind]++; save(s2);
    return `Sent ${a.kind} email to ${person.name} at ${p.company}.`;
  }
  const d: Draft = {
    id: "DR-" + randomBytes(3).toString("hex"), agent: "sdr-ae", channel: a.channel, to: addr, subject, body: a.channel === "whatsapp" ? a.body + WA_FOOTER : a.body, kind, ref: p.id,
    prospectId: p.id, anchor, created: now.toISOString(), status: "pending",
    waLink: a.channel === "whatsapp" ? `https://wa.me/${digits(addr)}?text=${encodeURIComponent(a.body + WA_FOOTER)}` : undefined,
  };
  s.drafts.push(d); s.queued[a.kind]++; save(s);
  audit({ type: "draft_queued", id: d.id, agent: "sdr-ae", to: addr, channel: a.channel, prospect: p.id });
  return `Draft ${d.id} queued for ${person.name} at ${p.company} (${a.channel}); the owner approves it in the panel.`;
}

export const listDrafts = () => { const s = st(); return { pending: s.drafts.filter((d) => d.status === "pending"), recentSent: s.sent.slice(-30).reverse(), suppressed: s.suppressed.length }; };

export async function resolveDraft(id: string, approve: boolean) {
  const s = st(); const d = s.drafts.find((x) => x.id === id && x.status === "pending");
  if (!d) throw new Error("draft not found or already handled");
  const finish = (status: "sent" | "rejected") => { const s2 = st(); const d2 = s2.drafts.find((x) => x.id === id)!; d2.status = status; d2.resolved = new Date().toISOString(); save(s2); return status; };
  if (!approve) return finish("rejected");
  const pid = d.prospectId ?? (d.ref?.startsWith("PR-") ? d.ref : undefined);
  const touch = (channel: "email" | "whatsapp") => pid && recordTouch(pid, { date: new Date().toISOString(), channel, kind: d.kind === "followup" ? "followup" : "first", subject: d.channel === "email" ? d.subject : undefined, anchor: d.anchor });
  if (d.channel === "whatsapp") { touch("whatsapp"); return finish("sent"); } // the owner sent it by hand from their own WhatsApp via the link
  const problem = checkSendable(d); if (problem) throw new Error(problem);
  await deliverEmail(d); touch("email");
  return finish("sent");
}
