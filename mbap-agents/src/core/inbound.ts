import { agents } from "../agents/index.js";
import { route, runAgent } from "./agent.js";
import { audit } from "./audit.js";
import { getSession } from "./sessions.js";
import { getSettings } from "./settings.js";
import { sendMail, graphToken, graphConfigured } from "./mail.js";
import { sendWhatsAppText, digits } from "./whatsapp.js";
import { activeThread, updateMemory } from "./memory.js";
import { suppress } from "./outreach.js";
import { customers, type Customer } from "../data/store.js";
import { findProspectByContact, markDoNotContact, markReplied } from "./prospectStore.js";
import type { AgentDef } from "./types.js";

const OPT_OUT = /^\s*(stop|unsubscribe|cancel|opt[\s-]?out|remove me)\b/i;
const INTERNAL_ONLY = new Set(["cmo", "cfo", "legal"]);
const seen = new Set<string>();
const dedupe = (id: string) => { if (seen.has(id)) return true; seen.add(id); if (seen.size > 2000) seen.delete(seen.values().next().value as string); return false; };

const byPhone = (p: string): Customer | undefined => [...customers.values()].find((c) => c.whatsapp && digits(c.whatsapp) === digits(p));
const byEmail = (e: string): Customer | undefined => [...customers.values()].find((c) => [c.email, c.billingEmail].some((x) => x?.toLowerCase() === e.toLowerCase()));

function pickAgent(customerThread: boolean, message: string): Promise<AgentDef> | AgentDef {
  const s = getSettings();
  const pool = agents.filter((a) => s.agents[a.id].enabled && !INTERNAL_ONLY.has(a.id));
  const care = pool.find((a) => a.id === "customer-care");
  if (customerThread && care) return care;
  if (!pool.length) throw new Error("no customer-facing agents are switched on");
  return route(pool, message);
}

export async function handleWhatsApp(from: string, text: string, msgId: string) {
  if (dedupe(msgId)) return;
  const cust = byPhone(from), reply = (t: string) => sendWhatsAppText(from, t);
  const prospect = !cust ? findProspectByContact({ phone: from }) : undefined;
  if (prospect) { OPT_OUT.test(text) ? markDoNotContact({ phone: from }, "asked to stop on WhatsApp") : markReplied({ phone: from }, `replied on WhatsApp: "${text.slice(0, 80)}"`); }
  if (OPT_OUT.test(text)) { suppress("wa:" + digits(from), "stop on WhatsApp"); if (cust) updateMemory(cust.name, (m) => { m.optedOut = true; }); audit({ type: "opt_out", channel: "whatsapp", from }); return void (await reply("Understood: we will stop messaging you. Thank you for your time.")); }
  const thread = activeThread("whatsapp", from);
  const sdr = prospect && agents.find((a) => a.id === "sdr-ae" && getSettings().agents["sdr-ae"].enabled);
  const agent = sdr || (await pickAgent(!!thread && !!cust, text));
  const session = getSession(`wa:${digits(from)}`, { kind: "external", contactId: cust?.name, name: cust?.contactName });
  const out = await runAgent(agent, session, text);
  await reply(out.text);
}

// ---- email replies (Microsoft Graph inbox of MAIL_SENDER; needs Mail.ReadWrite application permission)
const AUTO = /(automatic reply|out of office|undeliverable|delivery status|auto-?reply)/i, ROBOT = /(no-?reply|mailer-daemon|postmaster)/i;
const replyCount = new Map<string, number>();
const stripQuoted = (b: string) => b.split(/\n(?:On .{5,120} wrote:|-{2,}\s*Original Message\s*-{2,}|From:\s.+\n(?:Sent|Date):)/i)[0].trim().slice(0, 4000);

export async function pollInbox(): Promise<number> {
  if (!graphConfigured()) return 0;
  const box = encodeURIComponent(process.env.MAIL_SENDER!), auth = { authorization: `Bearer ${await graphToken()}` };
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${box}/mailFolders/inbox/messages?$filter=${encodeURIComponent("isRead eq false")}&$top=20&$select=id,subject,from,body`, { headers: { ...auth, prefer: 'outlook.body-content-type="text"' } });
  if (!res.ok) throw new Error(`inbox read failed (${res.status})`);
  const { value } = (await res.json()) as { value: { id: string; subject: string; from?: { emailAddress: { address: string } }; body: { content: string } }[] };
  let handled = 0;
  for (const m of value) {
    const addr = m.from?.emailAddress.address?.toLowerCase() ?? "";
    const cust = byEmail(addr), thread = cust && activeThread("email", cust.email ?? addr);
    if (addr && !cust && findProspectByContact({ email: addr })) { // a prospect answered: stop follow-ups now, leave the mail unread for the owner
      if (OPT_OUT.test(stripQuoted(m.body.content))) { suppress(addr, "unsubscribed by email reply"); markDoNotContact({ email: addr }, "asked to stop by email"); }
      else markReplied({ email: addr }, `replied by email: "${(m.subject ?? "").slice(0, 80)}"`);
      continue;
    }
    if (!addr || !cust || !thread || AUTO.test(m.subject ?? "") || ROBOT.test(addr) || dedupe("em:" + m.id)) continue; // leave other mail for a human
    await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${m.id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ isRead: true }) });
    const day = new Date().toISOString().slice(0, 10) + addr;
    if ((replyCount.get(day) ?? 0) >= 3) continue; replyCount.set(day, (replyCount.get(day) ?? 0) + 1);
    const body = stripQuoted(m.body.content);
    if (OPT_OUT.test(body)) { updateMemory(cust.name, (x) => { x.optedOut = true; }); suppress(addr, "unsubscribed by email reply"); await sendMail({ to: addr, subject: `Re: ${m.subject}`, body: "Understood: we will stop contacting you. Thank you.", kind: "care", ref: cust.name }); handled++; continue; }
    const agent = (await pickAgent(true, body)) as AgentDef;
    const session = getSession(`em:${addr}`, { kind: "external", contactId: cust.name, name: cust.contactName });
    const out = await runAgent(agent, session, `Email from ${cust.contactName ?? cust.name} (${cust.name}), subject "${m.subject}":\n${body}`);
    await sendMail({ to: addr, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, body: out.text, kind: "care", ref: cust.name });
    handled++;
  }
  return handled;
}
