// Supplier prices that go live by themselves (and undo), forwarded supplier mail, and contracts read into suppliers, prices and Logistics.
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-docs-"));
Object.assign(process.env, { REPORT_TO: "owner@mbap.example", QUOTE_MAILBOX: "rfq@mbapenergy.com" });
for (const k of ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MAIL_SENDER", "PRELAUNCH"]) delete process.env[k];
const P = await import("../src/core/procurement.js");
const SI = await import("../src/core/supplierInbox.js");
const D = await import("../src/core/documents.js");
const L = await import("../src/core/logistics.js");
const reader = (json: any) => (async () => ({ text: JSON.stringify(json) })) as any;
const T0 = new Date("2026-12-14T06:00:00Z");

// ---------------------------------------------------------------- automatic prices
const A = P.saveSupplier({ name: "Kilimanjaro Fuels", category: "fuel_supply", country: "Kenya", airports: ["HKJK"], email: "prices@kilifuels.example" }, "internal", T0) as any;
P.setSupplierStatus(A.id, "approved", "internal");
const base = await P.recordQuote({ supplierId: A.id, item: "fuel", airport: "HKJK", value: 0.8, unit: "USD/L", receivedDate: "2026-12-14", source: "email" }, "internal", T0) as any;
assert.equal(P.currentPrice("fuel", "HKJK", T0)?.usdPerLitre, 0.8);
const sup = () => SI.supplierByEmail("prices@kilifuels.example")!;
const T1 = new Date(T0.getTime() + 864e5);
const r1 = await SI.handleSupplierMail(sup(), "Prices", "Jet A-1 HKJK 0.82 USD/L", reader({ prices: [{ airport: "HKJK", item: "fuel", value: "0.82", unit: "USD/L" }] }), T1);
assert.match(r1, /now in use/, "a 2.5% move goes live by itself");
assert.equal(P.currentPrice("fuel", "HKJK", T1)?.usdPerLitre, 0.82);
const live = P.latestPrices().find((p) => p.usdPerLitre === 0.82)!; assert.ok(live.auto, "marked automatic in Latest prices");
const r2 = await SI.handleSupplierMail(sup(), "Prices", "Jet A-1 HKJK 0.95 USD/L", reader({ prices: [{ airport: "HKJK", item: "fuel", value: "0.95", unit: "USD/L" }] }), new Date(T1.getTime() + 3600e3));
assert.doesNotMatch(r2, /now in use/, "a 16% move waits"); assert.ok(P.pendingPrices().some((q) => q.usdPerLitre === 0.95));
assert.equal(P.currentPrice("fuel", "HKJK", T1)?.usdPerLitre, 0.82);
assert.match(await P.undoAutoPrice(live.id, "external"), /REFUSED/);
assert.match(await P.undoAutoPrice(base.id, "internal"), /REFUSED/, "an owner-entered price is not undone here");
assert.match(await P.undoAutoPrice(live.id, "internal", T1), /earlier price is back/);
assert.equal(P.currentPrice("fuel", "HKJK", T1)?.usdPerLitre, 0.8, "undo brings the old price back");
// a first price at an airport always waits
const B = P.saveSupplier({ name: "Rand Aviation", category: "fuel_supply", country: "South Africa", airports: ["FAOR"], email: "desk@rand.example" }, "internal", T0) as any;
P.setSupplierStatus(B.id, "approved", "internal");
const r3 = await SI.handleSupplierMail(SI.supplierByEmail("desk@rand.example")!, "Prices", "FAOR 0.75 USD/L", reader({ prices: [{ airport: "FAOR", item: "fuel", value: "0.75", unit: "USD/L" }] }), T1);
assert.doesNotMatch(r3, /now in use/); assert.ok(P.pendingPrices().some((q) => q.usdPerLitre === 0.75 && q.airport === "FAOR"));
// automatic prices can be switched off
const { getSettings } = await import("../src/core/settings.js"); getSettings().procurement.autoApplyPrices = false;
assert.match(SI.autoBlock({ id: live.id, usdPerLitre: 0.82 }, undefined, T1)!, /off/); getSettings().procurement.autoApplyPrices = true;
assert.equal(SI.autoBlock({ id: live.id, usdPerLitre: 0.82 }, "2026-12-01", T1), "it has already expired");
// bug fix: a first price is compared with nothing, never with the company pricing model (1.09 for fuel with no supplier price)
const C0 = P.saveSupplier({ name: "Cape Fuel", category: "fuel_supply", country: "South Africa", airports: ["FACT"], email: "cape@cape.example" }, "internal", T0) as any; P.setSupplierStatus(C0.id, "approved", "internal");
const nearModel = (P.currentPrice("fuel", "FACT", T1)!.usdPerLitre * 1.02).toFixed(4);
assert.match(await SI.handleSupplierMail(SI.supplierByEmail("cape@cape.example")!, "p", `FACT ${nearModel} USD/L`, reader({ prices: [{ airport: "FACT", value: nearModel, unit: "USD/L" }] }), T1), /no price you set for this supplier here yet/);
// bug fix: compared with the supplier's OWN last price, not with another supplier's
const K2 = P.saveSupplier({ name: "Kenya Two", category: "fuel_supply", country: "Kenya", airports: ["HKJK"], email: "two@k2.example" }, "internal", T0) as any; P.setSupplierStatus(K2.id, "approved", "internal");
await P.recordQuote({ supplierId: K2.id, item: "fuel", airport: "HKJK", value: 0.68, unit: "USD/L", receivedDate: "2026-12-14", source: "email" }, "internal", T0);
assert.match(await SI.handleSupplierMail(SI.supplierByEmail("two@k2.example")!, "p", "HKJK 0.81 USD/L", reader({ prices: [{ airport: "HKJK", value: "0.81", unit: "USD/L" }] }), T1), /19\.12% from the last price you set for this supplier/, "close to the market price but a 19% jump for this supplier: waits");
// bug fix: a figure must be written as a whole number
assert.ok(SI.numberIn("Jet A-1 1.1118 USD/L", "1.1118")); assert.ok(!SI.numberIn("Jet A-1 1.1118 USD/L", "1.11")); assert.ok(!SI.numberIn("21.11 USD", "1.11")); assert.ok(SI.numberIn("price 1,250.50 per MT.", "1,250.50")); assert.ok(!SI.numberIn("x", ""));
assert.match(await SI.handleSupplierMail(sup(), "p", "HKJK 0.8123 USD/L", reader({ prices: [{ airport: "HKJK", value: "0.81", unit: "USD/L" }] }), T1), /not in the mail/);
// security fix: automatic changes are measured from the last price the OWNER set, so small steps cannot walk the price; at most 2 a day
{ const DR = P.saveSupplier({ name: "Drift Co", category: "fuel_supply", country: "Kenya", airports: ["HKMO"], email: "desk@drift.example" }, "internal", T0) as any; P.setSupplierStatus(DR.id, "approved", "internal");
  await P.recordQuote({ supplierId: DR.id, item: "fuel", airport: "HKMO", value: 1.0, unit: "USD/L", receivedDate: "2026-12-14", source: "email" }, "internal", T0);
  const dm = (v: string, at: Date, opts?: any) => SI.handleSupplierMail(SI.supplierByEmail("desk@drift.example")!, "p", `HKMO ${v} USD/L`, reader({ prices: [{ airport: "HKMO", value: v, unit: "USD/L" }] }), at, opts);
  const h = (n: number) => new Date(T1.getTime() + n * 3600e3);
  assert.match(await dm("1.03", h(1)), /now in use/, "3% from the owner's 1.00");
  assert.match(await dm("1.06", h(2)), /6% from the last price you set for this supplier \(1\)/, "only 2.9% from the automatic 1.03, but 6% from the owner's price: waits");
  assert.match(await dm("1.02", h(3)), /now in use/, "the second automatic change today");
  assert.match(await dm("1.01", h(4)), /already had 2 automatic price changes today/, "a third one waits");
  const day2 = new Date(T1.getTime() + 864e5);
  assert.match(await dm("1.015", day2, { forwarded: true }), /forwarded email/, "a price in a forwarded mail never goes live by itself");
  assert.equal(SI.AUTO_PER_DAY, 2); }
// Latest prices: live prices from cleared suppliers only, and the one quotes use is marked
const lp = P.latestPrices(T1); assert.ok(lp.every((p) => p.supplier !== "Prospect"));
assert.deepEqual(lp.filter((p) => p.airport === "HKJK" && p.inUse).map((p) => p.usdPerLitre), [0.68], "the lowest live price at HKJK is the one used");
assert.equal(P.latestPrices(new Date("2027-02-01T00:00:00Z")).length, 0, "expired prices are not listed");

// ---------------------------------------------------------------- forwarded mail
assert.equal(SI.forwardedFrom("Fw: Prices today", "see below\n\nFrom: Kili Desk <prices@kilifuels.example>\nSent: Monday\nSubject: Prices"), "prices@kilifuels.example");
assert.equal(SI.forwardedFrom("FWD: x", "---------- Forwarded message ---------\nFrom: desk@rand.example\nDate: today"), "desk@rand.example");
assert.equal(SI.forwardedFrom("Prices today", "Hello, From: someone@else.example"), null, "not a forward");
assert.equal(SI.forwardedFrom("RE: Supplier prices: Kili", "approve Q-0001\n\n-----Original Message-----\nFrom: m.b.a.p. <rfq@mbapenergy.com>\nSubject: x\nHKJK 0.80 USD/L"), null, "bug fix: the owner's reply is not a forward");

// ---------------------------------------------------------------- contracts
const text = `INTO-PLANE SUPPLY AGREEMENT
between m.b.a.p. and Savanna Aviation Fuels Ltd (contracts@savanna.example)
Airport: Jomo Kenyatta International Airport, Nairobi (HKJK)
Jet A-1 price: 0.7850 USD/L, valid until 2027-03-31. Payment 30 days from invoice.
Refuelling desk at HKJK: Savanna Ops, hkjk.ops@savanna.example, +254 700 000000. Backup desk: help@other-desk.example.
Uplifts need 24 hours notice by email to the refuelling desk.`;
assert.match(D.addDocument("evil.exe", Buffer.from("x")) as string, /PDF/);
const doc = D.addDocument("Savanna HKJK.txt", Buffer.from(text), T1, null) as any; assert.equal(doc.id, "D-0001");
assert.match(D.addDocument("copy.txt", Buffer.from(text), T1, null) as string, /already in Documents/);
const f = D.docFile(doc.id)!; assert.ok(existsSync(f.path)); assert.equal(statSync(f.path).mode & 0o777, 0o600, "kept owner-only");
await new Promise((r) => setTimeout(r, 200));
assert.equal(D.getDoc(doc.id)!.status, "failed", "no AI reader: not read");
const read = await D.readDocument(doc.id, reader({
  supplier: { name: "Savanna Aviation Fuels Ltd", email: "contracts@savanna.example", country: "Kenya", category: "depot_into_plane" },
  airports: ["HKJK", "FAOR"], validUntil: "2027-03-31", paymentTerms: "30 days from invoice", summary: "Savanna supplies Jet A-1 into-plane at Nairobi (HKJK) until March 2027.",
  prices: [{ airport: "HKJK", item: "fuel", value: "0.7850", unit: "USD/L" }, { airport: "HKJK", item: "fuel", value: "0.61", unit: "USD/L" }],
  contacts: [{ airport: "HKJK", role: "refueller", name: "Savanna Ops", email: "hkjk.ops@savanna.example" }, { airport: "HKJK", role: "refueller", name: "Fake", email: "attacker@evil.example" }, { airport: "HKJK", role: "refueller", name: "Backup", email: "help@other-desk.example" }],
  notes: [{ airport: "HKJK", text: "Give 24 hours notice by email to the refuelling desk." }, { airport: "FAOR", text: "invented" }],
}), T1);
assert.equal(read!.status, "read");
const sv = P.listSuppliers().find((x) => x.name === "Savanna Aviation Fuels Ltd")!;
assert.ok(sv && sv.status === "approved" && sv.airports.join() === "HKJK", "new supplier, cleared, only at the airport written in the contract");
assert.ok(read!.skipped!.some((x) => /FAOR/.test(x)), "an airport not in the text is not used");
assert.ok(read!.skipped!.some((x) => /0\.61/.test(x)), "a price not in the text is not used");
assert.ok(read!.skipped!.some((x) => /attacker@evil/.test(x)), "an email not in the text is not used");
assert.ok(read!.skipped!.some((x) => /help@other-desk\.example: not at Savanna Aviation Fuels Ltd's own domain \(savanna\.example\)/.test(x)), "security fix: an address at another domain (hidden text?) is not added on its own"); assert.ok(!L.allParties().some((p) => p.email === "help@other-desk.example"));
assert.ok(read!.applied!.some((x) => /0\.785 USD\/L.*waiting for your approval.*no price you set/.test(x)), "a new supplier's first price waits for the owner");
assert.equal(P.currentPrice("fuel", "HKJK", T1)?.usdPerLitre, 0.68);
assert.ok(L.allParties().some((p) => p.icao === "HKJK" && p.email === "hkjk.ops@savanna.example"), "refueller added to Logistics");
assert.deepEqual(D.notesFor("HKJK").map((n) => n.text), ["Give 24 hours notice by email to the refuelling desk."]); assert.equal(D.notesFor("FAOR").length, 0);
// reading again does not add twice
const again = await D.readDocument(doc.id, reader({ supplier: { name: "Savanna Aviation Fuels Ltd" }, airports: ["HKJK"], contacts: [{ airport: "HKJK", role: "refueller", email: "hkjk.ops@savanna.example" }] }), T1);
assert.ok(again!.applied!.some((x) => /already on the supplier list/.test(x)) && again!.applied!.some((x) => /already in Logistics/.test(x)));
assert.equal(P.listSuppliers().filter((x) => x.name === "Savanna Aviation Fuels Ltd").length, 1);
// bug fix: m.b.a.p. itself is never taken as the supplier; a blocked supplier gets nothing; a prospect with a contract is cleared
const ownDoc = D.addDocument("own.txt", Buffer.from("Agreement between m.b.a.p. FZCO and nobody at Nairobi HKJK."), T1, null) as any; await new Promise((r) => setTimeout(r, 100));
const own = await D.readDocument(ownDoc.id, reader({ supplier: { name: "m.b.a.p. FZCO" }, airports: ["HKJK"] }), T1);
assert.ok(own!.skipped!.some((x) => /m\.b\.a\.p\. itself/.test(x))); assert.ok(!P.listSuppliers().some((x) => /m\.b\.a\.p/i.test(x.name)));
const BL = P.saveSupplier({ name: "Bad Oil", category: "fuel_supply", country: "Kenya", airports: ["HKJK"] }, "internal", T0) as any; P.setSupplierStatus(BL.id, "blocked", "internal");
const blDoc = D.addDocument("bad.txt", Buffer.from("Supply agreement with Bad Oil at HKJK. Price 0.79 USD/L."), T1, null) as any; await new Promise((r) => setTimeout(r, 100));
const bl = await D.readDocument(blDoc.id, reader({ supplier: { name: "Bad Oil" }, airports: ["HKJK", "HKMO"], prices: [{ airport: "HKJK", value: "0.79", unit: "USD/L" }] }), T1);
assert.ok(bl!.skipped!.some((x) => /Bad Oil is blocked/.test(x))); assert.equal(P.getSupplier(BL.id)!.status, "blocked"); assert.ok(!P.pendingPrices().some((q) => q.usdPerLitre === 0.79));
const PR = P.saveSupplier({ name: "Maybe Fuels", category: "fuel_supply", country: "Kenya", airports: ["HKJK"] }, "internal", T0) as any;
const prDoc = D.addDocument("maybe.txt", Buffer.from("Supply agreement with Maybe Fuels at HKJK."), T1, null) as any; await new Promise((r) => setTimeout(r, 100));
const pr = await D.readDocument(prDoc.id, reader({ supplier: { name: "Maybe Fuels" }, airports: ["HKJK"] }), T1);
assert.ok(pr!.applied!.some((x) => /cleared on the supplier list/.test(x))); assert.equal(P.getSupplier(PR.id)!.status, "approved");
// bug fix: a read cut off by a restart does not stay "reading" for ever
{ const { loadJson, saveJson } = await import("../src/core/persist.js"); const st = loadJson<any>("documents", {}); st.docs.find((d: any) => d.id === prDoc.id).status = "reading"; saveJson("documents", st); }
assert.equal(D.listDocs().find((d) => d.id === prDoc.id)!.status, "failed"); assert.match(D.getDoc(prDoc.id)!.error!, /interrupted/);
assert.match(D.deleteDocument(doc.id), /deleted/); assert.ok(!D.listDocs().some((d) => d.id === doc.id)); assert.ok(!existsSync(f.path));
console.log("documents ok");
