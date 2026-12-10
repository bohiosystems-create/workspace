// Mail is sorted by who sent it, not by which mailbox it landed in. Internal text (margin, floor, approval codes) never reaches Instinct.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-mailsort-"));
for (const k of ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "MAIL_DRY_RUN", "INSTINCT_MAILBOX", "AGENT_MAILBOXES", "TURNSTILE_SECRET", "TURNSTILE_SITEKEY"]) delete process.env[k];
Object.assign(process.env, { MS_TENANT_ID: "t", MS_CLIENT_ID: "c", MS_CLIENT_SECRET: "s", MAIL_SENDER: "rfq@mbapenergy.com", QUOTE_MAILBOX: "rfq@mbapenergy.com", REPORT_TO: "mb@jeddahsicon.com", OWNER_MAILBOX: "mb@jeddahsicon.com" });

let inbox: any[] = []; const sent: any[] = [], marked: string[] = []; const hdrs: Record<string, { name: string; value: string }[]> = {}; // per message id; default: from inside the organisation
(globalThis as any).fetch = async (url: string, init: any = {}) => {
  const u = String(url), ok = (j: any) => new Response(JSON.stringify(j), { status: 200 });
  if (u.includes("login.microsoftonline")) return ok({ access_token: "x", expires_in: 3600 });
  if (u.includes("internetMessageHeaders")) { const id = decodeURIComponent(u.split("/messages/")[1].split("?")[0]); return ok({ internetMessageHeaders: hdrs[id] ?? [{ name: "X-MS-Exchange-Organization-AuthAs", value: "Internal" }] }); }
  if (u.includes("/mailFolders/inbox/messages")) { const v = inbox; inbox = []; return ok({ value: v }); }
  if (u.endsWith("/sendMail")) { sent.push(JSON.parse(init.body)); return new Response(null, { status: 202 }); }
  if (init.method === "PATCH") { marked.push(decodeURIComponent(u.split("/messages/")[1])); return ok({}); }
  return new Response(null, { status: 202 });
};
const { pollInbox, senderKind, ownerMailGenuine } = await import("../src/core/inbound.js");
const { inboundSince, looksInternal, queueInbound, WITHHELD } = await import("../src/core/instinctRelay.js");
const { configWarnings } = await import("../src/core/configCheck.js");
{ const { getSettings, saveSettings } = await import("../src/core/settings.js"); getSettings().quotes.enabled = false; saveSettings(); } // answering is on by default; this file tests the sorting with it off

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
assert.equal(inboundSince().length, 0, "nothing is handed to Instinct any more: the server sorts it");
assert.ok(sent.filter((m) => m.message.toRecipients[0].emailAddress.address !== "mb@jeddahsicon.com").every((m) => !/margin|floor|3FA9C1/i.test(m.message.body.content)), "nothing internal goes to anyone but the owner");
{ const o = sent.filter((m) => m.message.toRecipients[0].emailAddress.address === "mb@jeddahsicon.com"); assert.ok(o.some((m) => /^Email from ops@client\.example/.test(m.message.subject) && /FAOR/.test(m.message.body.content)), "a real client question goes to the owner, even with the word cost in it");
  assert.ok(!o.some((m) => /^Email from pa@/.test(m.message.subject)), "a forward of our alert by someone else is withheld, not passed on"); }
assert.deepEqual(marked.sort(), ["assistant-forward", "client", "own-alert", "owner-chat", "owner-forward", "owner-iphone"], "every mail is marked read, so it is handled once");
const toOwner = sent.filter((m) => m.message.toRecipients[0].emailAddress.address === "mb@jeddahsicon.com");
assert.equal(toOwner.filter((m) => /^Re: /.test(m.message.subject)).length, 3, "the owner's three plain-language mails each get an answer from the owner desk");
assert.equal(toOwner.filter((m) => /Not understood/.test(m.message.body.content)).length, 0, "plain words are no longer refused");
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

