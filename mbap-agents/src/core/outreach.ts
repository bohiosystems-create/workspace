import { randomBytes } from "node:crypto";
import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { sendMail } from "./mail.js";
import { getSettings } from "./settings.js";
import { PRICING } from "../knowledge/pricing.js";
import type { AgentId } from "./types.js";

/** Email sent on the owner's behalf. The rules here are enforced in CODE; the model cannot talk its way past them. */
export interface Draft { id: string; agent: AgentId; to: string; subject: string; body: string; kind: "outreach" | "reply"; ref?: string; created: string; status: "pending" | "sent" | "rejected"; resolved?: string }
interface OutreachState { drafts: Draft[]; sent: { ts: string; agent: AgentId; to: string; kind: string }[]; suppressed: { email: string; ts: string; reason: string }[] }

const st = (): OutreachState => loadJson<OutreachState>("outreach", { drafts: [], sent: [], suppressed: [] });
const save = (s: OutreachState) => saveJson("outreach", s);
const norm = (e: string) => e.trim().toLowerCase();
export const DAILY_COLD_CAP = () => Number(process.env.OUTREACH_DAILY_CAP ?? 30);
const COLD_COOLDOWN_DAYS = 14;

export const ownerName = () => process.env.OWNER_NAME ?? "the MBAP team";
export const ownerMailbox = () => process.env.OWNER_MAILBOX || getSettings().ownerEmail || undefined;

export function isSuppressed(email: string) { return st().suppressed.some((x) => x.email === norm(email)); }
export function suppress(email: string, reason: string) {
  const s = st(); if (!s.suppressed.some((x) => x.email === norm(email))) s.suppressed.push({ email: norm(email), ts: new Date().toISOString(), reason }); save(s);
  audit({ type: "suppressed", email: norm(email), reason });
}

const FOOTER = () => `\n\n--\nSent on behalf of ${ownerName()}, MBAP. If you would rather not hear from us, reply "unsubscribe" and we will stop.`;

/** Internal numbers must never leave the building. */
const LEAK = new RegExp(`${PRICING.buyCost.toFixed(3)}|buy cost|our margin|cost price|partner (fee|rate)|depot (fee|rate)`, "i");

export function checkSendable(a: { agent: AgentId; to: string; subject: string; body: string; kind: "outreach" | "reply" }, now = new Date()): string | null {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(a.to)) return "invalid recipient address";
  if (isSuppressed(a.to)) return "recipient has unsubscribed: do not contact";
  if (LEAK.test(a.subject + " " + a.body)) return "message mentions MBAP's internal cost/margin figures, which are never shared externally: rewrite without them";
  if (a.subject.length < 3 || a.body.length < 20) return "subject or body too short";
  if (a.kind === "outreach") {
    const s = st(), day = now.toISOString().slice(0, 10);
    if (s.sent.filter((x) => x.kind === "outreach" && x.ts.startsWith(day)).length >= DAILY_COLD_CAP()) return `daily cold-outreach cap (${DAILY_COLD_CAP()}) reached; continue tomorrow`;
    const recent = s.sent.find((x) => x.to === norm(a.to) && x.kind === "outreach" && now.getTime() - Date.parse(x.ts) < COLD_COOLDOWN_DAYS * 864e5);
    if (recent) return `already contacted on ${recent.ts.slice(0, 10)}; wait ${COLD_COOLDOWN_DAYS} days between cold emails`;
  }
  return null;
}

async function deliver(d: { agent: AgentId; to: string; subject: string; body: string; kind: "outreach" | "reply"; ref?: string }) {
  const body = d.kind === "outreach" ? d.body + FOOTER() : d.body;
  const owner = ownerMailbox();
  const id = await sendMail({ to: d.to, subject: d.subject, body, kind: d.kind === "outreach" ? "outreach" : "onbehalf", ref: d.ref ?? d.agent, from: owner, bcc: owner ? [owner] : undefined });
  const s = st(); s.sent.push({ ts: new Date().toISOString(), agent: d.agent, to: norm(d.to), kind: d.kind }); save(s);
  return id;
}

/** mode "send": deliver now. mode "ask": park as a draft for the owner to approve in the control panel. */
export async function submitEmail(a: { agent: AgentId; to: string; subject: string; body: string; kind: "outreach" | "reply"; ref?: string }) {
  const problem = checkSendable(a);
  if (problem) return `REFUSED: ${problem}.`;
  if (getSettings().agents[a.agent].emailMode === "ask") {
    const s = st(); const d: Draft = { id: "DR-" + randomBytes(3).toString("hex"), ...a, created: new Date().toISOString(), status: "pending" };
    s.drafts.push(d); save(s); audit({ type: "draft_queued", id: d.id, agent: a.agent, to: a.to });
    return `Draft ${d.id} saved for the owner's approval in the control panel (this agent is set to "draft, I approve"). It has NOT been sent.`;
  }
  const mail = await deliver(a);
  return `Sent to ${a.to} from the owner's mailbox (${mail}).`;
}

export const listDrafts = () => { const s = st(); return { pending: s.drafts.filter((d) => d.status === "pending"), recentSent: s.sent.slice(-30).reverse(), suppressed: s.suppressed.length }; };

export async function resolveDraft(id: string, approve: boolean) {
  const s = st(); const d = s.drafts.find((x) => x.id === id && x.status === "pending");
  if (!d) throw new Error("draft not found or already handled");
  if (!approve) { d.status = "rejected"; d.resolved = new Date().toISOString(); save(s); return "rejected"; }
  const problem = checkSendable(d);
  if (problem) throw new Error(problem);
  await deliver(d);
  const s2 = st(); const d2 = s2.drafts.find((x) => x.id === id)!; d2.status = "sent"; d2.resolved = new Date().toISOString(); save(s2);
  return "sent";
}
