import { requestRefIn } from "./aiCosts.js";
import { withCostRef } from "./usage.js";
import { isHeld } from "./outgate.js";
import { agents } from "../agents/index.js";
import { route, runAgent } from "./agent.js";
import { audit } from "./audit.js";
import { getSession, saveSession } from "./sessions.js";
import { getSettings } from "./settings.js";
import { sendMail, graphToken, graphConfigured } from "./mail.js";
import { mailboxOf, pollTargets } from "./mailboxes.js";
import { sendWhatsAppText, digits, fetchMedia } from "./whatsapp.js";
import { chunk, isOwnerNumber } from "./lines.js";
import { speechToText, voiceEnabled } from "./voice.js";
import { suppress } from "./outreach.js";
import { handleQuoteMail, QUOTE_INTENT, quoteMailbox } from "./quoteJobs.js";
import { replyTarget, askWhichRequest, handleClientReply } from "./directIntake.js";
import { looksInternal } from "./instinctRelay.js";
import { partyUpdate, partyByPhone, partiesByEmail } from "./partyUpdates.js";
import { acceptEmail, acceptCommand } from "./instinctGuard.js";
import { ownerCommand, emailApproval, openQuotesFor, getQuote } from "./quoting.js";
import { isTestQuote } from "./supplierGuard.js";
import { ownerMailbox, ownerAddressList } from "./outreach.js";
import { ownerLogisticsCommand } from "./logistics.js";
import { ceilingCommand } from "./ceilingWatch.js";
import { lifecycleCommand, touchClient } from "./lifecycle.js";
import { sourcingCommand } from "./sourcing.js";
import { attachmentText, handlePaymentProof, openBookingFor, PROOF_WORDS } from "./proof.js";
import { handleQuoteText, isQuoteText } from "./quoteText.js";
import { loadJson, saveJson } from "./persist.js";
import { lookalikeOf, brokerSigns, releaseWords, bankChangeWords, isOurDomain, moneyWords } from "./fraudGuard.js";
import { supplierByEmail, handleSupplierMail, forwardedFrom } from "./supplierInbox.js";
import { tellOwner } from "./ownerNotify.js";
import { isLogisticsParty, airfieldOf } from "./logistics.js";
import type { AgentDef } from "./types.js";
import { stripQuoted, hasTestMarker } from "./quoted.js";
export { stripQuoted };

/**
 * Before operations start (PRELAUNCH=1): anyone who writes to the quote mailbox gets one fixed thank-you note, and nothing
 * else happens: no quote, nothing to Instinct. The mail stays in the mailbox (marked read) for the owner to see.
 * One note per sender per 24 hours, never to robots or auto-replies, so two auto-responders cannot loop. (Website form enquiries get the note every time: see webForm.ts.)
 */
import { prelaunch, PRELAUNCH_TEXT } from "./prelaunch.js";
export { prelaunch, PRELAUNCH_TEXT };
/** Before launch, addresses the owner tests from (PRELAUNCH_TESTERS, comma-separated). Only their emails that START with "TEST" pass the thank-you wall, as TEST quotes. */
export { prelaunchTester } from "./prelaunch.js";
import { prelaunchTester } from "./prelaunch.js";
const PRELAUNCH_GAP = 24 * 3600_000;
async function prelaunchReply(to: string, subject: string, from: string): Promise<boolean> {
  const st = loadJson<Record<string, number>>("prelaunch-replies", {}), now = Date.now(), key = to.toLowerCase();
  if (st[key] && now - st[key] < PRELAUNCH_GAP) { audit({ type: "prelaunch_reply_skipped", reason: "already replied today" }); return false; }
  await sendMail({ to, from, subject: /^re:/i.test(subject) ? subject : `Re: ${subject || "your message"}`, body: PRELAUNCH_TEXT, kind: "report", ref: "prelaunch", gate: { audience: "client", prelaunchThanks: true } });
  st[key] = now; for (const k of Object.keys(st)) if (now - st[k] > 30 * PRELAUNCH_GAP) delete st[k]; saveJson("prelaunch-replies", st);
  audit({ type: "prelaunch_reply_sent" }); return true;
}

/** a message the outgoing gate held back was already recorded: nothing more to do */
const heldOk = (e: unknown) => { if (!isHeld(e)) throw e; return ""; };
const OPT_OUT = /^\s*(stop|unsubscribe|cancel|opt[\s-]?out|remove me)\b/i;
const seen = new Set<string>();
const dedupe = (id: string) => { if (seen.has(id)) return true; seen.add(id); if (seen.size > 2000) seen.delete(seen.values().next().value as string); return false; };