// ---------------------------------------------------------------- before operations start: one fixed thank-you, nothing else
{
  process.env.PRELAUNCH = "1"; const { PRELAUNCH_TEXT } = await import("../src/core/inbound.js");
  const before = inboundSince().length; sent.length = 0; marked.length = 0;
  inbox = [
    mail("pl-1", "ops@charter.example", "Fuel at HKJK", "Please quote 10,000 litres Jet A-1 at HKJK on 20 January."),
    mail("pl-2", "OPS@charter.example", "Re: Fuel at HKJK", "Any news?"),
    mail("pl-3", "noreply@bounce.example", "Hello", "robot"),
    mail("pl-4", "someone@else.example", "Automatic reply: away", "I am out of office"),
    mail("pl-5", "mb@jeddahsicon.com", "lunch", "Can you call me?"),
  ];
  await pollInbox();
  const toClient = sent.filter((m) => m.message.toRecipients[0].emailAddress.address === "ops@charter.example");
  assert.equal(toClient.length, 1, "one note per sender per day, however many mails");
  assert.equal(toClient[0].message.subject, "Re: Fuel at HKJK"); assert.equal(toClient[0].message.body.content, PRELAUNCH_TEXT);
  assert.match(PRELAUNCH_TEXT, /Thank you very much for getting in touch with m\.b\.a\.p\..*January 2027.*any fuel request/s);
  assert.ok(!sent.some((m) => /bounce|else\.example/.test(m.message.toRecipients[0].emailAddress.address)), "never to robots or auto-replies");
  assert.ok(!(toClient[0].message.ccRecipients ?? []).length, "the owner is not copied on every note");
  assert.equal(inboundSince().length, before, "nothing reaches Instinct or the quote pipeline");
  assert.deepEqual(marked.sort(), ["pl-1", "pl-2", "pl-3", "pl-4", "pl-5"], "all marked read, so each is handled once");
  assert.ok(sent.some((m) => m.message.toRecipients[0].emailAddress.address === "mb@jeddahsicon.com" && !/thank you very much for getting in touch/i.test(m.message.body.content)), "the owner's own mail still goes to the owner lane");
  // the owner's own TEST request from an address he listed goes through; the same words from anyone else get the thank-you
  process.env.PRELAUNCH_TESTERS = "me@gmail.example, other@x.example"; sent.length = 0; marked.length = 0; const b2 = inboundSince().length;
  inbox = [mail("pl-6", "Me@Gmail.example", "TEST quote", "TEST\nCompany: TEST\nAirport: OMDB\n8,000 litres Jet A-1 on 20 December"),
    mail("pl-7", "stranger@else2.example", "TEST quote", "TEST\nAirport: OMDB\n8,000 litres Jet A-1"),
    mail("pl-8", "other@x.example", "quote", "Please quote 8,000 litres at OMDB")];
  await pollInbox();
  const to = (a: string) => sent.filter((m) => m.message.toRecipients[0].emailAddress.address === a);
  assert.ok(to("mb@jeddahsicon.com").some((m) => /me@gmail\.example/i.test(m.message.subject)) && !to("mb@jeddahsicon.com").some((m) => /stranger@else2|other@x/.test(m.message.subject)), "only the tester's TEST mail goes on (to the owner, while quoting is switched off)");
  assert.ok(!to("me@gmail.example").some((m) => m.message.body.content === PRELAUNCH_TEXT), "no thank-you for the tester's TEST mail");
  assert.equal(to("stranger@else2.example")[0]?.message.body.content, PRELAUNCH_TEXT, "a stranger writing TEST gets the thank-you only");
  assert.equal(to("other@x.example")[0]?.message.body.content, PRELAUNCH_TEXT, "a tester's ordinary mail (no TEST) gets the thank-you");
  { const Q = await import("../src/core/quoting.js"), tq = Q.draftQuote({ airport: "FAOR", litres: 8000, company: "TEST" }, { channel: "email", email: "me@gmail.example" }) as any, rq = Q.draftQuote({ airport: "FAOR", litres: 8000, company: "Real Air" }, { channel: "email", email: "third@x.example" }) as any;
    process.env.PRELAUNCH_TESTERS += ", third@x.example"; sent.length = 0; const b3 = inboundSince().length;
    inbox = [mail("pl-9", "me@gmail.example", `Re: Quotation ${tq.quote.id}: Jet A-1 at FAOR`, "Accepted. Registration N123TS, G650. Arriving FAOR 21 Dec 10:00 UTC. 8,000 litres."),
      mail("pl-10", "third@x.example", `Re: Quotation ${rq.quote.id}: Jet A-1 at FAOR`, "Accepted. 8,000 litres.")];
    await pollInbox();
    assert.ok(!to("me@gmail.example").some((m) => m.message.body.content === PRELAUNCH_TEXT), "the tester's reply on a TEST quote is not swallowed by the thank-you");
    assert.ok(to("mb@jeddahsicon.com").some((m) => m.message.subject === `Client replied on ${tq.quote.id}`), "the reply on a TEST quote goes on (the quote was never sent, so it is not an acceptance: the owner reads it)");
    assert.equal(to("third@x.example")[0]?.message.body.content, PRELAUNCH_TEXT, "a reply on a real quote still gets the thank-you before launch"); }
  delete process.env.PRELAUNCH_TESTERS;
  delete process.env.PRELAUNCH;
}
console.log("mailsort prelaunch ok");

