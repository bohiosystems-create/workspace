// Supplier volumes (worldwide and per continent) and the supplier recommendation: price weighed against the litres we bring each supplier.
// tellus recommends; only the owner's choice sends a fuel request, and only to the chosen supplier.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-vol-"));
Object.assign(process.env, { REPORT_TO: "owner@mbap.example", AGENT_MAILBOXES: "logistics=logistics@mbap.example" });
for (const k of ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MAIL_SENDER", "WHATSAPP_TOKEN", "PRELAUNCH", "TEST_SUPPLIERS"]) delete process.env[k];
const P = await import("../src/core/procurement.js");
const V = await import("../src/core/supplierVolume.js");
const L = await import("../src/core/logistics.js");
const Q = await import("../src/core/quoting.js");
const DP = await import("../src/core/dailyPrice.js");
const { getSettings } = await import("../src/core/settings.js");
const NOW = new Date("2026-12-15T10:00:00Z"), S = getSettings();
S.marketing.airports = [{ icao: "FAOR", city: "Johannesburg" }, { icao: "HKJK", city: "Nairobi" }];
Object.assign(S.quotes.template, { legalName: "MBAP FZE", address: "Dubai", email: "sales@mbap.example", signatoryName: "A. Owner", signatoryTitle: "MD", productSpec: "ASTM D1655", deliveryTerms: "Into-plane", paymentTerms: "Prepaid", taxesText: "Excl. taxes" });

const mk = (name: string, airports: string[]) => { const r = P.saveSupplier({ name, category: "fuel_supply", country: "ZA", airports, email: `ops@${name.toLowerCase().replace(/\W/g, "")}.example` }, "internal", NOW) as any; const id = r.id as string; P.setSupplierStatus(id, "approved", "internal"); return id; };
const A = mk("Alpha Fuels", ["FAOR"]), B = mk("Bravo Energy", ["FAOR", "HKJK"]);
const price = async (sup: string, v: number) => { const r = await P.recordQuote({ supplierId: sup, item: "all_in", airport: "FAOR", value: v, unit: "USD/L", receivedDate: "2026-12-15", validUntil: "2026-12-31", source: "email", needsApproval: false }, "internal", NOW); assert.ok(r.ok, JSON.stringify(r)); };
await price(A, 0.8); await price(B, 0.803);

// no volume yet: the cheapest wins (Bravo's wider presence alone is not worth 0.003/L)
{ const r = V.recommendSupplier("FAOR", 10000, {}, NOW); assert.equal(r.candidates.length, 2); assert.equal(r.recommended, A, r.text); assert.equal(r.cheapest, A); assert.equal(r.continent, "Africa"); }
// Bravo already has most of our litres: worth 0.003/L more, and the text says what it costs
assert.match(V.setBaseline(B, 500000, "2026 so far", "internal", NOW), /500,000 L/); assert.match(V.setBaseline(B, 1, undefined, "external", NOW), /REFUSED/);
{ const r = V.recommendSupplier("FAOR", 10000, {}, NOW), b = r.candidates.find((c) => c.supplierId === B)!; assert.equal(r.recommended, B, r.text);
  assert.equal(b.premiumUsdPerL, 0.003); assert.equal(b.extraUsd, 30); assert.equal(b.globalShare, 1); assert.match(r.text, /Bravo Energy.*30 USD more.*Your call/); }
// never if it leaves less than the absolute floor fee on the quote
{ const r = V.recommendSupplier("FAOR", 10000, { sellUsdPerL: 0.8032 }, NOW); assert.equal(r.recommended, A, "Bravo would leave 0.0002/L, below the floor"); assert.equal(r.candidates.find((c) => c.supplierId === B)!.allowed, false); }
// never more than the premium the owner allows
assert.match(V.setVolumePolicy({ maxPremiumUsdPerL: 0.002 }, "internal", NOW), /0.002/); assert.equal(V.recommendSupplier("FAOR", 10000, {}, NOW).recommended, A, "0.003 above the cheapest is over the 0.002 allowed");
assert.match(V.setVolumePolicy({ maxPremiumUsdPerL: 0.5 }, "internal", NOW), /REFUSED/); V.setVolumePolicy({ maxPremiumUsdPerL: 0.005 }, "internal", NOW);
{ const v = V.supplierVolumes(NOW); assert.equal(v.totalL, 500000); assert.equal(v.suppliers[0].supplierId, B); assert.equal(v.suppliers.find((x) => x.supplierId === A)!.totalL, 0, "a cleared supplier is listed even at 0"); }

// an order at FAOR: two possible suppliers, so the fuel request waits for the owner's choice
L.setAirfield("FAOR", "supplier", "the oil company puts it in", "internal", NOW); DP.computeDailyPrices(NOW);
const E = { channel: "email" as const, email: "ops@charter.example", subject: "Fuel JNB" };
const q = (Q.draftQuote({ airport: "FAOR", litres: 8000, company: "Kudu Air" }, E, NOW) as any).quote; await Q.approveQuote(q.id, "internal", NOW);
const full = { aircraftType: "G650", registration: "ZS-KDU", eta: "2026-12-20 08:00 UTC", etd: "2026-12-20 11:00 UTC", itinerary: "FAOR - OMDB", quantity: 8000, operatorName: "Kudu Air", crewName: "Capt K", crewPhone: "+27820000000" };
const res = await L.confirmSale({ quoteId: q.id, ...full }, E, NOW) as any; assert.ok(res.ok, JSON.stringify(res)); const j = res.job;
assert.equal(L.getJob(j.id)!.supplierRec!.candidates, 2); assert.equal(L.getJob(j.id)!.supplierRec!.supplierId, B); assert.equal(L.getJob(j.id)!.supplierId, undefined, "tellus never decides when there is a choice");
assert.equal(L.jobMessages(j.id).filter((m) => m.kind === "fuel_request").length, 0, "no fuel request before the owner chose");
assert.match(await L.chooseSupplier(j.id, A, "external", NOW), /REFUSED/);
assert.match(await L.chooseSupplier(j.id, "Alpha Fuels", "internal", NOW), /Alpha Fuels is the supplier \(0.8 USD\/L\)\. Fuel request/);
{ const fr = L.jobMessages(j.id).filter((m) => m.kind === "fuel_request"); assert.equal(fr.length, 1); assert.equal(fr[0].partyId, `SUP:${A}`, "only the chosen supplier is asked"); }
assert.equal(L.getJob(j.id)!.supplierChoice!.followedRec, false); assert.match(L.getJob(j.id)!.events.map((e) => e.text).join("\n"), /tellus recommended Bravo Energy/);
// the order's litres now count for Alpha, booked until delivered
{ const v = V.supplierVolumes(NOW), a = v.suppliers.find((x) => x.supplierId === A)!; assert.equal(a.bookedL, 8000); assert.equal(a.byContinent.Africa, 8000); assert.equal(a.byCountry["South Africa"], 8000); }
// switching to Bravo drops the waiting request to Alpha and asks Bravo
assert.match(await L.chooseSupplier(j.id, B, "internal", NOW), /Bravo Energy is the supplier/);
{ const fr = L.jobMessages(j.id).filter((m) => m.kind === "fuel_request"); assert.deepEqual(fr.map((m) => m.partyId), [`SUP:${B}`]); }
// the owner's one fee: every new quote is cost + that fee
S.pricing.fixedFeeUsdPerL = 0.01; DP.computeDailyPrices(NOW);
{ const fq = (Q.draftQuote({ airport: "FAOR", litres: 5000, company: "Fee Air" }, { channel: "email" as const, email: "fee@air.example", subject: "fee" }, NOW) as any).quote; assert.equal(fq.priceUsdPerL, 0.81, "0.800 cost + 0.010 fee"); assert.ok(!fq.flags.some((f: string) => /fee lift|fee capped/.test(f))); }
S.pricing.fixedFeeUsdPerL = null; DP.computeDailyPrices(NOW);
{ const pq = (Q.draftQuote({ airport: "FAOR", litres: 5000, company: "Plan Air" }, { channel: "email" as const, email: "plan@air.example", subject: "plan" }, NOW) as any).quote; assert.equal(pq.priceUsdPerL, 0.823, "back to the quarterly plan (0.0223)"); }
// the pop-up: a request at an airport with two suppliers asks the owner at once (one notice per request, reused when the order opens)
const C = await import("../src/core/supplierChoice.js");
{ const n = C.openNotices().filter((x) => x.ref === q.id); assert.equal(n.length, 0, "answered when the owner chose on the order"); }
const q2 = (Q.draftQuote({ airport: "FAOR", litres: 6000, company: "Pop Air" }, { channel: "email" as const, email: "pop@air.example", subject: "pop" }, NOW) as any).quote;
{ const n = C.openNotices().filter((x) => x.ref === q2.id); assert.equal(n.length, 1); assert.equal(n[0].options.length, 2); assert.equal(n[0].airport, "FAOR"); }
assert.equal(C.openNotices().filter((x) => x.ref === "HKJK").length, 0);
assert.match(await C.chooseForRef(q2.id, A, "external", NOW), /REFUSED/);
assert.match(await C.chooseForRef(q2.id, "Alpha Fuels", "internal", NOW), /Alpha Fuels will be the supplier/);
assert.equal(C.openNotices().filter((x) => x.ref === q2.id).length, 0); assert.equal(C.choiceFor(q2.id)!.supplierId, A);
await Q.approveQuote(q2.id, "internal", NOW);
{ const r2 = await L.confirmSale({ quoteId: q2.id, ...full, registration: "ZS-POP", operatorName: "Pop Air", quantity: 6000 }, { channel: "email" as const, email: "pop@air.example" }, NOW) as any; assert.ok(r2.ok, JSON.stringify(r2));
  assert.equal(L.getJob(r2.job.id)!.supplierId, A, "the owner's earlier choice goes into the order"); assert.equal(C.openNotices().filter((x) => x.ref === q2.id).length, 0, "no second pop-up"); }
// "Later" puts it away
const q3 = (Q.draftQuote({ airport: "FAOR", litres: 4000, company: "Later Air" }, { channel: "email" as const, email: "later@air.example", subject: "later" }, NOW) as any).quote;
{ const n = C.openNotices().find((x) => x.ref === q3.id)!; assert.match(C.dismissNotice(n.id, "internal"), /put away/); assert.equal(C.openNotices().filter((x) => x.ref === q3.id).length, 0); }
console.log("supplier volume ok"); process.exit(0);
