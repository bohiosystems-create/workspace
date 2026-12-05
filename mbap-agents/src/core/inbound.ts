import { agents } from "../agents/index.js";
import { route, runAgent } from "./agent.js";
import { audit } from "./audit.js";
import { getSession } from "./sessions.js";
import { getSettings } from "./settings.js";
import { sendMail, graphToken, graphConfigured } from "./mail.js";
import { mailboxOf, pollTargets } from "./mailboxes.js";
import { sendWhatsAppText, sendWhatsAppDocument, digits, fetchMedia } from "./whatsapp.js";
import { FILE_TOKEN, readExport } from "./pnlExcel.js";
import { agentForLine, chunk, isOwnerNumber, PRIVATE_AGENTS } from "./lines.js";
import { speechToText, voiceEnabled } from "./voice.js";
import { activeThread, updateMemory } from "./memory.js";
import { suppress } from "./outreach.js";
import { customers, type Customer } from "../data/store.js";
import { findProspectByContact, markDoNotContact, markReplied } from "./prospectStore.js";
import { handleQuoteMail, QUOTE_INTENT, quoteMailbox } from "./quoteJobs.js";
import { ownerCommand, emailApproval, openQuotesFor } from "./quoting.js";
import { priceListCommand, priceListEmailApproval, isRecipient, unsubscribe } from "./priceList.js";
import { ownerLogisticsCommand } from "./logistics.js";
import { ceilingCommand } from "./ceilingWatch.js";
import { lifecycleCommand, touchClient } from "./lifecycle.js";
import { sourcingCommand } from "./sourcing.js";
import { attachmentText, handlePaymentProof, openBookingFor, PROOF_WORDS } from "./proof.js";
import { handleQuoteText, isQuoteText } from "./quoteText.js";
import type { AgentDef } from "./types.js";

const OPT_OUT = /^\s*(stop|unsubscribe|cancel|opt[\s-]?out|remove me)\b/i;
const INTERNAL_ONLY = new Set(["cmo", "cfo", "legal", "travel-pa", "market-researcher", "it-manager", "procurement", "marketing", "logistics"]);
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

/** An SMS to our Twilio number: a quotation request goes through the quote pipeline and every reply goes back by SMS. Anything else is ignored. */
export async function handleSms(from: string, text: string, msgId: string, run: typeof runAgent = runAgent) { if (dedupe("sms:" + msgId)) return; if (OPT_OUT.test(text) || isQuoteText(text) || openQuotesFor({ phone: from.replace(/\D/g, "") }).length) await handleQuoteText({ channel: "sms", from, id: msgId, text }, run); }
export async function handleWhatsApp(from: string, text: string, msgId: string, opts: { phoneId?: string; mediaId?: string; file?: { name: string; mime: string }; run?: typeof runAgent } = {}) {
  if (dedupe(msgId)) return;
  const cmd = (await ownerCommand(from, text)) ?? (await priceListCommand(from, text)) ?? (await ownerLogisticsCommand(from, text)) ?? (await ceilingCommand(from, text)) ?? (await sourcingCommand(from, text)) ?? (await lifecycleCommand(from, text)); if (cmd !== null) { for (const part of chunk(cmd)) await sendWhatsAppText(from, part, opts.phoneId); return; } // "approve Q-0003": code, instantly
  const run = opts.run ?? runAgent, phoneId = opts.phoneId;
  const reply = async (t: string) => { for (const part of chunk(t)) await sendWhatsAppText(from, part, phoneId); };
  const lineId = agentForLine(phoneId), lineDef = lineId ? agents.find((a) => a.id === lineId) : undefined;
  const owner = isOwnerNumber(from);

  if (lineDef) { // a dedicated chat for one agent, like a separate employee
    if (PRIVATE_AGENTS.has(lineDef.id) && !owner) { audit({ type: "wa_private_line_blocked", line: lineDef.id }); return; } // silent: strangers learn nothing
    if (!getSettings().agents[lineDef.id].enabled) { if (owner) await reply(`${lineDef.name} is switched off. Turn it on in the control panel.`); return; }
  }
  if (opts.file && opts.mediaId && !owner) { // a picture or document from a client: proof of payment if they owe us money
    const b = openBookingFor({ phone: digits(from) }); if (!b) return;
    let t = text; try { const f = await fetchMedia(opts.mediaId); t += "\n" + ((await attachmentText(opts.file.name, f.mime || opts.file.mime, f.data)) ?? `[${opts.file.name}: could not be read automatically]`); } catch { t += `\n[${opts.file.name}: could not be downloaded]`; }
    return void (await handlePaymentProof({ text: t, sender: from, source: "WhatsApp", filename: opts.file.name }, run));
  }
  if (!owner && !lineDef && !opts.mediaId && PROOF_WORDS.test(text) && openBookingFor({ phone: digits(from) })) return void (await handlePaymentProof({ text, sender: from, source: "WhatsApp" }, run));
  let message = text;
  if (opts.mediaId) { // voice note: only the owner on an agent line
    if (!owner || !lineDef) return;
    if (!voiceEnabled()) return void (await reply("Voice notes need ElevenLabs to be set up. Please type your message."));
    try { const m = await fetchMedia(opts.mediaId); message = await speechToText(m.data, m.mime); } catch (e) { audit({ type: "wa_voice_failed", error: String(e).slice(0, 120) }); return void (await reply("I could not read that voice note. Please try again or type it.")); }
    if (!message) return void (await reply("I could not hear anything in that voice note."));
  }
  if (lineDef && owner) { // the owner talking to their agent: full powers, same as the control panel
    const session = getSession(`wa-owner:${lineDef.id}:${digits(from)}`, { kind: "internal" });
    const out = await run(lineDef, session, message);
    // An Excel P&L named in the reply is delivered as a WhatsApp document, not as text.
    const names = [...new Set(out.text.match(FILE_TOKEN) ?? [])], text = out.text.replace(FILE_TOKEN, "(attached)");
    for (const n of names) { const bytes = readExport(n); if (bytes) await sendWhatsAppDocument(from, bytes, n, n, phoneId); else await reply(`I could not find ${n}.`); }
    return void (await reply(text.trim() || (names.length ? "Here is the file." : "(no reply)")));
  }

  // everyone else: a customer or prospect (restricted tools)
  if (!lineDef && !opts.mediaId && !OPT_OUT.test(message) && (isQuoteText(message) || openQuotesFor({ phone: digits(from) }).length)) { if ((await handleQuoteText({ channel: "whatsapp", from, id: msgId, text: message }, run)) === "handled") return; }
  const cust = byPhone(from);
  const prospect = !cust ? findProspectByContact({ phone: from }) : undefined;
  if (prospect) { OPT_OUT.test(message) ? markDoNotContact({ phone: from }, "asked to stop on WhatsApp") : markReplied({ phone: from }, `replied on WhatsApp: "${message.slice(0, 80)}"`); }
  if (OPT_OUT.test(message)) { suppress("wa:" + digits(from), "stop on WhatsApp"); if (cust) updateMemory(cust.name, (m) => { m.optedOut = true; }); audit({ type: "opt_out", channel: "whatsapp", from }); return void (await reply("Understood: we will stop messaging you. Thank you for your time.")); }
  const thread = activeThread("whatsapp", from);
  const sdr = prospect && agents.find((a) => a.id === "sdr-ae" && getSettings().agents["sdr-ae"].enabled);
  const agent = lineDef || sdr || (await pickAgent(!!thread && !!cust, message));
  const session = getSession(`wa:${lineDef?.id ?? "main"}:${digits(from)}`, { kind: "external", contactId: cust?.name, name: cust?.contactName });
  const out = await run(agent, session, message);
  await reply(out.text);
}