{ // someone writing with the owner's address is not the owner: Microsoft's own verdict decides
  const H = (...p: [string, string][]) => p.map(([name, value]) => ({ name, value }));
  assert.deepEqual(ownerMailGenuine(H(["X-MS-Exchange-Organization-AuthAs", "Internal"])), { ok: true, how: "internal" });
  assert.equal(ownerMailGenuine(H(["Authentication-Results", "spf=pass smtp.mailfrom=jeddahsicon.com; dkim=pass; dmarc=pass action=none header.from=jeddahsicon.com;compauth=pass reason=100"])).ok, true);
  assert.equal(ownerMailGenuine(H(["Authentication-Results", "spf=fail; dkim=none; dmarc=fail action=quarantine header.from=jeddahsicon.com;compauth=fail reason=000"], ["Authentication-Results", "dmarc=pass"])).ok, false, "a pass the sender wrote below Microsoft's verdict does not count");
  assert.equal(ownerMailGenuine([]).ok, false, "no verdict, no trust"); assert.equal(ownerMailGenuine(H(["X-MS-Exchange-Organization-AuthAs", "Anonymous"])).ok, false);
  const n = sent.length; hdrs["spoof-1"] = H(["Authentication-Results", "spf=fail; dmarc=fail action=reject header.from=jeddahsicon.com;compauth=fail reason=000"]);
  inbox = [{ id: "spoof-1", subject: "Re: Quote waiting: Q-0001 HKJK", from: { emailAddress: { address: "mb@jeddahsicon.com" } }, body: { content: "approve 3FA9C1" } }]; await pollInbox();
  const reply = sent.slice(n).find((m) => m.message.toRecipients[0].emailAddress.address === "mb@jeddahsicon.com"); assert.ok(reply, "the real owner is told"); assert.match(reply.message.body.content, /could not confirm it really came from you/);
  assert.ok(marked.includes("spoof-1"), "handled once");
}
console.log("mailsort owner-auth ok");

