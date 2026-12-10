// Logistics: sale confirmation with the required flight details, templated messages to the parties at the airfield, owner release, chasing, confirmation, fuelling, cancellation.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-logi-"));
Object.assign(process.env, { REPORT_TO: "owner@mbap.example", AGENT_MAILBOXES: "logistics=logistics@mbap.example,sdr-ae=sales@mbap.example", OWNER_WHATSAPP: "+971500000001" });
for (const k of ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MAIL_SENDER", "WHATSAPP_TOKEN"]) delete process.env[k];
const L = await import("../src/core/logistics.js");
const Q = await import("../src/core/quoting.js");
const DP = await import("../src/core/dailyPrice.js");
const P = await import("../src/core/procurement.js");
const T = await import("../src/tools/logistics.js");
const QJ = await import("../src/core/quoteJobs.js");
const { runCtx } = await import("../src/core/context.js");
const { getSettings } = await import("../src/core/settings.js");

const NOW = new Date("2026-12-15T10:00:00Z"), D = process.env.MBAP_DATA_DIR!, S = getSettings();
const plus = (d: number, h = 0) => new Date(NOW.getTime() + d * 864e5 + h * 36e5);
const outbox = () => { try { return readFileSync(join(D, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
const as = (kind: "internal" | "external" | "system", id: string, fn: () => Promise<any>) => runCtx.run({ session: { id, actor: { kind }, history: [] }, agentId: "owner-desk", userMessage: "x" }, fn);
const tool = (t: any, i: any, kind: "internal" | "external" | "system" = "internal", id = "t") => as(kind, id, () => t.run(i));

// ---------------------------------------------------------------- a quotation the customer received
S.marketing.airports = [{ icao: "HKJK", city: "Nairobi" }]; DP.computeDailyPrices(NOW);
Object.assign(S.quotes.template, { legalName: "MBAP FZE", address: "Dubai", email: "sales@mbap.example", signatoryName: "A. Owner", signatoryTitle: "MD", productSpec: "ASTM D1655", deliveryTerms: "Into-plane", paymentTerms: "Prepaid", taxesText: "Excl. taxes" });
const E = { channel: "email" as const, email: "ops@charter.example", subject: "Fuel Nairobi" };
const q1 = (Q.draftQuote({ airport: "HKJK", litres: 10000, company: "Safari Air" }, E, NOW) as any).quote; assert.equal(q1.priceUsdPerL, 1.143);
const R = (i: any, o: any = E, now = NOW) => L.confirmSale({ quoteId: q1.id, ...i }, o, now);
assert.match(((await R({})) as any).error, /has not been sent to the customer \(it is pending_owner\)/, "an unsent quotation cannot be confirmed"); await Q.approveQuote(q1.id, "internal", NOW);
assert.match(((await L.confirmSale({ quoteId: "Q-9999" }, E, NOW)) as any).error, /unknown quote/); assert.match(((await R({}, { channel: "email", email: "other@x.example" })) as any).error, /belongs to someone else/); assert.match(((await R({}, E, plus(10))) as any).error, /expired on 2026-12-15/);

// ---------------------------------------------------------------- the details are checked by code
assert.match(((await R({ registration: "!!" })) as any).error, /plausible aircraft registration/); assert.match(((await R({ eta: "tomorrow-ish" })) as any).error, /cannot read ETA/); assert.match(((await R({ eta: "2026-12-14 10:00 UTC" })) as any).error, /ETA is in the past/);
assert.match(((await R({ eta: "2026-12-20 14:30 UTC", etd: "2026-12-20 12:00 UTC" })) as any).error, /ETD is before the ETA/); assert.match(((await R({ quantity: 50000, unit: "litres" })) as any).error, /more than 10% away from the 10,000 litres quoted: a new quotation is needed/); assert.match(((await R({ crewEmail: "not-an-email" })) as any).error, /crew email/);
const n0 = outbox().length; const r1 = (await R({ aircraftType: "Cessna Caravan", registration: "5y-abc", eta: "2026-12-20 14:30 UTC" })) as any; assert.deepEqual([r1.ok, r1.created, r1.job.id, r1.job.status, r1.job.details.registration], [true, true, "U-0001", "awaiting_details", "5Y-ABC"]);
assert.deepEqual(r1.missing, ["etd", "itinerary", "operatorName", "crew"], "the litres come from the quotation: never asked again"); assert.equal(r1.job.details.litres, 10000); const ask = outbox()[n0]; assert.deepEqual([ask.to, ask.from], ["ops@charter.example", "sales@mbap.example"]); for (const label of ["ETD (date, time", "itinerary (route", "operator name (company)", "flight crew contact (name and a phone number or email)"]) assert.ok(ask.body.includes(label), label); assert.doesNotMatch(ask.body, /aircraft type|registration \(/, "only what is missing is asked");
assert.equal(Q.getQuote(q1.id)!.confirmed!.jobId, "U-0001");

// ---------------------------------------------------------------- the people at the airfield: only the owner lists them
assert.match(L.saveParty({ icao: "HKJK", role: "refueller", name: "Nairobi Into-Plane", email: "ops@nip.example" }, "system"), /REFUSED: only the owner/); assert.match(L.saveParty({ icao: "ZZZZ", role: "refueller", name: "x", email: "a@b.example" }, "internal"), /unknown airport/); assert.match(L.saveParty({ icao: "HKJK", role: "refueller", name: "x", email: "nope" }, "internal"), /invalid email/);
assert.equal(L.saveParty({ icao: "HKJK", role: "refueller", name: "Nairobi Into-Plane", email: "OPS@nip.example", phone: "+254 700 000 111" }, "internal"), "PT-0001 saved: Nairobi Into-Plane (refueller) at HKJK."); L.saveParty({ icao: "HKJK", role: "depot", name: "JKIA Depot", email: "depot@jkia.example" }, "internal"); L.saveParty({ icao: "HKJK", role: "handler", name: "Ground Handler", email: "gh@handler.example" }, "internal");
assert.deepEqual(L.partiesFor("hkjk").map((p) => [p.id, p.role, p.email]), [["PT-0001", "refueller", "ops@nip.example"], ["PT-0002", "depot", "depot@jkia.example"], ["PT-0003", "handler", "gh@handler.example"]]);
// a cleared depot/into-plane supplier from Procurement is a refueller where the owner listed none
const sup = P.saveSupplier({ name: "Joburg Into-Plane", category: "depot_into_plane", country: "ZA", airports: ["FAOR"], email: "ops@jnb-into.example" }, "internal", NOW) as any; assert.deepEqual(L.partiesFor("FAOR"), [], "not cleared: never a recipient"); P.setSupplierStatus(sup.id, "approved", "internal"); assert.deepEqual(L.partiesFor("FAOR").map((p) => [p.role, p.email]), [["refueller", "ops@jnb-into.example"]]);

// ---------------------------------------------------------------- complete details: three templated messages, held for the owner
const before = outbox().length;
const r2 = (await R({ etd: "2026-12-20 18:00 UTC", itinerary: "DXB - NBO - JRO", quantity: 2600, unit: "usgal", operatorName: "Safari Air Ltd", crewName: "Capt Njoroge", crewPhone: "+254700111222", crewEmail: "Crew@Charter.example" })) as any;
assert.deepEqual([r2.job.status, r2.missing, r2.job.details.litres, r2.job.originalQuantity], ["coordinating", [], 9842, { value: 2600, unit: "usgal" }], "2,600 US gallons = 9,842 litres, within 10% of the 10,000 quoted"); assert.equal(outbox().length, before, "nothing goes to the airfield until the owner releases it (auto-send is off)");
const pend = L.pendingMessages(); assert.deepEqual(pend.map((m) => [m.kind, m.to]), [["fuel_request", "ops@nip.example"], ["depot_release", "depot@jkia.example"], ["handler_notice", "gh@handler.example"]]);
const fr = pend[0]; assert.equal(fr.subject, "Fuel request U-0001: 5Y-ABC at HKJK, ETA 2026-12-20 14:30 UTC");
for (const must of ["Operator", "Safari Air Ltd", "Cessna Caravan, 5Y-ABC", "2026-12-20 14:30 UTC", "2026-12-20 18:00 UTC", "DXB - NBO - JRO", "9,842 litres (2,600 US gallons)", "Capt Njoroge, +254700111222, crew@charter.example", "Jomo Kenyatta International Airport (HKJK)", "Jet A-1", "quoting U-0001"]) assert.ok(fr.body.includes(must), "the refuelling partner gets: " + must);
for (const m of pend) for (const never of ["1.143", "USD", "price", "cost", "margin", "Q-000", "Safari Air Ltd".toUpperCase() + "X", "floor"]) assert.ok(!m.body.includes(never), `${m.kind} never contains ${never}`);
assert.match(pend[1].body, /release reference/); assert.match(pend[2].body, /apron or stand allocation/);
// the owner releases: only the owner
assert.match(await L.dispatchJob("U-0001", "system", NOW), /REFUSED: only the owner/); assert.match(await L.resolveMessage(pend[0].id, true, "external", NOW), /REFUSED/); assert.match(await tool(T.dispatchTool, { jobId: "U-0001" }, "system"), /REFUSED/);
assert.equal(await L.ownerLogisticsCommand("+254700000000", "dispatch U-0001"), null);
{ const held = (await L.ownerLogisticsCommand("+971 50 000 0001", "dispatch U-0001", NOW))!; assert.match(held, /UNPAID/, "fuel and depot releases wait for the payment"); assert.equal(L.pendingMessages().filter((m) => m.kind !== "handler_notice").length, 2);
  const BKm = await import("../src/core/bookings.js"); const qid = L.listJobs().find((j) => j.id === "U-0001")!.quoteId; const bk = BKm.bookingFor(qid)!; const lp = BKm.logPaid(qid, bk.estInvoiceUsd, "bank statement", NOW); assert.ok(lp.ok, lp.text); }
const disp = (await L.ownerLogisticsCommand("+971 50 000 0001", "dispatch U-0001", NOW))!; assert.equal(disp.split("\n").length, 2); assert.ok(disp.split("\n").every((l) => /sent to/.test(l)));
const out = outbox().slice(before).filter((m) => m.kind === "logistics"); assert.deepEqual(out.map((m) => [m.to, m.kind, m.from, m.bcc]).sort((a: any, b: any) => (a[0] > b[0] ? 1 : -1)), [["depot@jkia.example", "logistics", "logistics@mbap.example", ["owner@mbap.example"]], ["gh@handler.example", "logistics", "logistics@mbap.example", ["owner@mbap.example"]], ["ops@nip.example", "logistics", "logistics@mbap.example", ["owner@mbap.example"]]]);
assert.match(await L.ownerLogisticsCommand("+971500000001", "dispatch U-0001", NOW) as string, /Nothing is waiting/);

// ---------------------------------------------------------------- chasing: code decides who is due, and how often
const T5 = plus(0, 5); assert.deepEqual(L.dueChases(NOW), []); assert.deepEqual(L.dueChases(T5).map((x) => [x.partyId, x.hoursSilent >= 5]), [["PT-0001", true], ["PT-0002", true]], "the handler only gets a notice: nobody waits for it");
assert.match(await L.queueMessage({ jobId: "U-0001", partyId: "PT-0001", kind: "chase" }, "external", T5), /REFUSED: not available in customer/); assert.match(await L.queueMessage({ jobId: "U-0001", partyId: "PT-9999", kind: "chase" }, "system", T5), /not on file for this airport: you can only write to listed parties/);
assert.match(await L.queueMessage({ jobId: "U-0001", partyId: "PT-0001", kind: "chase", note: "Please send the invoice price of 1.20 USD" }, "system", T5), /mentions money/); assert.match(await L.queueMessage({ jobId: "U-0001", partyId: "PT-0001", kind: "chase" }, "system", plus(0, 1)), /wait 4 hours/);
assert.match(await L.queueMessage({ jobId: "U-0001", partyId: "PT-0001", kind: "chase", note: "ETA is tomorrow." }, "system", T5), /saved for the owner's release \(dispatch U-0001\)/); const ch = L.pendingMessages()[0]; assert.equal(ch.subject, "Reminder U-0001: 5Y-ABC at HKJK"); assert.ok(ch.body.includes("we have not yet received your confirmation") && ch.body.includes("ETA is tomorrow.") && ch.body.includes("Capt Njoroge"));
await L.dispatchJob("U-0001", "internal", T5); assert.match(await L.queueMessage({ jobId: "U-0001", partyId: "PT-0001", kind: "chase" }, "system", plus(0, 10)), /saved/); await L.dispatchJob("U-0001", "internal", plus(0, 10)); assert.match(await L.queueMessage({ jobId: "U-0001", partyId: "PT-0001", kind: "chase" }, "system", plus(0, 16)), /chased enough times/);

// ---------------------------------------------------------------- a reply: recorded, then confirmed with the refueller's slot; the customer is told by code
assert.match(await L.updateJob("U-0001", { status: "confirmed" }, "system", plus(0, 17)), /record the refueller's confirmed slot/); assert.match(await L.updateJob("U-0001", { note: "x" }, "external", plus(0, 17)), /REFUSED/);
assert.match(await L.updateJob("U-0001", { from: "PT-0001", note: "Confirmed, bowser 2 on stand 14", confirmedSlot: "2026-12-20 14:00 UTC, stand 14", refuellerContact: "Peter +254700000111", releaseRef: "REL-778", status: "confirmed" }, "system", plus(0, 17)), /U-0001 is confirmed/);
assert.deepEqual(L.dueChases(plus(1)).map((x) => x.partyId), ["PT-0002"], "the refueller answered, the depot did not");
const cu = L.pendingMessages().find((m) => m.kind === "customer_update")!; assert.equal(cu.to, "ops@charter.example"); for (const must of ["2026-12-20 14:00 UTC, stand 14", "REL-778", "9,842 litres"]) assert.ok(cu.body.includes(must), must); assert.ok(!cu.body.includes("+254700000111") && !/Refueller contact/i.test(cu.body), "the refueller's contact never reaches the client"); assert.doesNotMatch(cu.body, /1\.205|USD|margin|cost/); const nb = outbox().length; await L.resolveMessage(cu.id, true, "internal", plus(0, 18)); assert.deepEqual([outbox()[nb].to, outbox()[nb].from], ["ops@charter.example", "sales@mbap.example"]);
// a change after the fact reaches the parties already written to
const ch2 = (await R({ eta: "2026-12-20 16:00 UTC", etd: "2026-12-20 19:00 UTC" }, E, plus(0, 18))) as any; assert.equal(ch2.job.details.eta, "2026-12-20 16:00 UTC"); const upd = L.pendingMessages().filter((m) => m.kind === "update"); assert.equal(upd.length, 3); assert.ok(upd[0].body.includes("Changes: eta: 2026-12-20 14:30 UTC -> 2026-12-20 16:00 UTC; etd: 2026-12-20 18:00 UTC -> 2026-12-20 19:00 UTC."));
// fuelling is recorded for invoicing
assert.match(await L.updateJob("U-0001", { status: "fuelled" }, "system", plus(5)), /actualLitres/); assert.equal(await L.updateJob("U-0001", { status: "fuelled", actualLitres: 9810.4, deliveryDoc: "DN-5521" }, "system", plus(5)), "U-0001 is fuelled."); assert.equal(L.getJob("U-0001")!.actualLitres, 9810); assert.match(L.logisticsOverview(plus(5)).alerts[0].text, /fuelled: 9,810 litres.*Ready to invoice/); assert.equal(L.logisticsOverview(plus(5)).readyToInvoice.length, 1);
assert.match(((await R({ eta: "2026-12-30 10:00 UTC" }, E, plus(1))) as any).error, /already fuelled|expired/);

// ---------------------------------------------------------------- no refueller on file, cancellation, the clock
const q2 = (Q.draftQuote({ airport: "HKJK", litres: 5000 }, { channel: "email", email: "b@other.example", subject: "x" }, NOW) as any).quote; await Q.approveQuote(q2.id, "internal", NOW);
const full = { aircraftType: "PC-12", registration: "ZS-XYZ", eta: "2026-12-16 08:00 UTC", etd: "2026-12-16 12:00 UTC", itinerary: "HKJK - HTKJ", quantity: 5000, operatorName: "Other Air", crewName: "Capt B", crewEmail: "capt@other.example" };
L.removeParty("PT-0001", "internal"); L.removeParty("PT-0002", "internal"); L.removeParty("PT-0003", "internal"); const n1 = outbox().length; const j2 = (await L.confirmSale({ quoteId: q2.id, ...full }, { channel: "email", email: "b@other.example" }, NOW)) as any; assert.equal(j2.job.status, "coordinating"); assert.equal(L.pendingMessages().filter((m) => m.jobId === j2.job.id).length, 0);
assert.match(L.logisticsOverview(NOW).alerts[0].text, /No refuelling partner is on file for HKJK/); assert.equal(outbox().slice(n1).filter((m) => m.to === "owner@mbap.example").length, 0, "urgent: shown in tellus and chased on WhatsApp only, never by email");
const risks = L.riskCheck(plus(0, 16)); assert.equal(risks.length, 1); assert.match(risks[0], /U-0002 \(ZS-XYZ at HKJK\) lands in 6 hours and the refueller has not confirmed/); assert.deepEqual(L.riskCheck(plus(0, 17)), [], "once");
L.saveParty({ icao: "HKJK", role: "refueller", name: "Nairobi Into-Plane", email: "ops@nip.example" }, "internal"); assert.match(await L.queueMessage({ jobId: "U-0002", partyId: "PT-0004", kind: "clarification", note: "Please confirm which stand." }, "system", NOW), /saved/); await L.dispatchJob("U-0002", "internal", NOW);
assert.equal(await L.updateJob("U-0002", { status: "cancelled", note: "customer cancelled" }, "system", plus(0, 1)), "U-0002 is cancelled."); const cx = L.pendingMessages().filter((m) => m.jobId === "U-0002"); assert.deepEqual(cx.map((m) => m.kind), ["cancel"]); assert.match(cx[0].body, /CANCELLATION of our request/); assert.match(await L.updateJob("U-0002", { note: "x" }, "system", plus(1)), /cancelled/);

// ---------------------------------------------------------------- the agents and their reach
const sale = async (i: any, id: string, kind: any = "external") => tool(T.confirmSaleTool, i, kind, id);
const q3 = (Q.draftQuote({ airport: "HKJK", litres: 8000 }, { channel: "email", email: "w@w.example", phone: "254711222333", subject: "WW" }, NOW) as any).quote; await Q.approveQuote(q3.id, "internal", NOW);
assert.match(await sale({ quoteId: q3.id }, "wa:main:254799999999"), /REFUSED: that quote belongs to someone else/); const wr = await sale({ quoteId: q3.id, registration: "5Y-WWW" }, "wa:main:254711222333"); assert.match(wr, /^Recorded as U-0003\. Still needed from the customer: aircraft type; ETA/); assert.match(wr, /Ask for exactly these/); assert.doesNotMatch(wr, /ops@|nip|1\.2/);
assert.match(await sale({ quoteId: q3.id }, "x"), /REFUSED: no reply address/); assert.match(await tool(T.listJobsTool, {}, "external"), /REFUSED: not available in customer/)
await tool(T.confirmSaleTool, { quoteId: q3.id, aircraftType: "King Air", eta: "2026-12-22 09:00 UTC", etd: "2026-12-22 13:00 UTC", itinerary: "HKJK - FALE", quantity: 8000, operatorName: "WW Air", crewName: "Capt W", crewPhone: "+254711000000" }, "external", "wa:main:254711222333");
{ // a TEST quote, and any quote before launch, never writes to a supplier or an airport party
  const G = await import("../src/core/supplierGuard.js"); const TE = { channel: "email" as const, email: "me@gmail.example", subject: "test" };
  const tq = (Q.draftQuote({ airport: "HKJK", litres: 5000, company: "TEST" }, TE, NOW) as any).quote; assert.ok(G.isTestQuote(tq)); assert.equal(G.isTestQuote({ id: "x", contact: { company: "Testa Air" } }), false); assert.ok(G.isTestQuote({ id: "x", requestText: "TEST - do not quote" }));
  await Q.approveQuote(tq.id, "internal", NOW); const b0 = outbox().length;
  const ts = await L.confirmSale({ quoteId: tq.id, aircraftType: "G550", registration: "5Y-TST", eta: "2026-12-18 08:00 UTC", etd: "2026-12-18 12:00 UTC", itinerary: "HKJK - OMDB", quantity: 5000, operatorName: "Test Ops", crewName: "Capt T", crewEmail: "capt@gmail.example" }, TE, NOW) as any; assert.equal(ts.ok, true);
  const d = await L.dispatchJob(ts.job.id, "internal", NOW); assert.ok(d.split("\n").every((l) => /NOT sent/.test(l)), d);
  const sent = outbox().slice(b0).filter((m) => m.kind === "logistics" || m.kind === "procurement"); assert.deepEqual(sent, [], "no supplier or airport party got anything");
  assert.equal(G.supplierMailBlocked(q1.id), null, "a real quote after launch is not blocked"); process.env.PRELAUNCH = "1"; assert.equal(G.supplierMailBlocked(q1.id), "prelaunch", "before launch nothing goes to suppliers"); delete process.env.PRELAUNCH; }
  { const G2 = await import("../src/core/supplierGuard.js"); const tq2 = (Q.draftQuote({ airport: "HKJK", litres: 5000, company: "TEST" }, { channel: "email" as const, email: "me@gmail.example", subject: "test" }, NOW) as any).quote;
    process.env.TEST_SUPPLIERS = "mock@gmail.example";
    assert.equal(G2.supplierMailBlocked(tq2.id, "Mock@Gmail.example"), null, "a TEST quote may mail the owner's own mock supplier");
    assert.equal(G2.supplierMailBlocked(tq2.id, "real@total.example"), "test quote", "a TEST quote still never mails a real supplier");
    assert.equal(G2.supplierMailBlocked(tq2.id), "test quote", "no recipient: blocked");
    process.env.PRELAUNCH = "1"; assert.equal(G2.supplierMailBlocked(tq2.id, "mock@gmail.example"), null, "before launch too, for TEST quotes");
    const rq = (Q.draftQuote({ airport: "HKJK", litres: 5000, company: "Acme Air" }, { channel: "email" as const, email: "ops@acme.example", subject: "rfq" }, NOW) as any).quote;
    assert.equal(G2.supplierMailBlocked(rq.id, "mock@gmail.example"), null, "test mode: the owner's own addresses may play the supplier for any quote");
    assert.equal(G2.supplierMailBlocked(rq.id, "matteobvilacqua@gmail.com"), null, "the owner's Gmail needs no list"); assert.equal(G2.supplierMailBlocked(rq.id, "real@total.example"), "prelaunch", "never a real supplier in test mode");
    assert.equal(Q.getQuote(rq.id)!.test, true, "a quote made in test mode is a test quote for good");
    delete process.env.PRELAUNCH; delete process.env.TEST_SUPPLIERS; }
console.log("logistics ok"); process.exit(0);