// ---- email replies (Microsoft Graph inbox of MAIL_SENDER; needs Mail.ReadWrite application permission)
const AUTO = /(automatic reply|out of office|undeliverable|delivery status|auto-?reply)/i, ROBOT = /(no-?reply|mailer-daemon|postmaster)/i;
const replyCount = new Map<string, number>();
const stripQuoted = (b: string) => b.split(/\n(?:On .{5,120} wrote:|-{2,}\s*Original Message\s*-{2,}|From:\s.+\n(?:Sent|Date):)/i)[0].trim().slice(0, 4000);

/** Poll the shared sender plus every agent mailbox. */
export async function pollInbox(): Promise<number> {
  if (!graphConfigured()) return 0;
  let n = 0;
  for (const m of pollTargets()) { try { n += await pollMailbox(m); } catch (e) { audit({ type: "inbox_poll_failed", mailbox: m, error: String(e).slice(0, 150) }); } }
  return n;
}

async function pollMailbox(mailbox: string): Promise<number> {
  const careBox = (mailboxOf("customer-care") ?? process.env.MAIL_SENDER ?? "").toLowerCase(), isCareBox = mailbox.toLowerCase() === careBox;
  const box = encodeURIComponent(mailbox), auth = { authorization: `Bearer ${await graphToken()}` };
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${box}/mailFolders/inbox/messages?$filter=${encodeURIComponent("isRead eq false")}&$top=20&$select=id,subject,from,body,hasAttachments`, { headers: { ...auth, prefer: 'outlook.body-content-type="text"' } });
  if (!res.ok) throw new Error(`inbox read failed (${res.status})`);
  const { value } = (await res.json()) as { value: { id: string; subject: string; hasAttachments?: boolean; from?: { emailAddress: { address: string } }; body: { content: string } }[] };
  let handled = 0;
  for (const m of value) {
    const addr = m.from?.emailAddress.address?.toLowerCase() ?? "";
    const cust = byEmail(addr), thread = cust && activeThread("email", cust.email ?? addr);
    if (addr && !ROBOT.test(addr) && !AUTO.test(m.subject ?? "") && openBookingFor({ email: addr }) && (m.hasAttachments || PROOF_WORDS.test(`${m.subject ?? ""} ${stripQuoted(m.body.content)}`))) { // payment proof from a client who owes us: any format
      let t = `${m.subject ?? ""}\n${stripQuoted(m.body.content)}`, names: string[] = [];
      if (m.hasAttachments) { const ar = await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${m.id}/attachments?$select=name,contentType,contentBytes&$top=5`, { headers: auth }); if (ar.ok) for (const a of ((await ar.json()) as { value: { name: string; contentType: string; contentBytes?: string }[] }).value) { names.push(a.name); t += `\n[${a.name}] ` + ((a.contentBytes ? await attachmentText(a.name, a.contentType, Buffer.from(a.contentBytes, "base64")) : null) ?? "(could not be read automatically)"); } }
      await handlePaymentProof({ text: t, sender: addr, source: "email", filename: names.join(", ") || undefined }); await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${m.id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ isRead: true }) }); handled++; continue;
    }
    if (addr && !ROBOT.test(addr) && /\bP-\d{8}\b/i.test(m.subject ?? "")) { // the owner answers a price-list notification by email
      const r = await priceListEmailApproval(addr, m.subject ?? "", stripQuoted(m.body.content));
      if (r !== null) { await sendMail({ to: addr, subject: /^re:/i.test(m.subject ?? "") ? m.subject ?? "" : `Re: ${m.subject}`, body: r, kind: "report", ref: "price-list-approval", from: mailbox }); await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${m.id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ isRead: true }) }); handled++; continue; }
    }
    if (addr && isRecipient(addr) && !ROBOT.test(addr) && !AUTO.test(m.subject ?? "") && OPT_OUT.test(stripQuoted(m.body.content)) && !QUOTE_INTENT.test(`${m.subject ?? ""} ${m.body.content}`)) { // a client asked to stop the daily prices
      unsubscribe(addr); await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${m.id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ isRead: true }) }); handled++; continue;
    }
    if (addr && !ROBOT.test(addr) && /\bQ-\d{4}\b/i.test(m.subject ?? "")) { // the owner answers a quote notification by email: code-checked, handled by code
      const r = await emailApproval(addr, m.subject ?? "", stripQuoted(m.body.content));
      if (r !== null) { await sendMail({ to: addr, subject: /^re:/i.test(m.subject ?? "") ? m.subject ?? "" : `Re: ${m.subject}`, body: r, kind: "report", ref: "quote-approval", from: mailbox }); await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${m.id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ isRead: true }) }); handled++; continue; }
    }
    if (mailbox.toLowerCase() === quoteMailbox() && addr && !ROBOT.test(addr) && !AUTO.test(m.subject ?? "") && QUOTE_INTENT.test(`${m.subject ?? ""} ${m.body.content}`)) { // a request for a quotation: handled within seconds
      if (!cust && findProspectByContact({ email: addr })) markReplied({ email: addr }, `asked for a quote: "${(m.subject ?? "").slice(0, 80)}"`);
      const r = await handleQuoteMail({ id: m.id, subject: m.subject ?? "", from: addr, body: stripQuoted(m.body.content) }, mailbox);
      if (r === "handled") { await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${m.id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ isRead: true }) }); handled++; continue; }
    }
    if (addr && !cust && findProspectByContact({ email: addr })) { // a prospect answered: stop follow-ups now, leave the mail unread for the owner
      if (OPT_OUT.test(stripQuoted(m.body.content))) { suppress(addr, "unsubscribed by email reply"); markDoNotContact({ email: addr }, "asked to stop by email"); }
      else markReplied({ email: addr }, `replied by email: "${(m.subject ?? "").slice(0, 80)}"`);
      continue;
    }
    if (!isCareBox || !addr || !cust || !thread || AUTO.test(m.subject ?? "") || ROBOT.test(addr) || dedupe("em:" + m.id)) continue; // leave other mail for a human
    await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${m.id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ isRead: true }) });
    const day = new Date().toISOString().slice(0, 10) + addr;
    if ((replyCount.get(day) ?? 0) >= 3) continue; replyCount.set(day, (replyCount.get(day) ?? 0) + 1);
    const body = stripQuoted(m.body.content);
    if (OPT_OUT.test(body)) { updateMemory(cust.name, (x) => { x.optedOut = true; }); suppress(addr, "unsubscribed by email reply"); await sendMail({ to: addr, subject: `Re: ${m.subject}`, body: "Understood: we will stop contacting you. Thank you.", kind: "care", ref: cust.name, from: mailbox }); handled++; continue; }
    const agent = (await pickAgent(true, body)) as AgentDef;
    const session = getSession(`em:${addr}`, { kind: "external", contactId: cust.name, name: cust.contactName });
    const out = await runAgent(agent, session, `Email from ${cust.contactName ?? cust.name} (${cust.name}), subject "${m.subject}":\n${body}`);
    await sendMail({ to: addr, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, body: out.text, kind: "care", ref: cust.name, from: mailbox });
    handled++;
  }
  return handled;
}