/** An SMS to our Twilio number: a quotation request goes through the quote pipeline and every reply goes back by SMS. Anything else is ignored. */
export async function handleSms(from: string, text: string, msgId: string, run: typeof runAgent = runAgent) { if (dedupe("sms:" + msgId)) return; if (OPT_OUT.test(text) || isQuoteText(text) || openQuotesFor({ phone: from.replace(/\D/g, "") }).length) await handleQuoteText({ channel: "sms", from, id: msgId, text }, run); }
export async function handleWhatsApp(from: string, text: string, msgId: string, opts: { phoneId?: string; mediaId?: string; file?: { name: string; mime: string }; run?: typeof runAgent } = {}) {
  if (dedupe(msgId)) return;
  const cmd = (await acceptCommand(from, text)) ?? (await ownerCommand(from, text)) ?? (await ownerLogisticsCommand(from, text)) ?? (await ceilingCommand(from, text)) ?? (await sourcingCommand(from, text)) ?? (await lifecycleCommand(from, text)); if (cmd !== null) { for (const part of chunk(cmd)) await sendWhatsAppText(from, part, { audience: isOwnerNumber(from) ? "owner" : "client" }, opts.phoneId).catch(heldOk); return; } // "approve Q-0003": code, instantly
  const run = opts.run ?? runAgent, phoneId = opts.phoneId, owner = isOwnerNumber(from);
  const reply = async (t: string, ownerDesk = false) => { for (const part of chunk(t)) await sendWhatsAppText(from, part, { audience: owner ? "owner" : "client", ownerDesk }, phoneId).catch(heldOk); };
  const party = owner ? undefined : partyByPhone(from);
  if (party) { // a refueller, depot or handler on file, by WhatsApp: a slot or a delivery ticket is filled in on the job; anything else goes to the owner
    let t = text; if (opts.file && opts.mediaId) { try { const f = await fetchMedia(opts.mediaId); t += `\n[${opts.file.name}] ` + ((await attachmentText(opts.file.name, f.mime || opts.file.mime, f.data)) ?? ""); } catch { t += `\n[${opts.file.name}: could not be downloaded]`; } }
    audit({ type: "logistics_party_whatsapp" }); let filled = false; try { filled = await partyUpdate([party], t.slice(0, 20000), opts.file ? `WhatsApp ${opts.file.name}`.slice(0, 80) : "WhatsApp"); } catch (e) { audit({ type: "party_update_failed", error: String(e).slice(0, 120) }); }
    if (!filled) await tellOwner(`WhatsApp from ${party.name} (${party.icao})`, `${party.name}, ${party.role} at ${party.icao}, wrote on WhatsApp. Nothing was filled in automatically: update the job in tellus (Logistics) if it confirms anything.\n\n${t.slice(0, 3000)}`, `party-wa:${msgId}`).catch(() => undefined);
    return;
  }
  if (opts.file && opts.mediaId && !owner) { // a picture or document from a client: proof of payment if they owe us money
    const b = openBookingFor({ phone: digits(from) }); if (!b) return void (await passToOwner("WhatsApp", digits(from), "", `${text}\n[file sent: ${opts.file.name}]`));
    let t = text; try { const f = await fetchMedia(opts.mediaId); t += "\n" + ((await attachmentText(opts.file.name, f.mime || opts.file.mime, f.data)) ?? `[${opts.file.name}: could not be read automatically]`); } catch { t += `\n[${opts.file.name}: could not be downloaded]`; }
    return void (await handlePaymentProof({ text: t, sender: from, source: "WhatsApp", filename: opts.file.name }, run));
  }
  if (!owner && !opts.mediaId && PROOF_WORDS.test(text) && openBookingFor({ phone: digits(from) })) return void (await handlePaymentProof({ text, sender: from, source: "WhatsApp" }, run));
  let message = text;
  if (opts.mediaId) { // voice note: only the owner
    if (!owner) return;
    if (!voiceEnabled()) return void (await reply("Voice notes need ElevenLabs to be set up. Please type your message."));
    try { const m = await fetchMedia(opts.mediaId); message = await speechToText(m.data, m.mime); } catch (e) { audit({ type: "wa_voice_failed", error: String(e).slice(0, 120) }); return void (await reply("I could not read that voice note. Please try again or type it.")); }
    if (!message) return void (await reply("I could not hear anything in that voice note."));
  }
  if (owner) { // the owner, recognised by number: the owner desk, with the owner's powers (same as the control panel)
    if (!getSettings().agents[agents[0].id]?.enabled) return void (await reply("The owner desk is switched off in tellus Settings, so nothing was done. Turn it on, or use the exact commands (for example \"approve CODE\")."));
    const session = getSession(`wa-owner:${digits(from)}`, { kind: "internal" });
    const out = await withCostRef(requestRefIn(message), () => run(agents[0], session, message)); // counted on the request it is about
    saveSession(session, { user: message, reply: out.text });
    return void (await reply(out.text.trim() || "(no reply)", true));
  }
  // everyone else is a client or a stranger: no agent here. Opt-outs are honoured by code; a request is acknowledged at once and everything is handed to Instinct.
  if (OPT_OUT.test(message)) { suppress("wa:" + digits(from), "stop on WhatsApp"); audit({ type: "opt_out", channel: "whatsapp", from }); return void (await reply("Understood: we will stop messaging you. Thank you for your time.")); }
  if (isQuoteText(message) || openQuotesFor({ phone: digits(from) }).length) { if ((await handleQuoteText({ channel: "whatsapp", from, id: msgId, text: message }, run)) === "handled") return; }
  await passToOwner("WhatsApp", digits(from), "", message);
}
/** A client message that is not a quote request or a reply about a quote: the owner reads it (Instinct is no longer in the client lane). */
async function passToOwner(channel: string, from: string, subject: string, text: string, raw?: string) {
  const to = ownerMailbox(); audit({ type: "client_message_to_owner", channel }); if (!to) return;
  if (looksInternal(`${subject}\n${raw ?? text}`)) /* the whole message, quoted part included: a forward of our own alert is withheld */ { try { await sendMail({ to, subject: "Withheld: internal text arrived as a client message", body: `${from} sent, by ${channel}, a message that contains our internal wording (margin, floor or an approval code), probably a forward of one of our alerts. Nothing was done with it and nothing was answered. Check who forwarded it.`, kind: "report", ref: "client-message", gate: { audience: "owner" } }); } catch { /* recorded in the audit log */ } audit({ type: "inbound_internal_withheld", channel }); return; }
  const open = openQuotesFor(channel === "email" ? { email: from } : { phone: from }).map((q) => `${q.id} (${q.status})`);
  try { await sendMail({ to, subject: `${channel === "email" ? "Email" : channel} from ${from}${subject ? `: ${subject.slice(0, 120)}` : ""}`, body: `${from} wrote${open.length ? ` (open quotes: ${open.join(", ")})` : ""}. It was not a quotation request or a reply about a quote, so nothing was done automatically. Answer them yourself, or tell the owner desk what to do.\n\n${text.slice(0, 4000)}`, kind: "report", ref: "client-message", gate: { audience: "owner" } }); } catch (e) { audit({ type: "client_message_to_owner_failed", error: String(e).slice(0, 120) }); }
}

