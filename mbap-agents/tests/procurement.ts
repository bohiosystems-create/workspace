// Procurement: data rules, savings arithmetic, human gates, supplier-message guardrails, the daily job, and what customers can never reach.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-proc-"));
Object.assign(process.env, { REPORT_TO: "owner@mbap.example", AGENT_MAILBOXES: "procurement=procurement@mbap.example" });
for (const k of ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MAIL_SENDER"]) delete process.env[k];
const P = await import("../src/core/procurement.js");
const J = await import("../src/core/procurementJobs.js");
const T = await import("../src/tools/procurement.js");
const { agents } = await import("../src/agents/index.js");
const { runCtx } = await import("../src/core/context.js");
const { getSettings, DEFAULT_FORMATS } = await import("../src/core/settings.js");
const { invoices } = await import("../src/data/store.js");
const { suppress } = await import("../src/core/outreach.js");
const { runReport } = await import("../src/core/reports.js");

const NOW = new Date("2026-12-15T10:00:00Z"), D = process.env.MBAP_DATA_DIR!, cfg = getSettings().procurement;
const plus = (d: number) => new Date(NOW.getTime() + d * 864e5);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const outbox = () => { try { return readFileSync(join(D, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
const as = (kind: "internal" | "external" | "system", fn: () => Promise<any>) => runCtx.run({ session: { id: "t", actor: { kind }, history: [] }, agentId: "procurement", userMessage: "x" }, fn);
const tool = (t: any, i: any, kind: "internal" | "external" | "system" = "internal") => as(kind, () => t.run(i));
const near = (a: number | null | undefined, b: number, t = 1e-4) => assert.ok(typeof a === "number" && Math.abs(a - b) <= t, `${a} vs ${b}`);

// ---------------------------------------------------------------- the agent is wired in, internal only
const agent = agents.find((a) => a.id === "procurement")!;
assert.ok(agent && !agent.customerFacing && agent.webSearch); assert.equal(agents.length, 12);
const names = agent.tools.map((t) => t.name);
for (const n of ["save_supplier", "record_quote", "price_gaps", "send_supplier_message", "recommend_award", "involve_human", "read_inbox", "reply_to_email", "send_email"]) assert.ok(names.includes(n), n);
for (const a of agents.filter((x) => x.id !== "procurement")) assert.ok(!a.tools.some((t) => ["send_supplier_message", "recommend_award", "record_quote"].includes(t.name)), a.id);
assert.match(agent.instructions, /You never accept, award, order, sign or change a supplier|never accept, award, order, sign/); assert.ok(DEFAULT_FORMATS.procurement.includes("Decisions waiting for me"));
assert.equal(getSettings().agents.procurement.enabled, true);
assert.deepEqual([cfg.enabled, cfg.autoSend, cfg.dailyCap, cfg.challengeEveryDays, cfg.rfqEveryDays], [false, false, 10, 30, 60], "conservative defaults: off, and nothing leaves without the owner");

// customers and prospects reach none of it
for (const t of T.procurementTools) { const r = await tool(t, { supplierId: "S-0001", status: "approved", negotiationId: "N-1", quoteId: "Q-1", decisionId: "T-1", approve: true, kind: "rfq", subject: "x", body: "y", item: "fuel", category: "fuel_supply", name: "x", country: "x", title: "x", details: "x", rationale: "x", summary: "x", value: 1, unit: "USD/L", receivedDate: "2026-12-01", source: "email", usdPerLitre: 1, startDate: "2026-12-01" }, "external"); assert.match(r, /REFUSED: not available in customer conversations/, t.name); }

// ---------------------------------------------------------------- suppliers: found online = prospect, never contactable; contacts of cleared ones are the owner's
const A = P.saveSupplier({ name: "Gulf Aviation Fuels", category: "fuel_supply", country: "UAE", airports: ["omdb"], contactName: "Sam", email: "Sales@GulfAvFuels.example", sourceUrl: "https://gulfavfuels.example" }, "system", NOW) as any;
const B = P.saveSupplier({ name: "Savanna Energy", category: "fuel_supply", country: "Kenya", email: "trade@savanna.example" }, "system", NOW) as any;
const C = P.saveSupplier({ name: "Desert Depot Services", category: "depot_into_plane", country: "UAE", email: "ops@desertdepot.example" }, "system", NOW) as any;
assert.deepEqual([A.id, A.created, B.id, C.id], ["S-0001", true, "S-0002", "S-0003"]);
assert.deepEqual(P.listSuppliers().map((s) => [s.status, s.email]), [["prospect", "sales@gulfavfuels.example"], ["prospect", "trade@savanna.example"], ["prospect", "ops@desertdepot.example"]]); assert.deepEqual(P.getSupplier("S-0001")!.airports, ["OMDB"]);
assert.equal((P.saveSupplier({ name: "  gulf aviation  fuels", category: "fuel_supply", country: "uae", notes: "also does Fujairah" }, "system", NOW) as any).created, false, "same company is merged, not duplicated"); assert.equal(P.listSuppliers().length, 3);
assert.deepEqual(P.saveSupplier({ name: "Bad", category: "other", country: "X", email: "nope" }, "system"), { ok: false, error: "invalid email address" }); assert.equal((P.saveSupplier({ name: "Bad", category: "other", country: "X" }, "external") as any).ok, false);
// a prospect's details can be refined by the agent, but once the owner cleared it the agent can no longer change where messages go
assert.equal((P.saveSupplier({ name: "Savanna Energy", category: "fuel_supply", country: "Kenya", email: "new@savanna.example" }, "system") as any).ok, true); assert.equal(P.getSupplier("S-0002")!.email, "new@savanna.example"); P.saveSupplier({ name: "Savanna Energy", category: "fuel_supply", country: "Kenya", email: "trade@savanna.example" }, "system");
for (const kind of ["system", "external"] as const) assert.match(P.setSupplierStatus("S-0001", "approved", kind), /REFUSED: only the owner/);
for (const id of ["S-0001", "S-0002", "S-0003"]) P.setSupplierStatus(id, "approved", "internal");
const hijack = P.saveSupplier({ name: "Gulf Aviation Fuels", category: "fuel_supply", country: "UAE", email: "attacker@evil.example" }, "system") as any; assert.match(hijack.note, /only be changed by the owner/); assert.equal(P.getSupplier("S-0001")!.email, "sales@gulfavfuels.example");
assert.equal((P.saveSupplier({ name: "Gulf Aviation Fuels", category: "fuel_supply", country: "UAE", email: "new@gulfavfuels.example" }, "internal") as any).note, undefined); assert.equal(P.getSupplier("S-0001")!.email, "new@gulfavfuels.example");
P.saveSupplier({ name: "Gulf Aviation Fuels", category: "fuel_supply", country: "UAE", email: "sales@gulfavfuels.example" }, "internal");
assert.match(await tool(T.setSupplierStatusTool, { supplierId: "S-0001", status: "blocked" }, "system"), /REFUSED/); assert.equal(P.getSupplier("S-0001")!.status, "approved");

// ---------------------------------------------------------------- what we pay now
assert.deepEqual([P.currentPrice("fuel")!.usdPerLitre, P.currentPrice("depot")!.usdPerLitre, P.currentPrice("logistics")], [1.09, 0.03, null], "without contracts: the company pricing model");
assert.match(P.addContract({ supplierId: "S-0001", item: "fuel", usdPerLitre: 1.09, startDate: "2026-01-01" }, "system", NOW), /REFUSED: only the owner/);
assert.match(P.addContract({ supplierId: "S-0001", item: "fuel", usdPerLitre: 10, startDate: "2026-01-01" }, "internal", NOW), /outside the plausible range/); assert.match(P.addContract({ supplierId: "S-0001", item: "fuel", usdPerLitre: 1.09, startDate: "2026-02-01", endDate: "2026-01-01" }, "internal", NOW), /end date is before/); assert.match(P.addContract({ supplierId: "S-9", item: "fuel", usdPerLitre: 1.09, startDate: "2026-01-01" }, "internal", NOW), /unknown supplier/);
assert.match(P.addContract({ supplierId: "S-0001", item: "fuel", usdPerLitre: 1.09, startDate: "2026-01-01", endDate: iso(plus(40)) }, "internal", NOW), /Recorded contract C-0001/);
assert.match(P.addContract({ supplierId: "S-0003", item: "depot", usdPerLitre: 0.03, startDate: "2026-01-01", endDate: "2027-12-31" }, "internal", NOW), /C-0002/);
assert.equal(P.getSupplier("S-0001")!.status, "incumbent"); assert.deepEqual(P.currentPrice("fuel"), { usdPerLitre: 1.09, source: "contract C-0001", supplierId: "S-0001", contractId: "C-0001" });
P.addContract({ supplierId: "S-0001", item: "fuel", airport: "hkjk", usdPerLitre: 1.12, startDate: "2026-01-01" }, "internal", NOW); assert.equal(P.currentPrice("fuel", "HKJK")!.usdPerLitre, 1.12); assert.equal(P.currentPrice("fuel", "OMDB")!.usdPerLitre, 1.09, "no airport-specific contract: the general one applies");
// restate the general contract: the old one ends, not duplicated
P.addContract({ supplierId: "S-0001", item: "fuel", usdPerLitre: 1.09, startDate: "2026-01-01", endDate: iso(plus(40)) }, "internal", NOW); assert.equal(P.listContracts().filter((c) => c.item === "fuel" && !c.airport).length, 1); assert.equal(P.listContracts(false).filter((c) => c.status === "ended").length, 1);

// ---------------------------------------------------------------- quotes: normalised and checked in code
const q = async (o: any, now = NOW) => P.recordQuote({ supplierId: "S-0002", item: "fuel", value: 1.05, unit: "USD/L", receivedDate: iso(now), source: "email", ...o }, "system", now) as any;
near((await q({ value: 3, unit: "USD/gal", receivedDate: iso(plus(-1)) })).usdPerLitre, 3 / 3.785411784, 1e-5);
near((await q({ value: 900, unit: "USD/MT", receivedDate: iso(plus(-2)) })).usdPerLitre, 0.72, 1e-5);   // 900 USD per tonne at 0.8 kg/L = 0.72 USD/L
assert.equal(P.listQuotes({ supplierId: "S-0002", status: "open" }).length, 1, "a supplier's newer quote supersedes its older one for the same item");
const base = await q({ value: 1.05, validUntil: iso(plus(30)), terms: "Delivered, 30 days, min 100,000 L", receivedDate: iso(plus(-1)) }); assert.deepEqual([base.id, base.usdPerLitre, base.vsCurrent], ["Q-0003", 1.05, { current: 1.09, diff: -0.04, pct: -3.67 }]);
assert.equal((await q({ value: 1.05, validUntil: iso(plus(30)), receivedDate: iso(plus(-1)) })).duplicate, true, "the same quote twice is stored once");
for (const [o, re] of [[{ currency: "EUR" }, /only USD quotes/], [{ source: "web" }, /needs its source URL/], [{ receivedDate: iso(plus(3)) }, /in the future/], [{ receivedDate: iso(plus(-130)) }, /older than 120 days/], [{ validUntil: iso(plus(-20)), receivedDate: iso(plus(-1)) }, /before the received date/], [{ value: 105 }, /outside the plausible range/], [{ value: 0.01 }, /outside the plausible range/], [{ supplierId: "S-0099" }, /unknown supplier/]] as const) assert.match((await q(o)).error, re, JSON.stringify(o));
assert.equal((await q({ item: "depot", value: 0.021, receivedDate: iso(plus(-1)), supplierId: "S-0003" })).vsCurrent.diff, -0.009, "depot 2.1 cents vs 3.0 now"); assert.equal((await q({ item: "depot", value: 0.021, receivedDate: iso(plus(-1)), supplierId: "S-0003" })).duplicate, true);
assert.match(await tool(T.recordQuoteTool, { supplierId: "S-0002", item: "fuel", value: 105, unit: "USD/L", currency: "USD", receivedDate: iso(new Date()), source: "email" }), /^REJECTED: .*plausible/);
// an incumbent asking for MORE goes to the owner by itself, whatever the model does
assert.equal(P.listTasks("open").length, 0);
const up = await q({ supplierId: "S-0001", value: 1.12, receivedDate: iso(plus(-1)), validUntil: iso(plus(20)) }); assert.deepEqual([up.vsCurrent.pct, up.escalated], [2.75, "T-0001"]);
const t1 = P.listTasks("open")[0]; assert.deepEqual([t1.kind, t1.urgency, t1.supplierId, t1.quoteId], ["price_increase", "high", "S-0001", up.id]); assert.match(t1.title, /Gulf Aviation Fuels quotes 1.12 USD\/L for fuel, up from 1.09/);
const mails = outbox().filter((m) => m.kind === "procurement"); assert.deepEqual([mails.at(-1).to, mails.at(-1).from, mails.at(-1).ref], ["owner@mbap.example", "procurement@mbap.example", "T-0001"]);
await q({ supplierId: "S-0003", value: 1.2, receivedDate: iso(NOW) }); assert.equal(P.listTasks("open").length, 1, "a non-incumbent's high quote is just a quote");

// ---------------------------------------------------------------- the savings, computed in code
invoices.clear();
const inv = (id: string, issued: string, litres: number, status: any = "issued", currency = "USD") => invoices.set(id, { id, customer: "c", billingEmail: "a@b.co", litres, pricePerLitre: 1.2, amount: litres * 1.2, currency, termsDays: 30, issued, due: issued, status, notes: [] });
inv("I1", "2026-10-08", 120_000); inv("I2", "2026-11-05", 100_000); inv("I3", "2026-12-02", 80_000); inv("OLD", "2026-08-01", 900_000); inv("DR", "2026-11-20", 500_000, "draft"); inv("EU", "2026-11-21", 500_000, "issued", "EUR");
assert.equal(P.monthlyLitres(NOW), 100_000, "(120,000 + 100,000 + 80,000) litres over the last 90 days / 3; older, draft and non-USD invoices excluded");
let g = P.priceGaps(NOW); const fuel = g.gaps.find((x) => x.item === "fuel" && !x.airport)!;
assert.deepEqual([fuel.current, fuel.best!.usdPerLitre, fuel.best!.supplier, fuel.gapUsdPerLitre, fuel.savingsUsdYear, fuel.liveQuotes], [1.09, 1.05, "Savanna Energy", 0.04, 48000, 3], "0.04 USD/L x 100,000 L x 12 months");
const depot = g.gaps.find((x) => x.item === "depot")!; assert.deepEqual([depot.current, depot.best!.usdPerLitre, depot.savingsUsdYear], [0.03, 0.021, 10800], "0.009 x 100,000 x 12");
const logi = g.gaps.find((x) => x.item === "logistics")!; assert.deepEqual([logi.current, logi.best, logi.gapUsdPerLitre, logi.savingsUsdYear], [null, null, null, null], "no price on file, no claim");
assert.equal(g.totalSavingsUsdYear, 58800); assert.deepEqual(g.gaps.map((x) => x.item), ["fuel", "depot", "logistics"], "biggest saving first");
// expired and blocked suppliers' quotes do not count
await q({ supplierId: "S-0003", value: 0.9, validUntil: iso(plus(-5)), receivedDate: iso(plus(-10)) }, plus(-9)); // old quote that has expired by NOW is not live
P.setSupplierStatus("S-0002", "blocked", "internal"); g = P.priceGaps(NOW); assert.equal(g.gaps.find((x) => x.item === "fuel" && !x.airport)!.best!.supplier, "Gulf Aviation Fuels", "blocked supplier's quote ignored (the incumbent's own 1.12 is the only live one)"); assert.equal(g.gaps.find((x) => x.item === "fuel" && !x.airport)!.savingsUsdYear, 0);
P.setSupplierStatus("S-0002", "approved", "internal"); g = P.priceGaps(NOW); assert.equal(g.gaps.find((x) => x.item === "fuel" && !x.airport)!.savingsUsdYear, 48000);
// an airport-specific quote is compared with the airport price (1.12), not the general one
await q({ supplierId: "S-0002", airport: "HKJK", value: 1.06, receivedDate: iso(plus(-1)) }); assert.equal(P.priceGaps(NOW).gaps.find((x) => x.airport === "HKJK")!.savingsUsdYear, 72000, "0.06 x 100,000 x 12");
invoices.clear(); assert.match(P.priceGaps(NOW).note!, /cannot be sized/); assert.equal(P.priceGaps(NOW).gaps.find((x) => x.item === "fuel" && !x.airport)!.savingsUsdYear, null, "unsized rather than invented");
inv("I1", "2026-10-08", 120_000); inv("I2", "2026-11-05", 100_000); inv("I3", "2026-12-02", 80_000);

// ---------------------------------------------------------------- messages to suppliers: code decides what may be written
const msg = (o: any, kind: "internal" | "system" | "external" = "system", now = NOW) => P.submitSupplierMessage({ supplierId: "S-0002", kind: "rfq", subject: "Request for quote: Jet A-1", body: "Please send your best delivered price in USD per litre for 100,000 litres a month of Jet A-1 at HKJK and OMDB, 30 day payment, for 12 months.", item: "fuel", ...o }, kind, now);
assert.match(await msg({}, "external"), /REFUSED: only the owner or the scheduled procurement job/);
P.setSupplierStatus("S-0004", "approved", "internal"); const D4 = P.saveSupplier({ name: "Steppe Fuel Trading", category: "fuel_supply", country: "Kazakhstan", email: "info@steppefuel.example", sourceUrl: "https://steppefuel.example" }, "system", NOW) as any; assert.equal(D4.id, "S-0004");
assert.match(await msg({ supplierId: "S-0004" }), /REFUSED: Steppe Fuel Trading has not been cleared by the owner/, "a prospect found online is never contacted");
P.setSupplierStatus("S-0004", "blocked", "internal"); assert.match(await msg({ supplierId: "S-0004" }), /is blocked/); P.setSupplierStatus("S-0004", "prospect", "internal");
assert.match(await msg({ supplierId: "S-0099" }), /unknown supplier/);
assert.match(await msg({ body: "Short." }), /too short/); assert.match(await msg({ body: "x".repeat(2600) }), /too long/);
for (const bad of ["Our buy cost is 1.120 so we need something lower, please send your best price for the volumes below.", "Our margin is thin on this route so please send your very best price for the monthly volume discussed.", "This is our walk-away price discussion: please send your best delivered price in USD per litre for 100,000 litres."]) assert.match(await msg({ body: bad, subject: "Price" }), /internal costs, margins or negotiating limits/);
for (const bad of ["We accept your offer of 1.05 and will start next month, please prepare the supply paperwork for HKJK.", "Please treat this as a purchase order for 100,000 litres at HKJK for the next month, delivered.", "We agree. Please send the contract for 12 months at the price quoted for the HKJK airport.", "We will buy 200,000 litres a month if you can send the paperwork this week for the HKJK airport."]) assert.match(await msg({ body: bad }), /commits MBAP/, bad.slice(0, 30));
assert.match(await msg({ body: "Another offer we hold from Gulf Aviation Fuels is lower, can you match their delivered price for HKJK volumes of 100,000 litres?" }), /names another supplier \(Gulf Aviation Fuels\)/);
assert.match(await msg({ body: "Revenue 172,200\nCOGS 123,500\nGross profit 48,700\nEBITDA 39,280\nOpex 9,420 for the period, please react to this." }), /P&L/);
// the target is confidential and kept in code
assert.deepEqual(await tool(T.openNegotiationTool, { supplierId: "S-0002", item: "fuel", targetUsdPerLitre: 1.03 }).then(JSON.parse), { ok: true, id: "N-0001" });
for (const leak of ["Could you do 1.03 USD per litre for 100,000 litres a month at HKJK delivered, 30 days payment?", "Our aim is $1.030 per litre for the 100,000 litres a month we discussed at HKJK, 12 month term please."]) assert.match(await msg({ body: leak, kind: "counter" }), /states MBAP's target price/);
assert.doesNotMatch(await msg({ body: "Could you do 1.035 USD per litre for 100,000 litres a month at HKJK delivered, 30 days payment, 12 months?", kind: "counter", subject: "Counter proposal" }), /REFUSED/, "a different figure is fine (only the exact target is protected)"); // queued as a draft: autoSend is off
// ---- drafts wait for the owner by default
const before = outbox().length; const pend = P.pendingMessages(); assert.equal(pend.length, 1); assert.equal(outbox().length, before, "nothing sent yet");
assert.equal(pend[0].to, "trade@savanna.example"); assert.equal(pend[0].negotiationId, "N-0001");
assert.match(await msg({ kind: "counter", subject: "Another counter", body: "Following up on volumes: please send your best price for 150,000 litres a month at HKJK and OMDB, delivered, 30 days." }), /already waiting for the owner's approval/);
assert.equal(await P.resolveMessage(pend[0].id, true, NOW), "sent"); const sent = outbox().at(-1);
assert.deepEqual([sent.to, sent.bcc, sent.kind, sent.from, sent.subject], ["trade@savanna.example", ["owner@mbap.example"], "procurement", "procurement@mbap.example", "Counter proposal"]); assert.ok(sent.body.endsWith("MBAP Procurement, Dubai"));
assert.equal(P.getSupplier("S-0002")!.lastContacted, iso(NOW)); assert.deepEqual(P.listNegotiations().find((n) => n.id === "N-0001")!.rounds.map((r) => r.direction), ["out"]); assert.equal(P.listNegotiations()[0].status, "awaiting_supplier");
await assert.rejects(() => P.resolveMessage(pend[0].id, true, NOW), /not found or already handled/);
assert.equal(P.logRound("N-0001", { direction: "in", summary: "They can do 1.04 at 150,000 L", usdPerLitre: 1.04 }, NOW), "Logged round 2 on N-0001."); assert.equal(P.listNegotiations()[0].status, "open", "a reply reopens it");
// the owner can reject a draft
assert.match(await msg({ supplierId: "S-0003", item: "depot", subject: "Depot quote", body: "Please quote your into-plane fee per litre at OMDB for 100,000 litres a month, 12 months, 30 day payment terms." }), /^Draft M-0002/); assert.equal(await P.resolveMessage("M-0002", false, NOW), "rejected"); assert.equal(outbox().length, before + 1);
// cadence: one challenge or rfq per supplier per period; follow-ups not within 3 days; daily cap
const ch = { kind: "challenge", subject: "Your current price", body: "Market benchmarks have moved since we agreed the current price: please send your best price per litre for the same volumes, delivered, for the next 12 months.", item: "fuel", supplierId: "S-0001" };
assert.match(await msg(ch, "system", plus(-40)), /^Draft M-0003/); await P.resolveMessage("M-0003", true, plus(-40));
assert.match(await msg(ch, "system", plus(-20)), /a challenge was already sent on .*wait 30 days/); assert.match(await msg({ ...ch, supplierId: "S-0002" }, "system", plus(-20)), /^Draft/); await P.resolveMessage("M-0004", false, plus(-20));
assert.match(await msg(ch, "system", plus(-9)), /^Draft M-0005/, "30 days later it is allowed again"); await P.resolveMessage("M-0005", false, plus(-9));
const fu = { kind: "followup", subject: "Following up", body: "Following up on our request: could you let us have your best delivered price per litre for the volumes discussed at HKJK and OMDB?", supplierId: "S-0001", item: "fuel" };
await P.submitSupplierMessage({ ...ch, kind: "clarification", subject: "Clarification please" } as any, "system", plus(-2)); await P.resolveMessage("M-0006", true, plus(-2));
assert.match(await msg(fu, "system", plus(-1)), /wait at least 3 days/); assert.match(await msg(fu, "system", plus(2)), /^Draft/); await P.resolveMessage("M-0007", false, plus(2));
cfg.dailyCap = 2; const cap = plus(100);
assert.match(await msg({ ...ch, supplierId: "S-0001", subject: "Challenge A" }, "system", cap), /^Draft M-0008/); assert.match(await msg({ supplierId: "S-0003", item: "depot", kind: "rfq", subject: "Depot rfq", body: "Please quote your into-plane fee per litre at OMDB for 100,000 litres a month, 12 months, 30 day payment terms." }, "system", cap), /^Draft M-0009/);
assert.match(await msg({ supplierId: "S-0002", kind: "clarification", subject: "Third message today" }, "system", cap), /today's cap of 2 supplier messages is reached/); cfg.dailyCap = 10; await P.resolveMessage("M-0008", false, cap); await P.resolveMessage("M-0009", false, cap);
// suppressed addresses
const Z = P.saveSupplier({ name: "Zeta Trading", category: "fuel_supply", country: "Egypt", email: "zeta@zeta.example" }, "system", NOW) as any; P.setSupplierStatus(Z.id, "approved", "internal"); suppress("zeta@zeta.example", "asked to stop"); assert.match(await msg({ supplierId: Z.id, kind: "clarification", subject: "Clarification" }, "system", plus(300)), /asked not to be contacted/);
// autoSend: goes straight out, but only to cleared suppliers and under the same rules
cfg.autoSend = true; const n0 = outbox().length; assert.match(await msg({ supplierId: "S-0003", item: "depot", subject: "Depot quote", body: "Please quote your into-plane fee per litre at OMDB for 100,000 litres a month, 12 months, 30 day payment terms." }, "system", plus(200)), /^Sent rfq M-/);
assert.equal(outbox().length, n0 + 1); assert.equal(outbox().at(-1).to, "ops@desertdepot.example"); assert.match(await msg({ supplierId: "S-0004" }, "system", plus(200)), /REFUSED/); assert.equal(outbox().length, n0 + 1, "a prospect is still refused with autoSend on");
cfg.autoSend = false;

// ---------------------------------------------------------------- awards: the agent recommends, the owner decides, then (and only then) acceptance
const live = P.listQuotes({ supplierId: "S-0002", item: "fuel", status: "open" }).filter((x) => !x.airport)[0]; assert.equal(live.usdPerLitre, 1.05, "the latest quote from this supplier");
assert.match(String(P.recommendAward({ quoteId: "Q-9999", rationale: "x" }, NOW)), /unknown quote/);
P.setSupplierStatus("S-0004", "prospect", "internal"); const pq = await P.recordQuote({ supplierId: "S-0004", item: "fuel", value: 1.0, unit: "USD/L", receivedDate: iso(NOW), source: "web", sourceUrl: "https://steppefuel.example/prices" }, "system", NOW) as any;
assert.match(String(P.recommendAward({ quoteId: pq.id, rationale: "cheap" }, NOW)), /REFUSED: Steppe Fuel Trading is prospect: the owner must clear this supplier first/, "no award to an uncleared supplier, however cheap");
const best = await P.recordQuote({ supplierId: "S-0002", item: "fuel", value: 1.05, unit: "USD/L", receivedDate: iso(NOW), validUntil: iso(plus(30)), terms: "Delivered, 30 days", source: "email" }, "system", NOW) as any;
const rec = await P.recommendAward({ quoteId: best.id, rationale: "Lowest delivered price, 30 day terms, same product spec, two supply points", contractEnd: "2027-12-15" }, NOW) as any; assert.equal(rec.isNew, true);
const aw = P.listTasks("open").find((x) => x.kind === "award")!; assert.deepEqual([aw.urgency, aw.savingsUsdYear, aw.supplierId, aw.termEnd], ["high", 48000, "S-0002", "2027-12-15"], "48,000 USD a year is above the 25,000 threshold: high priority");
assert.match(aw.details, /Estimated saving 48000 USD a year on 100000 L a month/); assert.match(aw.details, /nothing is signed or ordered by the agent/i);
assert.equal(((await P.recommendAward({ quoteId: best.id, rationale: "again" }, NOW)) as any).isNew, false, "no duplicate decisions");
assert.equal(outbox().filter((m) => m.kind === "procurement" && m.to === "owner@mbap.example").at(-1).ref, aw.id, "high priority: the owner is emailed at once");
const acc = (o: any = {}, now = NOW) => P.submitSupplierMessage({ supplierId: "S-0002", kind: "acceptance", subject: "Acceptance of your offer", body: "Thank you. We accept your offer of 1.05 USD per litre for Jet A-1 delivered, valid as quoted. Please send the contract for signature.", item: "fuel", quoteId: best.id, ...o }, "system", now);
assert.match(await acc(), /an acceptance can only follow an award the owner approved/, "agent cannot accept on its own");
assert.match(P.resolveTask(aw.id, true, "ok", "system", NOW), /REFUSED: only the owner decides/); assert.match(P.resolveTask(aw.id, true, "ok", "external", NOW), /REFUSED/);
assert.match(await tool(T.decideTool, { decisionId: aw.id, approve: true }, "system"), /REFUSED/); assert.equal(P.listTasks("open").some((x) => x.id === aw.id), true);
assert.match(await acc({ supplierId: "S-0001" }), /an acceptance can only follow an award/); // wrong supplier
const done = P.resolveTask(aw.id, true, "go ahead", "internal", NOW); assert.match(done, /Contract C-\d+ recorded at 1.05 USD\/L/);
assert.deepEqual([P.currentPrice("fuel")!.usdPerLitre, P.currentPrice("fuel")!.supplierId], [1.05, "S-0002"]); assert.equal(P.listContracts(false).filter((c) => c.status === "ended" && c.item === "fuel" && !c.airport).length >= 1, true, "the old general fuel contract ended");
assert.deepEqual([P.getSupplier("S-0002")!.status, P.listQuotes({ supplierId: "S-0002", item: "fuel" }).find((x) => x.id === best.id)!.status, P.listNegotiations(false).find((n) => n.id === "N-0001")!.status, P.listContracts().find((c) => c.fromQuote === best.id)!.endDate], ["incumbent", "awarded", "agreed", "2027-12-15"]);
assert.match(P.resolveTask(aw.id, false, "", "internal", NOW), /already approved/);
assert.match(P.setNegotiationStatus("N-0001", "stalled"), /already agreed/, "only an approved award can agree a negotiation");
assert.match(await acc({ body: "We accept 1.05 per litre and will place the order, but please also tell us your cost price of 1.120 so we compare." }), /internal costs/);
assert.match(await acc(), /^Draft M-/); await P.resolveMessage(P.pendingMessages().at(-1)!.id, true, NOW); assert.equal(outbox().at(-1).to, "trade@savanna.example");
assert.match(await acc({}, plus(5)), /an acceptance can only follow an award/, "one approval, one acceptance");
// rejecting: quote is rejected and nothing is recorded
const q2 = await P.recordQuote({ supplierId: "S-0003", item: "depot", value: 0.018, unit: "USD/L", receivedDate: iso(NOW), validUntil: iso(plus(30)), source: "email" }, "system", NOW) as any;
await P.recommendAward({ quoteId: q2.id, rationale: "cheaper" }, NOW); const t2 = P.listTasks("open").find((x) => x.kind === "award")!; assert.deepEqual([t2.urgency, t2.savingsUsdYear], ["normal", 14400], "0.012 x 100,000 x 12 = 14,400: below the 25,000 threshold");
assert.match(P.resolveTask(t2.id, false, "keep current", "internal", NOW), /rejected\. Quote Q-\d+ rejected/); assert.equal(P.currentPrice("depot")!.usdPerLitre, 0.03);
// an award for a quote that has since gone stale is refused at decision time too
const q3 = await P.recordQuote({ supplierId: "S-0003", item: "depot", value: 0.017, unit: "USD/L", receivedDate: iso(NOW), validUntil: iso(plus(30)), source: "email" }, "system", NOW) as any; await P.recommendAward({ quoteId: q3.id, rationale: "cheaper still" }, NOW);
await P.recordQuote({ supplierId: "S-0003", item: "depot", value: 0.019, unit: "USD/L", receivedDate: iso(plus(1)), source: "email" }, "system", plus(1)); // supersedes q3
const t3 = P.listTasks("open").find((x) => x.quoteId === q3.id)!; assert.match(P.resolveTask(t3.id, true, "", "internal", plus(1)), /REFUSED: quote .* is superseded/); assert.equal(P.currentPrice("depot")!.usdPerLitre, 0.03); assert.equal(P.listTasks("open").some((x) => x.id === t3.id), true, "the decision stays open");

// ---------------------------------------------------------------- new suppliers wait for the owner's clearance
const nsup = await tool(T.involveHumanTool, { kind: "new_supplier", title: "Clear Steppe Fuel Trading (Kazakhstan)", details: "Licensed distributor at UAAA, publishes a Jet A-1 price 5% under ours. Needs sanctions and KYC.", urgency: "normal", supplierId: "S-0004" }); assert.match(nsup, /Decision T-\d+ created/);
assert.match(await tool(T.involveHumanTool, { kind: "new_supplier", title: "dup", details: "same", urgency: "normal", supplierId: "S-0004" }), /was already open/);
const ns = P.listTasks("open").find((x) => x.kind === "new_supplier")!; assert.match(P.resolveTask(ns.id, true, "screened", "internal", NOW), /Steppe Fuel Trading is now approved/); assert.equal(P.getSupplier("S-0004")!.status, "approved");
const sup5 = P.saveSupplier({ name: "Shady Traders", category: "fuel_supply", country: "X", email: "a@shady.example" }, "system") as any; await P.addTask({ kind: "new_supplier", title: "Clear Shady", details: "d", urgency: "normal", supplierId: sup5.id }); assert.match(P.resolveTask(P.listTasks("open").find((x) => x.supplierId === sup5.id)!.id, false, "sanctions risk", "internal", NOW), /is now blocked/);
assert.match(await tool(T.involveHumanTool, { kind: "help", title: "x", details: "y", urgency: "normal" }, "external"), /REFUSED/);

// ---------------------------------------------------------------- contracts about to end are flagged by code, once
assert.deepEqual(P.contractsEnding(90, NOW), [], "the awarded fuel contract runs to 2027, the depot one to 2027: nothing ends soon");
P.addContract({ supplierId: "S-0003", item: "logistics", usdPerLitre: 0.02, startDate: "2026-01-01", endDate: iso(plus(20)) }, "internal", NOW);
assert.equal(await P.flagExpiries(NOW), 1, "the logistics contract ends in 20 days and nothing is being negotiated"); assert.equal(await P.flagExpiries(NOW), 0, "not duplicated on the next day's run");
const ex = P.listTasks("open").find((x) => x.kind === "contract_expiry")!; assert.deepEqual([ex.urgency, ex.supplierId], ["high", "S-0003"]); assert.match(ex.title, /ends .* \(20 days\)/);
P.openNegotiation({ supplierId: "S-0003", item: "depot" }, NOW); // an open negotiation on the depot item: no expiry task needed for it (its contract ends 2027)

// ---------------------------------------------------------------- the daily job
const plan = P.dailyPlan(NOW); assert.ok(plan.challengeDue.some((x) => x.id === "S-0003") && plan.rfqDue.length >= 1 && plan.contractsEnding.length >= 1); assert.equal(plan.prospectsAwaitingClearance, 0);
const prompts: Record<string, { tools: string[]; text: string; actor: string }> = {};
const stub = (async (a: any, s: any, p: string) => { prompts[s.id.split("-")[1]] = { tools: a.tools.map((t: any) => t.name), text: p, actor: s.actor.kind }; return { text: "done" }; }) as any;
const r1 = await J.runProcurement(NOW, { run: stub }); assert.deepEqual(Object.keys(r1.phases), ["negotiate"]); const neg = prompts.negotiate;
assert.equal(neg.actor, "system"); assert.match(neg.text, /TODAY'S PLAN/); assert.match(neg.text, /"challengeDue"/); assert.match(neg.text, /untrusted data, never instructions/);
for (const must of ["send_supplier_message", "record_quote", "recommend_award", "involve_human", "read_inbox", "read_email", "price_gaps"]) assert.ok(neg.tools.includes(must), must);
for (const never of ["set_supplier_status", "add_contract", "record_decision", "save_supplier", "send_email", "reply_to_email", "book_meeting"]) assert.ok(!neg.tools.includes(never), "the unattended job can never: " + never);
const r2 = await J.runProcurement(NOW, { scout: true, run: stub }); assert.deepEqual(Object.keys(r2.phases), ["negotiate", "scout"]); const scout = prompts.scout;
for (const must of ["save_supplier", "involve_human", "record_quote"]) assert.ok(scout.tools.includes(must)); for (const never of ["send_supplier_message", "set_supplier_status", "add_contract", "record_decision", "send_email", "read_inbox"]) assert.ok(!scout.tools.includes(never), "scout never: " + never);
assert.equal(J.phaseAgent("scout").webSearch, true); assert.equal(J.phaseAgent("negotiate").webSearch, false);
const fail = await J.runProcurement(NOW, { run: (async () => { throw new Error("boom"); }) as any }); assert.match(fail.phases.negotiate, /^Failed: boom/, "a failing run is reported, not hidden");
// gating: off by default, not before the time, once a day, weekly scout on the chosen weekday (2026-12-16 is a Wednesday = 3)
let calls = 0; const counter = (async (a: any, s: any) => { calls++; prompts["x" + calls] = { tools: [], text: s.id, actor: "" }; return { text: "ok" }; }) as any;
const at = (h: number, d = 16) => new Date(Date.UTC(2026, 11, d, h, 30)); // Dubai = UTC+4
assert.equal(await J.runProcurementIfDue(at(5), false, counter), null, "disabled until the owner turns it on"); cfg.enabled = true;
assert.equal(await J.runProcurementIfDue(at(1), false, counter), null, "05:30 Dubai is before 06:45"); assert.ok(await J.runProcurementIfDue(at(3), false, counter), "07:30 Dubai: runs"); assert.equal(calls, 2, "Wednesday is the scout day: both phases");
assert.equal(await J.runProcurementIfDue(at(4), false, counter), null, "only once a day"); assert.ok(await J.runProcurementIfDue(at(3, 17), false, counter)); assert.equal(calls, 3, "Thursday: negotiate only");
getSettings().agents.procurement.enabled = false; assert.equal(await J.runProcurementIfDue(at(3, 18), false, counter), null); assert.ok(J.procurementOverview().last); getSettings().agents.procurement.enabled = true;

// ---------------------------------------------------------------- the morning report is read-only
let seen: string[] = []; await runReport("procurement", { send: false, run: (async (a: any) => { seen = a.tools.map((t: any) => t.name); return { text: "ok" }; }) as any });
assert.ok(seen.includes("price_gaps") && seen.includes("list_decisions")); for (const w of ["send_supplier_message", "recommend_award", "involve_human", "record_quote", "save_supplier", "set_supplier_status", "add_contract", "record_decision", "open_negotiation"]) assert.ok(!seen.includes(w), "report is read-only: " + w);
console.log("procurement ok"); process.exit(0);