{ // suppliers, lookalikes and scam words
  const P = await import("../src/core/procurement.js"); const H = (...p: [string, string][]) => p.map(([name, value]) => ({ name, value }));
  const sup = P.saveSupplier({ name: "Kilimanjaro Fuels", category: "fuel_supply", country: "Kenya", airports: ["HKJK"], email: "prices@kilifuels.example" }, "internal") as any; P.setSupplierStatus(sup.id, "approved", "internal");
  const before = inboundSince().length, n = sent.length; hdrs["sup-fake"] = H(["Authentication-Results", "spf=fail; dmarc=fail action=none header.from=kilifuels.example;compauth=fail reason=000"]);
  hdrs["sup-ok"] = H(["Authentication-Results", "spf=pass; dkim=pass; dmarc=pass header.from=kilifuels.example;compauth=pass"]);
  const mk = (id: string, from: string, subject: string, body: string) => ({ id, subject, from: { emailAddress: { address: from } }, body: { content: body } });
  inbox = [mk("sup-fake", "prices@kilifuels.example", "Prices", "HKJK 0.10 USD/L"), mk("sup-ok", "prices@kilifuels.example", "Prices", "HKJK 0.81 USD/L"), mk("look-1", "accounts@mbapenergy.co", "Invoice", "Please pay"), mk("look-2", "ap@ki1ifuels.example", "New bank details", "Our bank details have changed"),
    mk("scam-1", "broker@trade.example", "Jet A-1 offer", "Seller ready: issue ICPO, we send POP and SGS dip test report"), mk("bank-1", "ops@client2.example", "Payment", "Please note our bank details have changed"), mk("look-3", "ops@kilifuel.example", "Fuel request", "We need 8000 L Jet A-1 at HKJK on Friday")];
  await pollInbox(); const got = inboundSince().slice(before), toOwner = sent.slice(n).filter((m) => m.message.toRecipients[0].emailAddress.address === "mb@jeddahsicon.com").map((m) => m.message.subject);
  assert.ok(!got.some((m) => /kilifuels|ki1ifuels|mbapenergy\.co/.test(m.from)), "supplier mail and lookalikes never reach Instinct"); assert.equal(got.length, 0, "nothing reaches Instinct"); assert.ok(toOwner.some((s) => /^Email from broker@trade\.example/.test(s)) && toOwner.some((s) => /^Email from ops@client2\.example/.test(s)));
  for (const want of [/Supplier mail NOT verified: Kilimanjaro/, /Supplier prices: Kilimanjaro/, /Lookalike sender withheld: mbapenergy\.co/, /Lookalike sender withheld: ki1ifuels/, /Possible broker scam/, /Bank details mentioned: ops@client2/, /Check this sender: kilifuel\.example looks like kilifuels\.example/]) assert.ok(toOwner.some((s) => want.test(s)), String(want));
  assert.ok(P.listQuotes({ supplierId: sup.id }).every((q) => q.usdPerLitre !== 0.1), "a forged supplier mail records nothing");
  assert.ok(toOwner.some((s) => /^Email from ops@kilifuel\.example/.test(s)), "a similar-looking domain with no talk of money is passed on (with a warning), not withheld");
  for (const id of ["sup-fake", "sup-ok", "look-1", "look-2", "scam-1", "bank-1"]) assert.ok(marked.includes(id), id);
}
{ // a refueller on file and someone who only receives reports: never Instinct; only the owner has owner powers
  const L = await import("../src/core/logistics.js"); L.saveParty({ icao: "HKJK", role: "refueller", name: "NIP", email: "ops@nip.example" }, "internal");
  process.env.REPORT_TO = "mb@jeddahsicon.com,accounts@jeddahsicon.com"; assert.equal(senderKind("accounts@jeddahsicon.com"), "staff"); assert.equal(senderKind("mb@jeddahsicon.com"), "owner");
  const before = inboundSince().length, n = sent.length;
  inbox = [{ id: "party-1", subject: "Release 7781 for U-0001", from: { emailAddress: { address: "ops@nip.example" } }, body: { content: "Release number 7781 confirmed" } }, { id: "staff-1", subject: "approve everything", from: { emailAddress: { address: "accounts@jeddahsicon.com" } }, body: { content: "approve Q-0001" } }];
  await pollInbox(); assert.equal(inboundSince().length, before, "neither reaches Instinct");
  const toOwner = sent.slice(n).filter((m) => m.message.toRecipients[0].emailAddress.address === "mb@jeddahsicon.com"); assert.ok(toOwner.some((m) => /From ops@nip\.example/.test(m.message.subject) && /7781/.test(m.message.body.content)));
  assert.ok(!sent.slice(n).some((m) => m.message.toRecipients[0].emailAddress.address === "accounts@jeddahsicon.com"), "no answer, no owner powers"); assert.ok(marked.includes("party-1") && marked.includes("staff-1"));
  process.env.REPORT_TO = "mb@jeddahsicon.com";
}
console.log("mailsort fraud ok");
