// Mail is sorted by who sent it, not by which mailbox it landed in. Internal text (margin, floor, approval codes) never reaches Instinct.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-mailsort-"));
for (const k of ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "MAIL_DRY_RUN", "INSTINCT_MAILBOX", "AGENT_MAILBOXES", "TURNSTILE_SECRET", "TURNSTILE_SITEKEY"]) delete process.env[k];
Object.assign(process.env, { MS_TENANT_ID: "t", MS_CLIENT_ID: "c", MS_CLIENT_SECRET: "s", MAIL_SENDER: "rfq@mbapenergy.com", QUOTE_MAILBOX: "rfq@mbapenergy.com", REPORT_TO: "mb@jeddahsicon.com", OWNER_MAILBOX: "mb@jeddahsicon.com" });

let inbox: any[] = []; const sent: any[] = [], marked: string[] = [];
(globalThis as any).fetch = async (url: string, init: any = {}) => {
  const u = String(url), ok = (j: any) => new Response(JSON.stringify(j), { status: 200 });
  if (u.includes("login.microsoftonline")) return ok({ access_token: "x", expires_in: 3600 });
  if (u.includes("/mailFolders/inbox/messages")) { const v = inbox; inbox = []; return ok({ value: v }); }
  if (u.endsWith("/sendMail")) { sent.push(JSON.parse(init.body)); return new Response(null, { status: 202 }); }
  if (init.method === "PATCH") { marked.push(decodeURIComponent(u.split("/messages/")[1])); return ok({}); }
  return new Response(null, { status: 202 });
};
const { pollInbox, senderKind } = await import("../src/core/inbound.js");
const { inboundSince, looksInternal, queueInbound, WITHHELD } = await import("../src/core/instinctRelay.js");
const { configWarnings } = await import("../src/core/configCheck.js");

// ---------------------------------------------------------------- who is who
assert.equal(senderKind("RFQ@mbapenergy.com"), "self"); assert.equal(senderKind("mb@jeddahsicon.com"), "owner"); assert.equal(senderKind("ops@client.example"), "other");

// ---------------------------------------------------------------- the inbox
const alert = "Q-0001: Client Air, 12,000 L Jet A-1 at HKJK at USD 1.18/L. Margin USD 540 (0.045/L; floor 1.149).";
const mail = (id: string, from: string, subject: string, body: string) => ({ id, subject, from: { emailAddress: { address: from } }, body: { content: body } });
inbox = [
  mail("own-alert", "rfq@mbapenergy.com", "Quote waiting: Q-0001 HKJK", `${alert}\n\nTo approve by email, reply to this message with: approve 3FA9C1`),
  mail("owner-iphone", "mb@jeddahsicon.com", "Re: Quote waiting: Q-0001 HKJK", `Thanks, will check tonight.\n\nSent from my iPhone\n\n> ${alert}`),
  mail("owner-forward", "mb@jeddahsicon.com", "Fwd: fuel note", `FYI\n\n---------- Forwarded message ---------\n${alert}`),
  mail("owner-chat", "mb@jeddahsicon.com", "lunch", "Can you call me?"),
  mail("assistant-forward", "pa@jeddahsicon.com", "Fwd: Quote waiting", `See below\n> ${alert}`),
  mail("client", "ops@client.example", "Question", "Hello, do you also supply at FAOR? What would the cost be?"),
];
await pollInbox();
const got = inboundSince();
assert.equal(got.length, 2, "only the two outside senders reach Instinct");
assert.ok(got.every((m) => !/margin|floor|3FA9C1/i.test(`${m.subject ?? ""} ${m.text}`)), "nothing internal reaches Instinct");
assert.equal(got.find((m) => m.from === "pa@jeddahsicon.com")!.text, WITHHELD, "a forward of our alert by someone else is withheld");
assert.match(got.find((m) => m.from === "ops@client.example")!.text, /FAOR/, "a real client question passes, even with the word cost in it");
assert.deepEqual(marked.sort(), ["assistant-forward", "client", "own-alert", "owner-chat", "owner-forward", "owner-iphone"], "every mail is marked read, so it is handled once");
const toOwner = sent.filter((m) => m.message.toRecipients[0].emailAddress.address === "mb@jeddahsicon.com");
assert.equal(toOwner.filter((m) => /Not understood/.test(m.message.body.content)).length, 3, "the owner's three non-command mails get a 'not understood' reply");
assert.ok(toOwner.some((m) => /^Withheld/.test(m.message.subject)), "the owner is told about the withheld forward");
assert.ok(sent.every((m) => !(m.message.toRecipients[0].emailAddress.address === "rfq@mbapenergy.com")), "the server never writes to its own polled mailbox");

// ---------------------------------------------------------------- the content guard on every channel
assert.equal(looksInternal(alert), true); assert.equal(looksInternal("Our floor plan is on the 3rd floor. What margin do you need?"), false, "ordinary words do not trigger it");
assert.equal(queueInbound({ channel: "whatsapp", from: "971500000000", text: `fwd: ${alert}`, openQuotes: [] }).text, WITHHELD);

// ---------------------------------------------------------------- start-up warnings
const base = { MAIL_SENDER: "rfq@mbapenergy.com", QUOTE_MAILBOX: "rfq@mbapenergy.com", REPORT_TO: "mb@jeddahsicon.com", OWNER_MAILBOX: "mb@jeddahsicon.com" };
assert.deepEqual(configWarnings(base as any), [], "the two-address set-up is clean");
assert.match(configWarnings({ ...base, REPORT_TO: "rfq@mbapenergy.com" } as any)[0], /also a mailbox the server reads/);
assert.match(configWarnings({ ...base, TURNSTILE_SECRET: "x" } as any)[0], /every website request is refused/);
assert.match(configWarnings({ ...base, TURNSTILE_SITEKEY: "x" } as any)[0], /never verified/);
assert.match(configWarnings({ ...base, INSTINCT_MAILBOX: "rfq@mbapenergy.com" } as any)[0], /Leave it unset/);
console.log("mailsort ok");