// ---- email replies (Microsoft Graph inbox of MAIL_SENDER; needs Mail.ReadWrite application permission)
const AUTO = /(automatic reply|out of office|undeliverable|delivery status|auto-?reply)/i, ROBOT = /(no-?reply|mailer-daemon|postmaster)/i;

/** Our own addresses: mail from them is never a client and never reaches Instinct. */
export const selfAddresses = (): Set<string> => new Set([...pollTargets(), process.env.MAIL_SENDER, process.env.QUOTE_MAILBOX, process.env.INSTINCT_MAILBOX].map((x) => (x ?? "").trim().toLowerCase()).filter(Boolean));
/** The owner's addresses: mail from them goes to the owner lane only (approve / decline with the code), never to Instinct. */
export const ownerAddresses = (): Set<string> => new Set(ownerAddressList());
/** Who sent it decides where it goes, not which mailbox it landed in. */
export function senderKind(addr: string): "self" | "owner" | "staff" | "other" { const a = addr.trim().toLowerCase(); return selfAddresses().has(a) ? "self" : ownerAddresses().has(a) ? "owner" : (process.env.REPORT_TO ?? "").split(",").map((x) => x.trim().toLowerCase()).includes(a) ? "staff" : "other"; }
/**
 * Did this mail really come from the owner, or does it only carry his address? Microsoft's own headers decide:
 * mail from inside the same Microsoft 365 organisation is marked "AuthAs: Internal" (outside senders cannot set that header: Microsoft removes it),
 * and mail from outside carries Microsoft's verdict at the top of Authentication-Results (dmarc=pass or compauth=pass). Anything else is treated as a fake.
 */
