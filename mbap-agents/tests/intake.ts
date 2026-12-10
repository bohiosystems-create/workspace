// The quote mailbox handled by the server itself (no Instinct hop): replies about a quote, acceptance held for the owner, one-tap YES,
// safe auto-confirm (off by default), and the refueller's slot and delivery ticket filled in on the job.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-intake-"));
Object.assign(process.env, { REPORT_TO: "owner@mbap.example", OWNER_MAILBOX: "owner@mbap.example", AGENT_MAILBOXES: "logistics=logistics@mbap.example,sdr-ae=sales@mbap.example", OWNER_WHATSAPP: "+971500000001" });
for (const k of ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MAIL_SENDER", "WHATSAPP_TOKEN", "PRELAUNCH", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY"]) delete process.env[k];
const L = await import("../src/core/logistics.js");
const Q = await import("../src/core/quoting.js");
const DP = await import("../src/core/dailyPrice.js");
const DI = await import("../src/core/directIntake.js");
const PU = await import("../src/core/partyUpdates.js");
const IG = await import("../src/core/instinctGuard.js");
const { getSettings } = await import("../src/core/settings.js");

const NOW = new Date("2026-12-15T10:00:00Z"), S = getSettings();
const outbox = () => { try { return readFileSync(join(process.env.MBAP_DATA_DIR!, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };

// ---------------------------------------------------------------- the AI judge (scripted here) labels the message; code checks it
const RJ = await import("../src/core/replyJudge.js"); let judgeCalls = 0;
const scripted = (fn: (kind: string, msg: string) => any) => (async (_d: any, sess: any, prompt: string) => { judgeCalls++; return { text: "Here you go: " + JSON.stringify(fn(sess.id.split(":")[1], prompt)) }; }) as any;
// the scripted AI: "reply" readings, refueller readings, the owner's WhatsApp decisions
const reading = (m: string) => { const msg = m.split("<message>")[1] ?? m;
  return { intent: /new quote|another uplift|instead at/i.test(msg) ? "new_request" : /Accepted|confirm the order/i.test(msg) && !/\?/.test(msg) ? "accept" : /\?/.test(msg) ? "question" : /ETA|Route|Crew/.test(msg) ? "details" : "other", asksQuestion: /\?/.test(msg), wantsChange: /cheaper/i.test(msg), sure: !/maybe/i.test(msg),
    details: { registration: /5Y-[A-Z]{3}/.exec(msg)?.[0] ?? null, aircraftType: /G650/.test(msg) ? "G650" : null, eta: /ETA:? ?(2026-12-\d\d \d\d:\d\d)/.exec(msg)?.[1] ?? (/invented eta/.test(msg) ? "2026-12-22 07:15" : null), etaZone: /local/.test(msg) ? "local" : "utc", litres: /made-up/.test(msg) ? 7777 : Number(/([\d,]+) litres/.exec(msg)?.[1]?.replace(/,/g, "")) || null,
      etd: /ETD:? ?(2026-12-\d\d \d\d:\d\d)/.exec(msg)?.[1] ?? null, etdZone: "utc", itinerary: /Route: (.+)/.exec(msg)?.[1]?.trim() ?? null, operatorName: /Operator: (.+)/.exec(msg)?.[1]?.trim() ?? null, crewName: /Crew: ([^,\n]+)/.exec(msg)?.[1]?.trim() ?? null, crewPhone: /(\+\d{9,})/.exec(msg)?.[1] ?? null } }; }; // the AI reads every detail; code checks each one is written in the message
const owner = (m: string) => { const msg = (m.split("<message>")[1] ?? "").toLowerCase(), id = /q-\d{4}/.exec(msg)?.[0]?.toUpperCase() ?? null; return /^\s*(ok|thanks|noted)\b/.test(msg) ? { decision: "none", quoteId: null, sure: true } : /\b(yes|go ahead|confirm)\b/.test(msg) ? { decision: "confirm", quoteId: id, sure: true } : /\b(no|refuse)\b/.test(msg) ? { decision: "refuse", quoteId: id, sure: true } : { decision: "none", quoteId: null, sure: false }; };
const party = (m: string) => ({ slotConfirmed: /slot confirmed/i.test(m), slot: /slot confirmed (\d+ \w+ [\d:]+Z)/i.exec(m)?.[1] ?? (/invent/.test(m) ? "21 Dec 09:00Z" : null), fuelDelivered: /delivered/i.test(m) && !/planned/i.test(m), litresDelivered: /made-up/.test(m) ? 7777 : Number(/([\d,]+) L\b/.exec(m)?.[1]?.replace(/,/g, "")) || null, sure: true });
RJ.setJudgeRun(scripted((k, m) => (k === "reply" ? reading(m) : k === "owner" ? owner(m) : party(m))));
{ const r = (await RJ.judgeReply("Can this be approved by Friday?", "Q-0001"))!; assert.deepEqual([r.intent, r.asksQuestion], ["question", true]); }
{ const d = DI.checkedDetails({ registration: "5Y-ABC", aircraftType: "G650", eta: "2026-12-20 14:30", etaZone: "utc", litres: 10000, crewPhone: "+254 700 123456" }, "Accepted. 5Y-ABC G650, arriving 20 Dec at 14:30Z, 10,000 litres. Crew +254 700 123456");
  assert.deepEqual([d.registration, d.aircraftType, d.eta, d.quantity, d.crewPhone], ["5Y-ABC", "G650", "2026-12-20 14:30 UTC", 10000, "+254 700 123456"], "every AI value is written in the message"); }
assert.deepEqual(DI.checkedDetails({ registration: "5Y-QQQ", eta: "2026-12-22 07:15", etaZone: "utc", litres: 7777 }, "Accepted, 8,000 litres, ETA 20 Dec 14:30Z"), {}, "values the AI made up are dropped by code");
assert.deepEqual(DI.checkedDetails({ eta: "2026-12-20 14:30", etaZone: "local" }, "ETA 20 Dec 14:30 local"), {}, "a local time is asked again in UTC");
assert.equal(DI.checkedDetails({ litres: 8000 }, "Fuel: Jet A-1\nWe need 8,000 litres").quantity, 8000, "a 'Fuel:' line no longer hides the litres");
{ const d = DI.scanFlightDetails("Accepted.\nAircraft: G650\nRegistration: 5Y-ABC\nETA: 20 Dec 14:30Z\nETD: 2026-12-20 18:00 UTC\nRoute: DXB - NBO - JRO\nQuantity: 10,000 litres\nOperator: Safari Air\nCrew: Capt. J. Doe, +254 700 123456", NOW);
  assert.deepEqual([d.aircraftType, d.registration, d.eta, d.etd, d.itinerary, d.quantity, d.operatorName, d.crewName, d.crewPhone], ["G650", "5Y-ABC", "2026-12-20 14:30 UTC", "2026-12-20 18:00 UTC", "DXB - NBO - JRO", 10000, "Safari Air", "Capt. J. Doe", "+254 700 123456"]); }
assert.equal(DI.scanFlightDetails("ETA: 20 Dec 14:30 local", NOW).eta, undefined, "a local time is asked again in UTC, never guessed");
assert.deepEqual(await RJ.judgeParty("Slot confirmed 20 Dec 14:30Z for 5Y-ABC. Release no 7781."), { slot: "20 Dec 14:30Z", why: "read" }); assert.equal(PU.readRelease("Release no 7781."), "7781");
assert.equal((await RJ.judgeParty("Fuel delivery ticket\nQuantity delivered: 9,950 L\nDensity 0.79")).litres, 9950); assert.equal((await RJ.judgeParty("Delivered: 8,000 L planned, ticket to follow")).litres, undefined, "planned is not delivered");
assert.equal((await RJ.judgeParty("please invent a slot")).slot, undefined, "a slot not written in the message is never used"); assert.equal((await RJ.judgeParty("delivered made-up 9,950 L")).litres, undefined, "litres code cannot find in the text are never used");

// ---------------------------------------------------------------- a quotation the client received
S.marketing.airports = [{ icao: "HKJK", city: "Nairobi" }]; DP.computeDailyPrices(NOW);
Object.assign(S.quotes.template, { legalName: "MBAP FZE", address: "Dubai", email: "sales@mbap.example", signatoryName: "A. Owner", signatoryTitle: "MD", productSpec: "ASTM D1655", deliveryTerms: "Into-plane", paymentTerms: "Prepaid", taxesText: "Excl. taxes" });
const E = { channel: "email" as const, email: "ops@charter.example", subject: "Fuel Nairobi", mailbox: "sales@mbap.example" }, W = { email: "ops@charter.example" }, V = { channel: "email" as const, mailbox: "sales@mbap.example", subject: "Re: Quotation" };
const q1 = (Q.draftQuote({ airport: "HKJK", litres: 10000, company: "Safari Air" }, E, NOW) as any).quote; await Q.approveQuote(q1.id, "internal", NOW);
assert.equal(DI.quoteRefIn(`Re: Quotation ${q1.id}: Jet A-1 at HKJK`, "ok", W)!.id, q1.id); assert.equal(DI.quoteRefIn(`Re: Quotation ${q1.id}`, "", { email: "someone@else.example" }), undefined, "only the sender's own quote");

// a question is not an acceptance: the owner reads it, nothing changes
let n = outbox().length; assert.equal(await DI.handleClientReply(Q.getQuote(q1.id)!, "Can you do it cheaper?", W, V, NOW), "passed_to_owner"); assert.equal(IG.pendingAccept(q1.id), undefined);
assert.ok(outbox().slice(n).some((m) => m.to === "owner@mbap.example" && m.subject === `Client replied on ${q1.id}`));
// the acceptance: held, the owner asked at once, the client told it is being confirmed (and asked for what is missing)
n = outbox().length; assert.equal(await DI.handleClientReply(Q.getQuote(q1.id)!, "Accepted. Registration 5Y-ABC, G650, ETA 2026-12-20 14:30 UTC.", W, V, NOW), "accept_held");
const p = IG.pendingAccept(q1.id)!; assert.deepEqual([p.details.registration, p.details.aircraftType, p.details.eta], ["5Y-ABC", "G650", "2026-12-20 14:30 UTC"], "the AI reads an ETA written in a sentence; code checks it is there");
const out1 = outbox().slice(n); assert.ok(out1.some((m) => m.to === "owner@mbap.example" && /^Confirm acceptance/.test(m.subject) && /To confirm: reply to this email with: confirm [A-F0-9]{6}/.test(m.body) && !/WhatsApp/.test(m.body)), "owner asked at once, by email (WhatsApp is not connected here)");
const note = out1.find((m) => m.to === "ops@charter.example")!; assert.match(note.body, /we have your acceptance of Q-\d{4}/); assert.match(note.body, /ETD \(date, time/); assert.doesNotMatch(note.body, /ETA \(date/); assert.equal(note.from, "sales@mbap.example");
assert.equal(L.listJobs().length, 0, "nothing is recorded before the owner confirms");
// the client sends the rest before the owner answers: kept on the held acceptance
await DI.handleClientReply(Q.getQuote(q1.id)!, "ETA: 2026-12-20 14:30 UTC\nETD: 2026-12-20 18:00 UTC\nRoute: DXB - NBO\nQuantity: 10,000 litres\nOperator: Safari Air\nCrew: J. Doe, +254700123456", W, V, NOW);
assert.deepEqual([IG.pendingAccept(q1.id)!.details.eta, IG.pendingAccept(q1.id)!.details.quantity], ["2026-12-20 14:30 UTC", 10000]);
// one tap: YES from the owner's WhatsApp number; nobody else
assert.equal(await IG.acceptCommand("+254700000000", "YES"), null, "a stranger's YES does nothing");
assert.equal(await IG.acceptCommand("+971500000001", "ok"), null, "ok is not a decision: the owner desk answers"); assert.ok(IG.pendingAccept(q1.id));
assert.match((await IG.acceptCommand("+971 50 000 0001", "YES"))!, /sale confirmed as U-0001 \(coordinating\)/); assert.equal(IG.pendingAccept(q1.id), undefined);
assert.equal(await IG.acceptCommand("+971500000001", "yes"), null, "nothing waiting: a plain yes is for the owner desk");

// ---------------------------------------------------------------- the refueller confirms the slot, then sends the delivery ticket
L.saveParty({ icao: "HKJK", role: "refueller", name: "NIP", email: "ops@nip.example", phone: "+254 711 000000" }, "internal");
assert.equal(PU.partyByPhone("254711000000")!.name, "NIP"); assert.deepEqual(L.airportsWithoutRefueller(), []);
assert.equal(await PU.partyUpdate(PU.partiesByEmail("ops@nip.example"), "Slot confirmed 20 Dec 14:30Z for 5Y-ABC", "email", NOW), true); assert.deepEqual([L.getJob("U-0001")!.status, L.getJob("U-0001")!.confirmedSlot], ["confirmed", "2026-12-20 14:30 UTC"]);
assert.equal(await PU.partyUpdate([PU.partyByPhone("+254711000000")!], "Delivery ticket U-0001: quantity delivered 2,000 L", "WhatsApp", NOW), false, "litres far from the job are not filled in");
assert.equal(await PU.partyUpdate([PU.partyByPhone("+254711000000")!], "Delivery ticket U-0001\nQuantity delivered: 9,950 L", "WhatsApp", NOW), true); assert.deepEqual([L.getJob("U-0001")!.status, L.getJob("U-0001")!.actualLitres], ["fuelled", 9950]);
assert.ok(outbox().some((m) => m.to === "owner@mbap.example" && /^U-0001 updated from NIP/.test(m.subject)), "the owner is told what was filled in");

// ---------------------------------------------------------------- safe acceptances confirm themselves only when switched on
const full = "Accepted.\nAircraft: G650\nRegistration: 5Y-XYZ\nETA: 2026-12-21 09:00 UTC\nETD: 2026-12-21 11:00 UTC\nRoute: NBO - DXB\nQuantity: 8,000 litres\nOperator: Safari Air\nCrew: J. Doe, +254700123456";
const q2 = (Q.draftQuote({ airport: "HKJK", litres: 8000, company: "Safari Air" }, E, NOW) as any).quote; await Q.approveQuote(q2.id, "internal", NOW);
assert.equal(await DI.handleClientReply(Q.getQuote(q2.id)!, full, W, V, NOW), "accept_held", "off by default"); await IG.decideAccept(q2.id, false, NOW);
S.quotes.autoConfirmAccept = true;
const q3 = (Q.draftQuote({ airport: "HKJK", litres: 8000, company: "Safari Air" }, E, NOW) as any).quote; await Q.approveQuote(q3.id, "internal", NOW);
assert.equal(await DI.handleClientReply(Q.getQuote(q3.id)!, full.replace("8,000", "9,000"), W, V, NOW), "accept_held", "above the quoted litres: the owner decides"); await IG.decideAccept(q3.id, false, NOW);
n = outbox().length; assert.equal(await DI.handleClientReply(Q.getQuote(q3.id)!, full, W, V, NOW), "accept_auto");
assert.equal(outbox().slice(n).filter((m) => m.to === "owner@mbap.example" && /^Confirm acceptance/.test(m.subject)).length, 0, "auto-confirmed: one message to the owner, not two");
assert.ok(L.listJobs().some((j) => j.quoteId === q3.id && j.status === "coordinating")); assert.ok(outbox().slice(n).some((m) => m.to === "owner@mbap.example" && m.subject === `Confirmed automatically: ${q3.id}`));
S.quotes.autoConfirmAccept = false;
// an old quote number in a new request: a new quotation, not a reply
{ const before = Q.listQuotes().length; assert.equal(await DI.handleClientReply(Q.getQuote(q2.id)!, "Same as last time but we need a new quote for 6,000 litres at HKJK on 28 December.", W, V, NOW), "new_quote"); assert.equal(Q.listQuotes().length, before + 1); }
// AI down: nothing is decided, the owner reads it
RJ.setJudgeRun((async () => { throw new Error("down"); }) as any); assert.equal(await DI.handleClientReply(Q.getQuote(q2.id)!, "Accepted", W, V, NOW), "passed_to_owner"); assert.equal(IG.pendingAccept(q2.id), undefined);
// tellus chats are saved: an owner conversation survives a restart (memory cleared), a stranger's is never written to disk
{ const SS = await import("../src/core/sessions.js");
  const o = SS.getSession("owner:sdr-ae", { kind: "internal" }); o.history.push({ role: "user", content: "hello" }, { role: "assistant", content: "Hi" }); SS.saveSession(o, { user: "hello", reply: "Hi" });
  const x = SS.getSession("web:1", { kind: "external" }); x.history.push({ role: "user", content: "secret" }); SS.saveSession(x, { user: "secret", reply: "ok" });
  SS.forgetSessionsInMemory();
  assert.deepEqual(SS.getSession("owner:sdr-ae", { kind: "internal" }).history.map((h) => h.content), ["hello", "Hi"], "the owner's conversation comes back after a restart");
  assert.deepEqual(SS.chatLog("owner:sdr-ae").map((l) => l.text), ["hello", "Hi"], "the transcript tellus shows");
  assert.equal(SS.getSession("web:1", { kind: "external" }).history.length, 0, "a stranger's chat is not saved"); assert.deepEqual(SS.chatLog("web:1"), []);
  assert.ok(!readFileSync(join(process.env.MBAP_DATA_DIR!, "chats.json"), "utf8").includes("secret")); }
console.log("intake ok"); process.exit(0);
