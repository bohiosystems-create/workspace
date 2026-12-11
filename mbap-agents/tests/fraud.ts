// Supplier price schedules and next-day chases, supplier price emails read by the server, and the fraud checks.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-fraud-"));
Object.assign(process.env, { REPORT_TO: "owner@mbap.example", QUOTE_MAILBOX: "rfq@mbapenergy.com", AGENT_MAILBOXES: "procurement=procurement@mbap.example" });
for (const k of ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MAIL_SENDER", "PRELAUNCH"]) delete process.env[k];
const P = await import("../src/core/procurement.js");
const C = await import("../src/core/supplierCadence.js");
const SI = await import("../src/core/supplierInbox.js");
const F = await import("../src/core/fraudGuard.js");
const { getSettings } = await import("../src/core/settings.js");
const D = process.env.MBAP_DATA_DIR!;
const outbox = () => { try { return readFileSync(join(D, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };

// ---------------------------------------------------------------- schedules
const T0 = new Date("2026-12-14T06:00:00Z"); // Monday 10:00 Dubai
const A = P.saveSupplier({ name: "Kilimanjaro Fuels", category: "fuel_supply", country: "Kenya", airports: ["HKJK"], email: "prices@kilifuels.example" }, "internal", T0) as any;
const M = P.saveSupplier({ name: "Monthly Petroleum", category: "fuel_supply", country: "Kenya", airports: ["HKJK"], email: "desk@monthlypet.example" }, "internal", T0) as any;
const X = P.saveSupplier({ name: "Prospect Oil", category: "fuel_supply", country: "Kenya", airports: ["HKJK"], email: "x@prospect.example" }, "internal", T0) as any;
P.setSupplierStatus(A.id, "approved", "internal"); P.setSupplierStatus(M.id, "approved", "internal");
assert.match(C.setCadence(A.id, { every: "weekly" } as any, "owner"), /weekday/); assert.match(C.setCadence(M.id, { every: "monthly", dayOfMonth: 31 }, "owner"), /1 to 28/);
assert.equal(C.setCadence(A.id, { every: "daily" }, "owner"), "saved"); assert.equal(C.setCadence(M.id, { every: "monthly", dayOfMonth: 1 }, "owner"), "saved"); assert.equal(C.setCadence(X.id, { every: "daily" }, "owner"), "saved");
assert.equal(C.lastDueBefore({ every: "monthly", dayOfMonth: 1 }, "2026-12-14"), "2026-12-01"); assert.equal(C.lastDueBefore({ every: "weekly", weekday: 1 }, "2026-12-14"), "2026-12-07"); assert.equal(C.lastDueBefore({ every: "weekdays" }, "2026-12-14"), "2026-12-11", "Monday: the last working day was Friday");
assert.equal(C.nextDueFrom({ every: "monthly", dayOfMonth: 1 }, "2026-12-14"), "2027-01-01");
await P.recordQuote({ supplierId: M.id, item: "fuel", airport: "HKJK", value: 0.85, unit: "USD/L", receivedDate: "2026-12-01", source: "email" }, "internal", T0);
const st = C.supplierStatusList(T0); const a = st.find((x) => x.id === A.id)!, m = st.find((x) => x.id === M.id)!;
assert.equal(a.lateSince, "2026-12-13", "daily supplier with no price: late since yesterday"); assert.equal(m.lateSince, undefined, "monthly supplier sent on the 1st: not late"); assert.equal(m.schedule, "monthly on day 1");
assert.deepEqual(await C.chaseLatePrices(T0), [], "chasing is off until the owner switches it on");
getSettings().pricing.chaseLate = true; assert.equal(getSettings().procurement.autoSend, false, "the chase goes even though other supplier mail waits for approval");
assert.deepEqual(await C.chaseLatePrices(new Date("2026-12-14T02:00:00Z")), [], "not before 08:00 Dubai");
const n0 = outbox().length; const ch = await C.chaseLatePrices(T0); assert.equal(ch.length, 1, "only the late, cleared supplier: never the prospect"); assert.match(ch[0], /Kilimanjaro Fuels: prices due 2026-12-13/);
const sent = outbox().slice(n0); assert.ok(sent.some((x) => x.to === "prices@kilifuels.example" && /2026-12-13/.test(x.subject))); assert.ok(sent.every((x) => x.to !== "x@prospect.example"));
assert.ok(!sent.some((x) => x.to === "owner@mbap.example" && /Supplier prices late/.test(x.subject)), "the owner is chased on WhatsApp only, never by email");
assert.deepEqual(await C.chaseLatePrices(new Date("2026-12-14T10:00:00Z")), [], "one chase per due day");

// ---------------------------------------------------------------- a supplier's price email, read by the server
assert.equal(SI.supplierByEmail("PRICES@kilifuels.example")!.id, A.id); assert.equal(SI.supplierByEmail("prices@kilifuels.example.evil"), undefined);
const reader = (json: any) => (async () => ({ text: JSON.stringify(json) })) as any;
const r1 = await SI.handleSupplierMail(SI.supplierByEmail("prices@kilifuels.example")!, "Prices 14 Dec", "Good morning, Jet A-1 HKJK 0.8123 USD/L valid until 2026-12-20. Also FAOR 0.70.", reader({ prices: [{ airport: "HKJK", item: "fuel", value: "0.8123", unit: "USD/L", validUntil: "2026-12-20" }, { airport: "FAOR", value: "0.70", unit: "USD/L" }, { airport: "HKJK", value: "0.10", unit: "USD/L" }] }), T0);
assert.match(r1, /HKJK fuel: 0.8123 USD\/L waiting for your approval/); assert.match(r1, /FAOR is not one Kilimanjaro Fuels serves/); assert.match(r1, /not in the mail \(0.10\)/, "a figure the reader made up is never recorded");
assert.equal(C.supplierStatusList(T0).find((x) => x.id === A.id)!.lateSince, undefined, "the price arrived: no longer late");
{ // every new supplier price waits for the owner
  const DP = await import("../src/core/dailyPrice.js"); getSettings().marketing.airports = [{ icao: "HKJK", city: "Nairobi" }] as any;
  const pend = P.pendingPrices(); assert.equal(pend.length, 1); assert.equal(pend[0].usdPerLitre, 0.8123); assert.equal(typeof pend[0].current, "number"); assert.match(pend[0].evidence!, /HKJK 0.8123 USD\/L/);
  assert.ok(!DP.computeDailyPrices(T0).rows.some((r) => r.costUsdPerL < 0.85), "a price waiting for approval is never used");
  assert.match(await P.decidePrice(pend[0].id, true, "system"), /REFUSED/); assert.match(await P.decidePrice(pend[0].id, true, "internal", T0), /approved/); assert.equal(P.pendingPrices().length, 0);
  assert.ok(DP.computeDailyPrices(T0).rows.some((r) => Math.abs(r.costUsdPerL - 0.8123) < 0.01 || r.costUsdPerL < 0.85), "approved: now used");
  await SI.handleSupplierMail(SI.supplierByEmail("prices@kilifuels.example")!, "Prices", "HKJK 0.95 USD/L", reader({ prices: [{ airport: "HKJK", value: "0.95", unit: "USD/L" }] }), new Date(T0.getTime() + 864e5));
  const p2 = P.pendingPrices()[0]; assert.match(await P.decidePrice(p2.id, false, "internal"), /declined/); assert.equal(P.listQuotes({}).find((q) => q.id === p2.id)!.status, "declined"); assert.match(await P.decidePrice(p2.id, true, "internal"), /REFUSED/, "decided once");
  { const old = await P.recordQuote({ supplierId: A.id, item: "fuel", airport: "HKJK", value: 0.7, unit: "USD/L", receivedDate: "2026-12-10", source: "email", needsApproval: true }, "system", T0) as any; assert.match(await P.decidePrice(old.id, true, "internal", T0), /newer price .* is already in use/);
    const exp = await P.recordQuote({ supplierId: M.id, item: "fuel", airport: "HKJK", value: 0.84, unit: "USD/L", receivedDate: "2026-12-05", validUntil: "2026-12-06", source: "email", needsApproval: true }, "system", T0) as any; assert.match(await P.decidePrice(exp.id, true, "internal", T0), /expired/);
    await P.decidePrice(old.id, false, "internal"); await P.decidePrice(exp.id, false, "internal"); }
}
assert.match(await SI.handleSupplierMail(P.getSupplier(X.id)!, "p", "HKJK 0.80", reader({ prices: [{ airport: "HKJK", value: "0.80" }] }), T0), /not a cleared supplier/);

// ---------------------------------------------------------------- fraud checks
const known = new Set(["mbapenergy.com", "kilifuels.example", "jeddahsicon.com"]);
for (const [addr, imit] of [["ceo@mbapenergy.co", "mbapenergy.com"], ["a@rnbapenergy.com", "mbapenergy.com"], ["a@mbap-energy.com", "mbapenergy.com"], ["a@mbapenergv.com", "mbapenergy.com"], ["a@mbapenergy-payments.com", "mbapenergy.com"], ["x@ki1ifuels.example", "kilifuels.example"], ["mb@jeddahsicon.co", "jeddahsicon.com"]]) assert.equal(F.lookalikeOf(addr, known), imit, addr);
for (const addr of ["rfq@mbapenergy.com", "ops@charter.example", "someone@gmail.com", "a@energy.com"]) assert.equal(F.lookalikeOf(addr, known), null, addr);
assert.ok(F.bankChangeWords("Please note our bank details have changed, kindly pay to this account")); assert.ok(F.bankChangeWords("We have a new IBAN for payments")); assert.ok(!F.bankChangeWords("Please send your bank details for the invoice"));
assert.ok(F.looksLikeBrokerScam("Seller ready, issue ICPO and we send POP, SGS dip test at Rotterdam")); assert.ok(!F.looksLikeBrokerScam("Need 5000 litres of Jet A-1 at HKJK on Friday"));
assert.ok(F.releaseWords("Attached the fuel release for 5Y-ABC")); assert.ok(!F.releaseWords("Please release the quotation"));
{ // before launch: late-price reminders are recorded, never sent
  process.env.PRELAUNCH = "1"; const S2 = P.saveSupplier({ name: "Weekly Jet", category: "fuel_supply", country: "Kenya", airports: ["HKJK"], email: "w@weekly.example" }, "internal", T0) as any; P.setSupplierStatus(S2.id, "approved", "internal"); C.setCadence(S2.id, { every: "daily" }, "owner");
  const n = outbox().length, r = await C.chaseLatePrices(new Date("2026-12-20T06:00:00Z")); assert.ok(r.some((l) => /Weekly Jet.*NOT sent \(before launch\)/.test(l))); assert.ok(!outbox().slice(n).some((m) => m.to === "w@weekly.example"), "no real supplier is written to before launch"); delete process.env.PRELAUNCH;
}
{ // sourcing: Instinct's candidates; a test quote records "would have been sent"
  const Q = await import("../src/core/quoting.js"), SO = await import("../src/core/sourcing.js"); getSettings().quotes.enabled = true;
  const t = Q.draftQuote({ airport: "FZAA", litres: 5000, company: "TEST" }, { channel: "email", email: "me@test.example", subject: "t" } as any) as any; await SO.openCase(Q.getQuote(t.quote.id)!, T0, (async () => ({ text: "" })) as any);
  const cs = SO.sourcingForInstinct(); const c = cs.find((x) => x.airport === "FZAA")!; assert.ok(c && !("quoteId" in c) && !JSON.stringify(cs).includes("me@test"), "Instinct sees the airport, never the client");
  const n = outbox().length, r = await SO.sendEnquiry(c.caseId, { name: "Kin Fuel", email: "sales@kinfuel.example", sourceUrl: "https://kinfuel.example", foundBy: "instinct" }, T0);
  assert.match(r, /^TEST: enquiry .* NOT sent/); assert.match(r, /Jet A-1 enquiry/); assert.equal(outbox().length, n, "nothing leaves"); assert.equal(SO.sourcingView().find((x) => x.id === c.caseId)!.outreaches[0].testOnly, true);
  assert.match(await SO.sendEnquiry(c.caseId, { name: "Fake", email: "a@mbapenergy.co" }, T0), /REFUSED: .*imitates/);
  // a real quote: the enquiry goes, the supplier's reply becomes an offer waiting for the owner
  const rq = Q.draftQuote({ airport: "FZAA", litres: 6000, company: "Real Air" }, { channel: "email", email: "ops@realair.example", subject: "r" } as any) as any; await SO.openCase(Q.getQuote(rq.quote.id)!, T0, (async () => ({ text: "" })) as any);
  const rc = SO.sourcingForInstinct().find((x) => x.airport === "FZAA" && x.caseId !== c.caseId)!; assert.match(await SO.sendEnquiry(rc.caseId, { name: "Kin Fuel", email: "sales@kinfuel.example", sourceUrl: "https://kinfuel.example" }, T0), /sent to Kin Fuel/);
  const sup = SI.supplierByEmail("sales@kinfuel.example")!; assert.equal(sup.status, "prospect");
  const rr = await SI.handleSupplierMail(sup, "Re: Jet A-1 enquiry", "Dear sir, our into-plane price at FZAA is 1.02 USD/L, valid until 2026-12-30. Payment in advance.", reader({ prices: [{ airport: "FZAA", item: "all_in", value: "1.02", unit: "USD/L", validUntil: "2026-12-30" }] }), T0);
  assert.match(rr, /sourcing reply/); const off = SO.pendingOffers().find((o) => o.email === "sales@kinfuel.example")!; assert.equal(off.priceUsdPerL, 1.02); assert.equal(off.validUntil, "2026-12-30");
}
console.log("fraud ok");
{ // a price emailed between 00:00 and 04:00 Dubai (still the previous day in UTC) is recorded, dated in UTC
  const late = new Date("2026-12-21T22:30:00Z"); // 02:30 on the 22nd in Dubai
  const r = await SI.handleSupplierMail(SI.supplierByEmail("prices@kilifuels.example")!, "Night prices", "HKJK 0.8333 USD/L valid until 2026-12-31", reader({ prices: [{ airport: "HKJK", value: "0.8333", unit: "USD/L", validUntil: "2026-12-31" }] }), late);
  assert.doesNotMatch(r, /future/); assert.match(r, /0.8333 USD\/L (now in use|waiting for your approval)/);
  assert.equal(P.listQuotes().find((q) => q.usdPerLitre === 0.8333)?.receivedDate, "2026-12-21", "received date is the UTC date");
}
console.log("midnight supplier price ok");