export function ownerMailGenuine(headers: { name: string; value: string }[]): { ok: boolean; how: string } {
  const h = (n: string) => headers.filter((x) => x.name.toLowerCase() === n);
  if (h("x-ms-exchange-organization-authas").some((x) => /^\s*internal\s*$/i.test(x.value))) return { ok: true, how: "internal" };
  const top = h("authentication-results")[0]?.value ?? ""; // the first one is Microsoft's; any a sender added sit below it
  if (/\bdmarc=pass\b/i.test(top) || /\bcompauth=pass\b/i.test(top)) return { ok: true, how: /\bdmarc=pass\b/i.test(top) ? "dmarc" : "compauth" };
  return { ok: false, how: top ? top.match(/\b(dmarc|compauth)=\w+/gi)?.join(" ") ?? "no verdict" : "no authentication header" };
}
export const OWNER_MAIL_UNVERIFIED = "Not done: this email carries your address, but Microsoft could not confirm it really came from you, so nothing was changed. If you sent it, use the Quotes tab in tellus instead. If you did not, someone tried to pass as you: nothing happened.";
export const OWNER_MAIL_HELP = "Not understood, so nothing was done and nothing was passed on.\n\nThe email was empty. Write what you want in plain words, or reply to a \"Quote waiting\" email with \"approve CODE\" or \"decline CODE reason\", or to a \"Confirm acceptance\" email with \"confirm CODE\" or \"refuse CODE\" (the code is in the email). For anything else, use WhatsApp or the panel.";

/**
 * A genuine email from the owner (Microsoft confirmed it is really from him, see ownerMailGenuine). The exact codes ("approve 3FA9C1", "confirm 1A2B3C") are handled
 * by code at once; anything else, in any wording, goes to the owner desk with the owner's powers, exactly as on WhatsApp or the tellus chat, and its answer is the reply.
 */
export async function ownerMailReply(addr: string, subject: string, body: string, run: typeof runAgent = runAgent): Promise<string> {
  const strict = (await acceptEmail(subject, body)) ?? (await emailApproval(addr, subject, body));
  if (strict !== null && !/: not changed\./.test(strict)) return strict;
  // only the owner's own words reach the owner desk: a forwarded or quoted email is someone else's text and could carry instructions
  const parts = body.split(/\n\s*(?:-{2,}\s*Forwarded message\s*-{2,}|Begin forwarded message:|-{2,}\s*Original Message\s*-{2,}|From:\s.+\n(?:Sent|Date|To):)/i), own = parts[0].split("\n").filter((l) => !/^\s*>/.test(l)).join("\n").trim();
  const text = own.slice(0, 4000), cut = parts.length > 1 || own.length < body.trim().length; if (!text) return OWNER_MAIL_HELP;
  if (!getSettings().agents[agents[0].id]?.enabled) return "The owner desk is switched off in tellus Settings, so I could not read this email in plain language and nothing was done. Turn the owner desk on, or reply with the exact code (for example \"decline CODE reason\").";
  try {
    const session = getSession(`mail-owner:${addr.toLowerCase()}`, { kind: "internal" });
    const out = await withCostRef(requestRefIn(`${subject}\n${body}`), () => run(agents[0], session, `[The owner wrote this by email. Subject: "${subject.slice(0, 200)}". Treat it exactly like a message from him in tellus: work out what he wants and do it with your tools, then answer briefly, saying what you did.${cut ? " He also forwarded or quoted another email: it was removed and you cannot see it. If he asks about it, tell him to paste the part he means into tellus." : ""}]\n\n${text}`));
    saveSession(session, { user: `${subject}\n${body}`.slice(0, 4000), reply: out.text });
    return out.text.trim() || "(no reply)";
  } catch (e) { audit({ type: "owner_mail_agent_failed", error: String(e).slice(0, 120) }); return "I could not process this email just now, so nothing was done. Please try again in a few minutes, or use tellus."; }
}

/** Poll the shared sender plus every agent mailbox. */
export async function pollInbox(): Promise<number> {
  if (!graphConfigured()) return 0;
  let n = 0;
  for (const m of pollTargets()) { try { n += await pollMailbox(m); } catch (e) { audit({ type: "inbox_poll_failed", mailbox: m, error: String(e).slice(0, 150) }); } }
  return n;
}

