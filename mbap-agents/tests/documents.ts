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
assert.match(SI.autoBlock({ vsCurrent: { pct: 1 } }, undefined, T1)!, /off/); getSettings().procurement.autoApplyPrices = true;
assert.equal(SI.autoBlock({ vsCurrent: { pct: 1 } }, "2026-12-01", T1), "it has already expired");

// ---------------------------------------------------------------- forwarded mail
assert.equal(SI.forwardedFrom("Fw: Prices today", "see below\n\nFrom: Kili Desk <prices@kilifuels.example>\nSent: Monday\nSubject: Prices"), "prices@kilifuels.example");
assert.equal(SI.forwardedFrom("FWD: x", "---------- Forwarded message ---------\nFrom: desk@rand.example\nDate: today"), "desk@rand.example");
assert.equal(SI.forwardedFrom("Prices today", "Hello, From: someone@else.example"), null, "not a forward");

// ---------------------------------------------------------------- contracts
const text = `INTO-PLANE SUPPLY AGREEMENT
between m.b.a.p. and Savanna Aviation Fuels Ltd (contracts@savanna.example)
Airport: Jomo Kenyatta International Airport, Nairobi (HKJK)
Jet A-1 price: 0.7850 USD/L, valid until 2027-03-31. Payment 30 days from invoice.
Refuelling desk at HKJK: Savanna Ops, hkjk.ops@savanna.example, +254 700 000000.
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
  contacts: [{ airport: "HKJK", role: "refueller", name: "Savanna Ops", email: "hkjk.ops@savanna.example" }, { airport: "HKJK", role: "refueller", name: "Fake", email: "attacker@evil.example" }],
  notes: [{ airport: "HKJK", text: "Give 24 hours notice by email to the refuelling desk." }, { airport: "FAOR", text: "invented" }],
}), T1);
assert.equal(read!.status, "read");
const sv = P.listSuppliers().find((x) => x.name === "Savanna Aviation Fuels Ltd")!;
assert.ok(sv && sv.status === "approved" && sv.airports.join() === "HKJK", "new supplier, cleared, only at the airport written in the contract");
assert.ok(read!.skipped!.some((x) => /FAOR/.test(x)), "an airport not in the text is not used");
assert.ok(read!.skipped!.some((x) => /0\.61/.test(x)), "a price not in the text is not used");
assert.ok(read!.skipped!.some((x) => /attacker@evil/.test(x)), "an email not in the text is not used");
assert.ok(read!.applied!.some((x) => /0\.785 USD\/L.*now in use/.test(x)), "contract price 1.9% under the price in use goes live");
assert.equal(P.currentPrice("fuel", "HKJK", T1)?.usdPerLitre, 0.785);
assert.ok(L.allParties().some((p) => p.icao === "HKJK" && p.email === "hkjk.ops@savanna.example"), "refueller added to Logistics");
assert.deepEqual(D.notesFor("HKJK").map((n) => n.text), ["Give 24 hours notice by email to the refuelling desk."]); assert.equal(D.notesFor("FAOR").length, 0);
// reading again does not add twice
const again = await D.readDocument(doc.id, reader({ supplier: { name: "Savanna Aviation Fuels Ltd" }, airports: ["HKJK"], contacts: [{ airport: "HKJK", role: "refueller", email: "hkjk.ops@savanna.example" }] }), T1);
assert.ok(again!.applied!.some((x) => /already on the supplier list/.test(x)) && again!.applied!.some((x) => /already in Logistics/.test(x)));
assert.equal(P.listSuppliers().filter((x) => x.name === "Savanna Aviation Fuels Ltd").length, 1);
assert.match(D.deleteDocument(doc.id), /deleted/); assert.equal(D.listDocs().length, 0); assert.ok(!existsSync(f.path));
console.log("documents ok");
