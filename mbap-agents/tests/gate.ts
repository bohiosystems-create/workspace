// The single outgoing gate, the single price lookup and the single clock.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-gate-"));
Object.assign(process.env, { REPORT_TO: "owner@mbap.example", OWNER_MAILBOX: "owner@mbap.example", QUOTE_MAILBOX: "rfq@mbapenergy.com", OWNER_WHATSAPP: "+971500000001", AGENT_MAILBOXES: "procurement=procurement@mbap.example" });
for (const k of ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MAIL_SENDER", "PRELAUNCH", "WHATSAPP_TOKEN", "WHATSAPP_PHONE_ID", "MAIL_DRY_RUN"]) delete process.env[k];
const G = await import("../src/core/outgate.js");
const { sendMail } = await import("../src/core/mail.js");
const { sendWhatsAppText } = await import("../src/core/whatsapp.js");
const P = await import("../src/core/procurement.js");
const Q = await import("../src/core/quoting.js");
const DP = await import("../src/core/dailyPrice.js");
const CL = await import("../src/core/clock.js");
const { getSettings } = await import("../src/core/settings.js");
const D = process.env.MBAP_DATA_DIR!, S = getSettings();
const outbox = () => { try { return readFileSync(join(D, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
const NOW = new Date("2026-12-15T10:00:00Z");

// ---------------------------------------------------------------- the gate
S.quotes.enabled = true; S.marketing.airports = [{ icao: "HKJK", city: "Nairobi" }];
const real = Q.draftQuote({ airport: "HKJK", litres: 5000, company: "Real Air" }, { channel: "email", email: "ops@realair.example", subject: "r" } as any, NOW) as any;
const test = Q.draftQuote({ airport: "HKJK", litres: 5000, company: "TEST" }, { channel: "email", email: "me@gmail.example", subject: "t" } as any, NOW) as any;
process.env.PRELAUNCH = "1";
const mail = (to: string, gate: any) => sendMail({ to, subject: "s", body: "b", kind: "care", ref: "r", gate });
// TEST MODE: nothing to anyone but us and the owner's own addresses, whatever the message or the quote
await assert.rejects(mail("ops@realair.example", { audience: "client", quoteId: real.quote.id }), /HELD: test mode/, "nothing goes to a real client");
await assert.rejects(mail("ops@realair.example", { audience: "owner" }), /HELD: test mode/, "calling client mail 'owner' does not get it through");
await assert.rejects(mail("ops@realair.example", { audience: "client", prelaunchThanks: true }), /HELD: test mode/, "not even the thank-you note");
await assert.rejects(mail("ops@realair.example", { audience: "client", quoteId: test.quote.id }), /HELD: test mode/, "a TEST quote does not open the door to an outside address");
for (const a of ["matteo.bevilacqua1704@gmail.com", "MatteoBvilacqua@gmail.com", "mb@jeddahsicon.com"]) { await mail(a, { audience: "client", quoteId: real.quote.id }); assert.equal(outbox().at(-1).to, a, `${a} gets test mail with no TEST marker and no list`); }
await mail("matteobvilacqua@gmail.com", { audience: "supplier", quoteId: real.quote.id }); assert.equal(outbox().at(-1).to, "matteobvilacqua@gmail.com", "the owner's Gmail plays the supplier");
process.env.TEST_ADDRESSES = "extra@gmail.example"; await mail("extra@gmail.example", { audience: "client" }); delete process.env.TEST_ADDRESSES;
await mail("owner@mbap.example", { audience: "owner" }); await mail("rfq@mbapenergy.com", { audience: "owner" });
await assert.rejects(mail("sales@supplier.example", { audience: "supplier", quoteId: real.quote.id }), /HELD: test mode/);
await assert.rejects(mail("sales@supplier.example", { audience: "supplier" }), /HELD: test mode/, "not even the owner's own procurement mail");
delete process.env.PRELAUNCH;
await assert.rejects(mail("sales@supplier.example", { audience: "supplier", quoteId: test.quote.id }), /HELD: TEST quote/, "a TEST quote never reaches a real supplier");
await mail("ops@realair.example", { audience: "client", quoteId: real.quote.id }); assert.equal(outbox().at(-1).to, "ops@realair.example", "after launch: it goes");
await assert.rejects(sendMail({ to: "x@y.example", subject: "s", body: "b", kind: "care", ref: "r" } as any), /HELD: no audience given/, "nothing goes without saying who it is for");
// WhatsApp: with real email connected and WhatsApp not, a client message is refused instead of being written to a file and reported as sent
Object.assign(process.env, { MS_TENANT_ID: "t", MS_CLIENT_ID: "c", MS_CLIENT_SECRET: "s", MAIL_SENDER: "rfq@mbapenergy.com" });
await assert.rejects(sendWhatsAppText("+254700000000", "hi", { audience: "client", quoteId: real.quote.id }), /HELD: WhatsApp is not connected/);
assert.equal(G.channelReady("whatsapp"), false); assert.equal(G.channelReady("email"), true);
for (const k of ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MAIL_SENDER"]) delete process.env[k];
// the owner desk switched off: its replies stop on every channel
S.agents["owner-desk"].enabled = false;
await assert.rejects(sendWhatsAppText("+971500000001", "hi", { audience: "owner", ownerDesk: true }), /owner desk is switched off/);
await sendWhatsAppText("+971500000001", "alert", { audience: "owner" }); // alerts from code still reach the owner
{ const { handleWhatsApp } = await import("../src/core/inbound.js"); let ran = 0;
  await handleWhatsApp("+971500000001", "what is waiting?", "wa-off-1", { run: (async () => { ran++; return { text: "x" }; }) as any });
  assert.equal(ran, 0, "the owner desk does not run when it is switched off"); }
S.agents["owner-desk"].enabled = true;
console.log("gate ok");

// ---------------------------------------------------------------- one price lookup
const sup = P.saveSupplier({ name: "Kili Fuels", category: "fuel_supply", country: "Kenya", airports: ["HKJK"], email: "p@kili.example" }, "internal", NOW) as any; P.setSupplierStatus(sup.id, "approved", "internal");
const dep = P.saveSupplier({ name: "Depot Co", category: "depot_into_plane", country: "Kenya", airports: ["HKJK"], email: "d@depot.example" }, "internal", NOW) as any; P.setSupplierStatus(dep.id, "approved", "internal");
assert.deepEqual(P.saveSupplier({ name: "No Airports", category: "fuel_supply", country: "Kenya", email: "n@none.example" }, "internal", NOW), { ok: false, error: "list the airports (ICAO codes, e.g. HKJK) this supplier serves: its prices count only there" });
await P.recordQuote({ supplierId: sup.id, item: "fuel", airport: "HKJK", value: 0.88, unit: "USD/L", receivedDate: "2026-12-15", source: "email" }, "internal", NOW);
await P.recordQuote({ supplierId: dep.id, item: "depot", value: 0.03, unit: "USD/L", receivedDate: "2026-12-15", source: "email" }, "internal", NOW);
assert.equal(DP.currentSheet()?.rows.find((r) => r.icao === "HKJK")?.costUsdPerL, 0.91, "the sheet is recomputed as soon as an owner-entered price is recorded");
const pend = await P.recordQuote({ supplierId: sup.id, item: "fuel", airport: "HKJK", value: 0.95, unit: "USD/L", receivedDate: "2026-12-15", source: "email", needsApproval: true }, "system", NOW) as any;
const card = P.pendingPrices().find((x) => x.id === pend.id)!;
assert.equal(card.current, 0.88, "the approval card shows the price actually used (the sheet's fuel cost), not the contract or the company model");
assert.equal(P.costInUse("fuel", "HKJK", NOW)!.usd, 0.88); assert.equal(DP.priceFor("HKJK", NOW)!.costUsdPerL, 0.91);
assert.match(await P.decidePrice(pend.id, true, "internal", NOW), /approved/);
assert.equal(DP.priceFor("HKJK", NOW)!.costUsdPerL, 0.98, "approving a price updates the sheet at once (by email or WhatsApp too, not only in tellus)");
P.setSupplierStatus(sup.id, "blocked", "internal"); await new Promise((r) => setTimeout(r, 30));
assert.notEqual(DP.priceFor("HKJK", NOW)!.basis.includes(sup.id), true); assert.ok(!/quote/.test(DP.priceFor("HKJK", NOW)!.basis.split(";")[0]), "a blocked supplier's price leaves the sheet at once");
P.setSupplierStatus(sup.id, "approved", "internal"); await new Promise((r) => setTimeout(r, 30));
// an airport with no cost: no price passes the floor unless the owner priced it by hand
const lagos = Q.draftQuote({ airport: "DNMM", litres: 5000 }, { channel: "email", email: "l@air.example", subject: "x" } as any, NOW) as any;
assert.ok(Q.verifyQuote({ ...Q.getQuote(lagos.quote.id)!, priceUsdPerL: 0.5 }, NOW).some((c) => !c.ok && /no cost is known/.test(c.detail)), "never checked against a built-in generic cost");
console.log("price lookup ok");

// ---------------------------------------------------------------- one clock
assert.equal(CL.parseUtc("2026-12-20 14:30"), Date.parse("2026-12-20T14:30:00Z")); assert.equal(CL.parseUtc("20 Dec 2026 14:30"), Date.parse("2026-12-20T14:30:00Z"));
assert.equal(CL.parseUtc("2026-12-20T14:30+03:00"), Date.parse("2026-12-20T11:30:00Z")); assert.equal(CL.parseUtc("2026-12-20T14:30Z"), Date.parse("2026-12-20T14:30:00Z")); assert.ok(Number.isNaN(CL.parseUtc("soon")));
assert.equal(CL.dubaiDay(new Date("2026-12-21T22:30:00Z")), "2026-12-22"); assert.equal(CL.utcDay(new Date("2026-12-21T22:30:00Z")), "2026-12-21"); assert.equal(CL.dubaiHour(new Date("2026-12-21T22:30:00Z")), 2);
{ // a daily supplier whose price arrives at 02:30 Dubai is on time for that Dubai day (its record says the 21st, UTC)
  const C = await import("../src/core/supplierCadence.js"); C.setCadence(dep.id, { every: "daily" }, "owner");
  await P.recordQuote({ supplierId: dep.id, item: "depot", airport: "HKJK", value: 0.031, unit: "USD/L", receivedDate: "2026-12-21", source: "email" }, "internal", new Date("2026-12-21T22:30:00Z"));
  assert.equal(C.supplierStatusList(new Date("2026-12-23T06:00:00Z")).find((x) => x.id === dep.id)!.lateSince, undefined, "due the 22nd (Dubai), arrived the 22nd 02:30 Dubai: not late");
}
{ // a client quotation expires at 23:59 UTC on its last day, wherever the airport is
  const q = Q.getQuote(real.quote.id)!; assert.match(Q.renderQuote(q, NOW).body + JSON.stringify((Q as any).pdfInput?.(q, NOW) ?? {}), /23:59 UTC/);
}
// Excel price lists are read
{ const { attachmentText } = await import("../src/core/proof.js"); const t = await attachmentText("prices.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", readFileSync(new URL("./fixtures/prices.xlsx", import.meta.url)));
  assert.match(t!, /HKJK\t0\.8421\t2026-12-31/); assert.equal(await attachmentText("x.xlsx", "", Buffer.from("not a zip")), null); }
console.log("clock ok");

// ---------------------------------------------------------------- a sourcing case with no offer is not left open forever
{ const SO = await import("../src/core/sourcing.js"); process.env.PRELAUNCH = "1";
  const t = Q.draftQuote({ airport: "FZAA", litres: 5000, company: "Real Air 2" }, { channel: "email", email: "ops@real2.example", subject: "t" } as any, NOW) as any; await SO.openCase(Q.getQuote(t.quote.id)!, NOW, (async () => ({ text: "" })) as any);
  const c = SO.cases(true).find((x) => x.quoteId === t.quote.id)!;
  for (let i = 0; i < 7; i++) assert.match(await SO.sendEnquiry(c.id, { name: `Sup ${i}`, email: `s${i}@sup${i}.example` }, NOW), /^TEST: enquiry/, "test-only enquiries do not use up the limit of 5");
  const n = outbox().length; assert.deepEqual((await SO.sweepSourcing(new Date(NOW.getTime() + 23 * 36e5))).filter((x) => /keep looking/.test(x)), []);
  assert.ok((await SO.sweepSourcing(new Date(NOW.getTime() + 25 * 36e5))).some((x) => /keep looking or close/.test(x)), "after 24 hours without an offer the owner is asked");
  assert.ok(!outbox().slice(n).some((m) => m.to === "owner@mbap.example" && /No supplier offer yet/.test(m.subject)), "a chase: WhatsApp only, never by email");
  assert.ok(!outbox().slice(n).some((m) => m.to === "ops@real2.example"), "before launch the client gets no 'still working' note");
  assert.match(await SO.keepOrClose(c.id, true, new Date(NOW.getTime() + 26 * 36e5)), /still looking/);
  assert.deepEqual((await SO.sweepSourcing(new Date(NOW.getTime() + 40 * 36e5))).filter((x) => /keep looking/.test(x)), [], "kept: not asked again for another 24 hours");
  assert.match(await SO.keepOrClose(c.id, false, new Date(NOW.getTime() + 41 * 36e5)), /closed/); assert.equal(SO.getCase(c.id)!.status, "closed");
  delete process.env.PRELAUNCH; }
console.log("sourcing close ok");