async function pollMailbox(mailbox: string): Promise<number> {
  const box = encodeURIComponent(mailbox), auth = { authorization: `Bearer ${await graphToken()}` };
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${box}/mailFolders/inbox/messages?$filter=${encodeURIComponent("isRead eq false")}&$top=20&$select=id,subject,from,body,uniqueBody,conversationId,hasAttachments`, { headers: { ...auth, prefer: 'outlook.body-content-type="text"' } });
  if (!res.ok) throw new Error(`inbox read failed (${res.status})`);
  const { value } = (await res.json()) as { value: { id: string; subject: string; hasAttachments?: boolean; from?: { emailAddress: { address: string } }; body: { content: string }; uniqueBody?: { content?: string }; conversationId?: string }[] };
  const rawBody = new Map(value.map((m) => [m.id, m.body.content] as const)); // kept for the internal-text check only
  for (const m of value) { const u = (m.uniqueBody?.content ?? "").trim(); if (u) m.body = { content: u }; } // Microsoft's own "new part only": earlier messages of the conversation are left out before anything reads it (stripQuoted still runs as a second layer)
  let handled = 0;
  const headersOf = async (id: string) => { try { const hr = await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${id}?$select=internetMessageHeaders`, { headers: auth }); if (hr.ok) return ((await hr.json()) as { internetMessageHeaders?: { name: string; value: string }[] }).internetMessageHeaders ?? []; } catch { /* no headers: not confirmed */ } return []; };
  const attachmentsText = async (id: string): Promise<string> => { let t = ""; const ar = await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${id}/attachments?$select=name,contentType,contentBytes&$top=5`, { headers: auth }); if (ar.ok) for (const a of ((await ar.json()) as { value: { name: string; contentType: string; contentBytes?: string }[] }).value) t += `\n[attachment ${a.name}]\n` + ((a.contentBytes ? await attachmentText(a.name, a.contentType, Buffer.from(a.contentBytes, "base64")) : null) ?? "(could not be read)"); return t; };
  const markRead = (id: string) => fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ isRead: true }) });
  const one = async (m: (typeof value)[number]): Promise<void> => {
    const addr = m.from?.emailAddress.address?.toLowerCase() ?? "", who = senderKind(addr);
    if (who === "self" || who === "staff") { audit({ type: who === "self" ? "mail_from_self_ignored" : "mail_from_report_reader_ignored", mailbox }); await markRead(m.id); handled++; return; } // our own mail read back, or someone who only receives reports: never a client, never Instinct, no owner powers // our own mail read back: never a client
    if (who === "owner") { // the owner: approve / decline with the code, or a "not understood" reply. Never Instinct, never a quote request.
      if (dedupe("em:" + m.id)) return;
      if (AUTO.test(m.subject ?? "")) { audit({ type: "owner_auto_reply_ignored", mailbox }); await markRead(m.id); handled++; return; } // his out-of-office: never answered, so no mail loop
      const g = ownerMailGenuine(await headersOf(m.id)); audit({ type: "owner_mail_auth", ok: g.ok, how: g.how, mailbox });
      if (g.ok) { const full = rawBody.get(m.id) ?? m.body.content, orig = forwardedFrom(m.subject ?? "", full), fsup = orig ? supplierByEmail(orig) : undefined; // a supplier's mail the owner forwarded (e.g. an Outlook rule on mb@): read exactly as if the supplier had written to us
        if (orig && fsup) { if (!dedupe("fw:" + m.id)) { try { let body = full; if (m.hasAttachments) body += await attachmentsText(m.id); audit({ type: "forwarded_supplier_mail", supplier: fsup.id, mailbox }); await handleSupplierMail(fsup, (m.subject ?? "").replace(/^\s*(fw|fwd)\s*:\s*/i, ""), body.slice(0, 20000)); } catch (e) { audit({ type: "forwarded_supplier_mail_failed", error: String(e).slice(0, 120) }); } }
          await markRead(m.id); handled++; return; }
        if (orig && !fsup && /price|usd|\/l\b|per litre|per liter|quotation|tariff/i.test(full)) { if (!dedupe("fw:" + m.id)) await tellOwner(`Forwarded mail from ${orig}: not a supplier on file`, `You forwarded a mail from ${orig}. That address is not a supplier on file, so no price in it was read.\n\nTo use it: tellus, Prices, + Add supplier with exactly that email address, then forward the mail again.`, `fwunk:${m.id}`).catch(() => undefined);
          await markRead(m.id); handled++; return; } }
      const r = g.ok ? await ownerMailReply(addr, m.subject ?? "", stripQuoted(m.body.content)) : OWNER_MAIL_UNVERIFIED;
      audit({ type: !g.ok ? "owner_mail_unverified" : r === OWNER_MAIL_HELP ? "owner_mail_not_understood" : "owner_mail_command", mailbox });
      try { await sendMail({ to: addr, subject: /^re:/i.test(m.subject ?? "") ? m.subject ?? "" : `Re: ${m.subject ?? ""}`, body: r, kind: "report", ref: "owner-mail", from: mailbox, gate: { audience: "owner" } }); } catch (e) { audit({ type: "owner_mail_reply_failed", error: String(e).slice(0, 120) }); }
      await markRead(m.id); handled++; return;
    }
    if (addr && !ROBOT.test(addr)) { // fraud checks before anything else reads it
      const fake = lookalikeOf(addr), money = !!fake && (isOurDomain(fake) || moneyWords(`${m.subject ?? ""}\n${m.body.content}`));
      if (fake && !money) { // one letter off a supplier's domain but no talk of money: probably a genuine company with a similar name. It goes on as normal; the owner is warned.
        if (!dedupe("lk:" + m.id)) { audit({ type: "lookalike_sender_passed", domain: addr.split("@")[1], imitates: fake, mailbox }); await tellOwner(`Check this sender: ${addr.split("@")[1]} looks like ${fake}`, `An email from ${addr} was handled as normal, but its domain is very close to ${fake}, a company we deal with. It does not mention payments or bank details, so it was not withheld.\n\nSubject: ${(m.subject ?? "").slice(0, 200)}\n\nIf it later asks for money or gives bank details, treat it as fraud and call ${fake} on a number you already have.`, `lookalike-ok:${m.id}`).catch(() => undefined); }
      }
      if (fake && money) { // someone imitating us or a company we deal with: withheld, never answered, never passed on
        if (!dedupe("em:" + m.id)) { audit({ type: "lookalike_sender", domain: addr.split("@")[1], imitates: fake, mailbox }); await tellOwner(`Lookalike sender withheld: ${addr.split("@")[1]}`, `An email from ${addr} was withheld: its domain imitates ${fake}. It was not answered and not passed on.\n\nSubject: ${(m.subject ?? "").slice(0, 200)}\n\nThis is how invoice and bank-detail fraud starts. Do not reply to it or pay anything it asks for. If you think it is genuine, call the company on a number you already have.`, `lookalike:${m.id}`).catch(() => undefined); }
        await markRead(m.id); handled++; return;
      }
      const sup = supplierByEmail(addr);
      if (sup) { // a supplier we know: its prices are read by the server, never by Instinct (supplier names stay with the owner)
        if (!dedupe("em:" + m.id)) { const g = ownerMailGenuine(await headersOf(m.id)); // the same Microsoft verdict as for the owner: a forged From line cannot set our prices
          if (!g.ok) { audit({ type: "supplier_mail_unverified", supplier: sup.id, how: g.how }); await tellOwner(`Supplier mail NOT verified: ${sup.name}`, `An email carrying ${sup.name}'s address (${addr}) failed Microsoft's sender check (${g.how}). Nothing in it was recorded. If ${sup.name} really sent prices, enter them yourself after checking with them by phone.\n\nSubject: ${(m.subject ?? "").slice(0, 200)}`, `supunv:${m.id}`).catch(() => undefined); }
          else { try { let body = stripQuoted(m.body.content); // price lists often come as attachments: text, CSV and PDF are read too
              if (m.hasAttachments) { const ar = await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${m.id}/attachments?$select=name,contentType,contentBytes&$top=5`, { headers: auth }); if (ar.ok) for (const a of ((await ar.json()) as { value: { name: string; contentType: string; contentBytes?: string }[] }).value) body += `\n[attachment ${a.name}]\n` + ((a.contentBytes ? await attachmentText(a.name, a.contentType, Buffer.from(a.contentBytes, "base64")).catch(() => null) : null) ?? "(could not be read automatically: open it in the mailbox)"); }
              const asParty = (sup.airports ?? []).filter((icao) => sup.category === "depot_into_plane" || airfieldOf(icao)?.by === "supplier").map((icao) => ({ id: `SUP:${sup.id}`, icao, role: "refueller" as const, name: sup.name, email: addr })); // a cleared into-plane supplier (or the supplier where the owner said it refuels) is also the refueller: its slot or delivery ticket fills the job
              if (!(asParty.length && (await partyUpdate(asParty, `${m.subject ?? ""}\n${body}`.slice(0, 20000), "email")))) await handleSupplierMail(sup, m.subject ?? "", body.slice(0, 20000)); } catch (e) { audit({ type: "supplier_mail_failed", error: String(e).slice(0, 120) }); } } }
        await markRead(m.id); handled++; return;
      }
      if (isLogisticsParty(addr)) { // a refueller, depot or handler on file: the owner reads it (job details are not for Instinct)
        if (!dedupe("em:" + m.id)) { audit({ type: "logistics_party_mail", mailbox }); let filled = false;
          try { const g = ownerMailGenuine(await headersOf(m.id)); // a slot or delivered litres are filled in only when Microsoft confirms the sender (a forged From line cannot mark a job fuelled)
            if (g.ok) { let t = `${m.subject ?? ""}\n${stripQuoted(m.body.content)}`, names: string[] = [];
              if (m.hasAttachments) { const ar = await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${m.id}/attachments?$select=name,contentType,contentBytes&$top=5`, { headers: auth }); if (ar.ok) for (const a of ((await ar.json()) as { value: { name: string; contentType: string; contentBytes?: string }[] }).value) { names.push(a.name); t += `\n[${a.name}] ` + ((a.contentBytes ? await attachmentText(a.name, a.contentType, Buffer.from(a.contentBytes, "base64")) : null) ?? ""); } }
              filled = await partyUpdate(partiesByEmail(addr), t.slice(0, 20000), names.length ? `email with ${names.join(", ")}`.slice(0, 80) : "email"); }
            else audit({ type: "party_mail_unverified", how: g.how }); } catch (e) { audit({ type: "party_update_failed", error: String(e).slice(0, 120) }); }
          if (!filled) await tellOwner(`From ${addr}: ${(m.subject ?? "").slice(0, 120)}`, `A refueller, depot or handler on file wrote. It was not passed to Instinct. Update the job in tellus (Logistics) if it confirms anything; treat a release number as real only once you have checked it with them.\n\n${stripQuoted(m.body.content).slice(0, 3000)}`, `party:${m.id}`).catch(() => undefined); }
        await markRead(m.id); handled++; return;
      }
      const t = `${m.subject ?? ""}\n${stripQuoted(m.body.content)}`, signs = brokerSigns(t);
      if (signs.length >= 2 && !dedupe("scam:" + m.id)) { audit({ type: "broker_scam_signs", signs, mailbox }); await tellOwner(`Possible broker scam: ${addr}`, `An email from ${addr} uses the words of the classic fuel brokerage scam (${signs.join(", ")}). Never send documents, pay fees for inspections or "proof of product", or sign an ICPO/NCNDA.\n\nSubject: ${(m.subject ?? "").slice(0, 200)}`, `scam:${m.id}`).catch(() => undefined); }
      if (releaseWords(t) && !isLogisticsParty(addr) && !dedupe("rel:" + m.id)) { audit({ type: "release_from_unknown", mailbox }); await tellOwner(`Fuel release from an unknown sender: ${addr}`, `${addr} sent something that looks like a fuel or depot release, but it is not a refueller or depot on file. Do not treat it as a release: confirm with the refueller on the number you have on file.\n\nSubject: ${(m.subject ?? "").slice(0, 200)}`, `rel:${m.id}`).catch(() => undefined); }
      if (bankChangeWords(t) && !dedupe("bank:" + m.id)) { audit({ type: "bank_change_words", mailbox }); await tellOwner(`Bank details mentioned: ${addr}`, `An email from ${addr} talks about new or changed bank or payment details. Nothing was changed. Before paying anything, call them on a number you already have (not one in the email).\n\nSubject: ${(m.subject ?? "").slice(0, 200)}`, `bank:${m.id}`).catch(() => undefined); }
    }
    const tester = prelaunch() && mailbox.toLowerCase() === quoteMailbox() && prelaunchTester(addr) && senderKind(addr) === "other"; /* the owner's mb@ stays in the owner lane */ // test mode: everything from the owner's own addresses is a test request or a test reply, no "TEST" needed
    if (tester) audit({ type: "prelaunch_test_mail", from: addr });
    if (prelaunch() && mailbox.toLowerCase() === quoteMailbox() && !tester) { // test mode: nobody else gets anything back; the owner hears of it (once a day per sender)
      if (addr && !ROBOT.test(addr) && !AUTO.test(m.subject ?? "") && !dedupe(`plh:${addr.toLowerCase()}:${new Date().toISOString().slice(0, 10)}`)) { audit({ type: "prelaunch_mail_held", from: addr });
        await tellOwner(`Test mode: email from ${addr} not answered`, `${addr} wrote to ${mailbox} (subject: ${(m.subject ?? "").slice(0, 150)}). In test mode nothing is sent to anyone but your own addresses, so no reply went out. The email is in the ${mailbox} mailbox.`, `plh:${m.id}`).catch(() => undefined); }
      await markRead(m.id); handled++; return;
    }
    if (addr && !ROBOT.test(addr) && !AUTO.test(m.subject ?? "") && openBookingFor({ email: addr }) && (m.hasAttachments || PROOF_WORDS.test(`${m.subject ?? ""} ${stripQuoted(m.body.content)}`))) { // payment proof from a client who owes us: any format
      let t = `${m.subject ?? ""}\n${stripQuoted(m.body.content)}`, names: string[] = [];
      if (m.hasAttachments) { const ar = await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${m.id}/attachments?$select=name,contentType,contentBytes&$top=5`, { headers: auth }); if (ar.ok) for (const a of ((await ar.json()) as { value: { name: string; contentType: string; contentBytes?: string }[] }).value) { names.push(a.name); t += `\n[${a.name}] ` + ((a.contentBytes ? await attachmentText(a.name, a.contentType, Buffer.from(a.contentBytes, "base64")) : null) ?? "(could not be read automatically)"); } }
      await handlePaymentProof({ text: t, sender: addr, source: "email", filename: names.join(", ") || undefined }); await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${m.id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ isRead: true }) }); handled++; return;
    }
    if (mailbox.toLowerCase() === quoteMailbox() && addr && !ROBOT.test(addr) && !AUTO.test(m.subject ?? "")) { // a reply about one of the sender's quotes (details, acceptance): handled here, no Instinct hop
      const body = stripQuoted(m.body.content), via = { channel: "email" as const, mailbox, subject: m.subject ?? "", messageId: m.id, conversationId: m.conversationId };
      const t = dedupe("tg:" + m.id) ? {} : await withCostRef(`contact:${addr.toLowerCase()}`, () => replyTarget(m.subject ?? "", body, { email: addr }, m.conversationId)); /* the cost of finding the request is that request's */ // the thread, a reference, or the meaning: never the subject line alone
      if (t.ask) { if (!dedupe("em:" + m.id)) await askWhichRequest(t.ask, body, { email: addr }, via); await markRead(m.id); handled++; return; }
      const q = t.q;
      if (q) { if (!dedupe("em:" + m.id)) { try { audit({ type: "intake_reply", quote: q.id, result: await handleClientReply(q, body, { email: addr }, via) }); } catch (e) { audit({ type: "intake_reply_failed", quote: q.id, error: String(e).slice(0, 160) }); } }
        await markRead(m.id); handled++; return; }
    }
    if (mailbox.toLowerCase() === quoteMailbox() && addr && !ROBOT.test(addr) && !AUTO.test(m.subject ?? "") && QUOTE_INTENT.test(`${m.subject ?? ""} ${m.body.content}`)) { // a request for a quotation: handled within seconds
      const r = await handleQuoteMail({ id: m.id, subject: m.subject ?? "", from: addr, body: stripQuoted(m.body.content), conversationId: m.conversationId }, mailbox);
      if (r === "handled") { await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${m.id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ isRead: true }) }); handled++; return; }
    }
    // any other mail from a person (not a robot, not an auto-reply): passed to the owner by email, then marked read so it is read once
    if (!addr || ROBOT.test(addr) || AUTO.test(m.subject ?? "") || dedupe("em:" + m.id) || mailbox.toLowerCase() !== quoteMailbox()) return;
    await passToOwner("email", addr, m.subject ?? "", stripQuoted(m.body.content), rawBody.get(m.id));
    await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${m.id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ isRead: true }) }); handled++;
  };
  // one sender's messages in order (a reply never overtakes its details); different senders at the same time, INTAKE_CONCURRENCY at once (default 4)
  const bySender = new Map<string, typeof value>(); for (const m of value) { const k = m.from?.emailAddress.address?.toLowerCase() || m.id; bySender.set(k, [...(bySender.get(k) ?? []), m]); }
  const queues = [...bySender.values()], limit = Math.max(1, Math.min(10, Number(process.env.INTAKE_CONCURRENCY) || 4));
  await Promise.all(Array.from({ length: Math.min(limit, queues.length) }, async () => { for (let g = queues.shift(); g; g = queues.shift()) for (const m of g) { try { await one(m); } catch (e) { audit({ type: "inbox_message_failed", mailbox, error: String(e).slice(0, 150) }); } } }));
  return handled;
}
