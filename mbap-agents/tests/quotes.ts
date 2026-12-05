// Quotations and the CFO's daily prices: price sheet arithmetic, floor, negotiation, owner approval, auto-send rules, template, inbound mail, supplier price requests.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-quote-"));
Object.assign(process.env, { REPORT_TO: "owner@mbap.example", AGENT_MAILBOXES: "procurement=procurement@mbap.example,sdr-ae=sales@mbap.example", OWNER_WHATSAPP: "+971500000001" });
for (const k of ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MAIL_SENDER", "WHATSAPP_TOKEN"]) delete process.env[k];
const P = await import("../src/core/procurement.js");
const PJ = await import("../src/core/procurementJobs.js");
const DP = await import("../src/core/dailyPrice.js");
const Q = await import("../src/core/quoting.js");
const QJ = await import("../src/core/quoteJobs.js");
const QT = await import("../src/tools/quotes.js");
const PLT = await import("../src/tools/priceList.js");
const { FAST_MODEL } = await import("../src/core/models.js");
const PT = await import("../src/tools/pricing.js");
const { agents } = await import("../src/agents/index.js");
const { runCtx } = await import("../src/core/context.js");
const { getSettings } = await import("../src/core/settings.js");
const { customers } = await import("../src/data/store.js");
const { runReport } = await import("../src/core/reports.js");

const NOW = new Date("2026-12-15T10:00:00Z"), D = process.env.MBAP_DATA_DIR!, S = getSettings();
S.pricing.salesStart = "2026-07-01"; S.pricing.actualLitres[0] = 1_500_000; S.pricing.actualLitres[1] = 3_000_000; // NOW is in year 1 quarter 2: on plan, so no lift; fee 0.0145, hard cap 0.015
const plus = (d: number, h = 0) => new Date(NOW.getTime() + d * 864e5 + h * 36e5);
const outbox = () => { try { return readFileSync(join(D, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
const as = (kind: "internal" | "external" | "system", id: string, fn: () => Promise<any>) => runCtx.run({ session: { id, actor: { kind }, history: [] }, agentId: "sdr-ae", userMessage: "x" }, fn);
const tool = (t: any, i: any, kind: "internal" | "external" | "system" = "internal", id = "t") => as(kind, id, () => t.run(i));
const near = (a: number | null | undefined, b: number, t = 1e-6) => assert.ok(typeof a === "number" && Math.abs(a - b) <= t, `${a} vs ${b}`);

// ---------------------------------------------------------------- the CFO's daily price sheet (three airports)
S.marketing.airports = [{ icao: "HKJK", city: "Nairobi" }, { icao: "FAOR", city: "Johannesburg" }, { icao: "FZAA", city: "Kinshasa" }];
const A = P.saveSupplier({ name: "Savanna Fuels", category: "fuel_supply", country: "Kenya", email: "prices@savanna.example" }, "internal", NOW) as any;
const B = P.saveSupplier({ name: "Depot Co", category: "depot_into_plane", country: "Kenya", email: "ops@depot.example" }, "internal", NOW) as any;
const C = P.saveSupplier({ name: "Unknown Traders", category: "fuel_supply", country: "UAE", email: "x@unknown.example" }, "internal", NOW) as any;
assert.match(P.setSupplierStatus(A.id, "incumbent", "internal"), /is now incumbent/); P.setSupplierStatus(B.id, "approved", "internal");
const q = async (supplierId: string, item: any, airport: string | undefined, value: number, date = "2026-12-15") => P.recordQuote({ supplierId, item, airport, value, unit: "USD/L", receivedDate: date, source: "email" }, "system", NOW) as Promise<any>;
await q(A.id, "fuel", "HKJK", 1.1); await q(B.id, "depot", undefined, 0.035); await q(C.id, "fuel", "HKJK", 0.9); // a prospect's cheap price is ignored: never cleared
const sh = DP.computeDailyPrices(NOW); const row = (ic: string) => sh.rows.find((r) => r.icao === ic)!;
assert.deepEqual([row("HKJK").costUsdPerL, row("HKJK").sellUsdPerL, row("HKJK").floorUsdPerL, row("HKJK").stale], [1.135, 1.15, 1.149, false], "1.100 fuel + 0.035 depot = 1.135; sell = 1.135 + the quarter 2 fee 0.0145 = 1.1495 rounded up; floor = 1.135 + the floor in force 0.013146 = 1.148146 rounded up; the prospect's 0.900 is ignored");
assert.deepEqual([row("FAOR").costUsdPerL, row("FAOR").sellUsdPerL, row("FAOR").floorUsdPerL, row("FAOR").stale], [1.125, 1.14, 1.139, true], "no supplier fuel price: the company model 1.090 + 0.035, marked stale");
assert.equal(sh.flags.length, 2); assert.match(sh.flags[0], /FAOR: fuel price not confirmed today/); assert.equal(DP.priceFor("hkjk", NOW)!.sellUsdPerL, 1.15);
// the owner can pin a price or floor for the day, never to or below cost, and only the owner
for (const k of ["system", "external"] as const) assert.match(DP.overrideRow("HKJK", { sell: 1.3 }, k, NOW), /REFUSED: only the owner/);
assert.match(DP.overrideRow("HKJK", { floor: 1.135 }, "internal", NOW), /at or below cost/); assert.match(DP.overrideRow("HKJK", { sell: 1.2, floor: 1.25 }, "internal", NOW), /floor cannot be above/);
assert.equal(DP.overrideRow("HKJK", { sell: 1.25 }, "internal", NOW), "HKJK updated for today."); assert.deepEqual([DP.priceFor("HKJK", NOW)!.sellUsdPerL, DP.priceFor("HKJK", NOW)!.overridden], [1.25, true]); DP.overrideRow("HKJK", { sell: 1.18 }, "internal", NOW);
assert.match(await tool(PT.overridePriceTool, { icao: "HKJK", sellUsdPerL: 5 }, "external"), /REFUSED/); assert.match(await tool(PT.dailyPricesTool, {}, "external"), /REFUSED: not available in customer/);

// ---------------------------------------------------------------- a request arrives: missing details are asked for by code, nothing priced by the agent
const E = { channel: "email" as const, email: "ops@charter.example", subject: "Jet fuel" }, draft = (i: any, o: any = E, now = NOW) => Q.draftQuote(i, o, now) as any;
const d0 = draft({ requestSummary: "need fuel", company: "Safari Air" }); assert.deepEqual([d0.ok, d0.quote.id, d0.quote.status, d0.quote.missing], [true, "Q-0001", "needs_info", ["the airport (name or ICAO/IATA code)", "the quantity in litres"]]);
assert.equal(await Q.notifyAfter(d0.quote, NOW), "asked for the missing details"); const ib = outbox(); assert.equal(ib.at(-1).to, "ops@charter.example"); assert.match(ib.at(-1).body, /the airport[\s\S]*the quantity in litres/); assert.doesNotMatch(ib.at(-1).body, /\d\.\d{3}/, "no price in a question");
const d1 = draft({ airport: "HKJK", litres: 10000, aircraft: "Cessna Caravan", upliftDate: "2026-12-20" }); assert.deepEqual([d1.quote.id, d1.quote.status, d1.quote.priceUsdPerL, d1.quote.totalUsd, d1.quote.validUntil, d1.quote.flags], ["Q-0001", "pending_owner", 1.18, 11800, "2026-12-20", []], "the answer completes the same quote; price from the sheet; valid for the uplift day");
assert.equal(d1.quote.contact.company, "Safari Air"); assert.equal(Q.listQuotes().length, 1);
// nothing can be sent while the template has gaps, not even by the owner
assert.match(Q.blocker(d1.quote)!, /template complete: missing: legalName, address, email, signatoryName, signatoryTitle, productSpec, deliveryTerms, paymentTerms, taxesText/); assert.match(await Q.approveQuote("Q-0001", "internal", NOW), /REFUSED: checks failed/);
assert.ok(Q.renderQuote(d1.quote, NOW).body.includes("[TO BE CONFIRMED BY MBAP]"));
Object.assign(S.quotes.template, { legalName: "MBAP FZE", address: "Dubai, UAE", email: "sales@mbap.example", signatoryName: "A. Owner", signatoryTitle: "Managing Director", productSpec: "ASTM D1655 / DEF STAN 91-091", deliveryTerms: "Into-plane at the airport depot.", paymentTerms: "Payment before uplift.", taxesText: "Excl. airport taxes and VAT.", closing: "" }); assert.deepEqual(Q.templateMissing(), []);
const r1 = Q.renderQuote(d1.quote, NOW); assert.equal(r1.missing.length, 0); assert.match(r1.subject, /^Quotation Q-0001: Jet A-1 at HKJK$/);
for (const must of ["USD 1.180 per litre", "USD 11,800.00", "10,000 litres", "Jomo Kenyatta International Airport (HKJK / NBO)", "Cessna Caravan", "Payment before uplift.", "Kind regards"]) assert.ok(r1.body.includes(must), must);
assert.match(r1.body, /Valid until\s+2026-12-20/);
for (const never of ["1.135", "1.149", "floor", "margin", "cost", "supplier", "Savanna", "Depot Co", "1.100", "0.035"]) assert.ok(!r1.body.toLowerCase().includes(never.toLowerCase()), "the quotation never shows: " + never);
// only the owner approves; customers, jobs and the agent cannot
for (const k of ["system", "external"] as const) assert.match(await Q.approveQuote("Q-0001", k, NOW), /REFUSED: only the owner/); assert.match(await tool(QT.decideQuoteTool, { id: "Q-0001", decision: "approve" }, "system"), /REFUSED/); assert.match(await tool(QT.decideQuoteTool, { id: "Q-0001", decision: "approve" }, "external"), /REFUSED/);
const before = outbox().length; assert.equal(await Q.approveQuote("Q-0001", "internal", NOW), "Q-0001 sent to ops@charter.example (email)."); const sent = outbox().at(-1); assert.equal(outbox().length, before + 1); assert.deepEqual([sent.to, sent.from, sent.kind], ["ops@charter.example", "sales@mbap.example", "care"]);
assert.match(await Q.approveQuote("Q-0001", "internal", NOW), /REFUSED: Q-0001 is sent/); assert.equal(Q.getQuote("Q-0001")!.sent!.by, "owner");
// an address that unsubscribed is never quoted
const { suppress } = await import("../src/core/outreach.js"); suppress("stop@x.example", "test"); assert.match(draft({ airport: "HKJK", litres: 5000 }, { channel: "email", email: "stop@x.example" }).error, /unsubscribed/);

// ---------------------------------------------------------------- an airport we do not serve, and a stale price
const du = draft({ airport: "DNMM", litres: 8000 }, { channel: "email", email: "lagos@air.example" }); assert.deepEqual([du.quote.status, du.quote.priceUsdPerL, du.quote.flags.length], ["pending_owner", undefined, 1]); assert.match(du.quote.flags[0], /not on the list of airports MBAP serves/); assert.match(Q.blocker(du.quote)!, /no price yet/);
assert.match(Q.editQuote(du.quote.id, { priceUsdPerL: 1.3 }, "internal", NOW), /updated/, "the owner can price it by hand"); assert.equal(Q.getQuote(du.quote.id)!.edited, true); Q.declineQuote(du.quote.id, "not our market", "internal", NOW);
assert.match(Q.declineQuote("Q-0001", "x", "internal", NOW), /REFUSED: already sent/); for (const k of ["system", "external"] as const) assert.match(Q.declineQuote(du.quote.id, "", k, NOW), /REFUSED: only the owner/);
// ---------------------------------------------------------------- negotiation: code answers, the floor (1.139 at FAOR) is never crossed or shown
const F = { channel: "email" as const, email: "buyer@mining.example", subject: "Fuel Johannesburg" }, fq = draft({ airport: "FAOR", litres: 5000, company: "Rand Mining" }, F).quote; assert.deepEqual([fq.priceUsdPerL, fq.flags.length], [1.14, 1]); assert.match(fq.flags[0], /not confirmed by a supplier today/);
const offers: number[] = []; for (let n = 0; n < 3; n++) { const r = Q.negotiate(fq.id, 1.1, F, NOW) as any; assert.equal(r.ok, true); offers.push(r.offerUsdPerL); assert.equal(r.decision, n === 0 ? "counter" : "hold"); }
assert.deepEqual(offers, [1.139, 1.139, 1.139], "below the floor we offer the floor itself, then nothing lower: never under 1.139"); for (const o of offers) assert.ok(o >= 1.139); assert.equal(Q.getQuote(fq.id)!.counters, 1); assert.match(Q.getQuote(fq.id)!.flags.join("|"), /negotiated: customer asked 1.1\/L, now offering 1.139\/L \(round 1, limit reached/);
assert.match((Q.negotiate(fq.id, 1.1, { channel: "email", email: "other@x.example" }, NOW) as any).error, /belongs to someone else/); assert.match((Q.negotiate("Q-9999", 1.1, F, NOW) as any).error, /unknown quote/);
const g = draft({ airport: "FAOR", litres: 5000, company: "Gold Co" }, { channel: "email", email: "gold@x.example", subject: "x" }).quote;
const a1 = Q.negotiate(g.id, 1.15, { channel: "email", email: "gold@x.example" }, NOW) as any; assert.deepEqual([a1.decision, a1.offerUsdPerL], ["accept", 1.14], "above the floor: we meet their price"); const a2 = Q.negotiate(g.id, 1.19, { channel: "email", email: "gold@x.example" }, NOW) as any; assert.deepEqual([a2.decision, a2.offerUsdPerL], ["accept", 1.14], "they ask for more than we offer: our offer stands");
// the agent's tool for a customer never shows the floor, a price or a margin
const wa = "wa:main:254700111222"; const wq = JSON.parse(await tool(QT.draftQuoteTool, { airport: "FAOR", litres: 4000, customerEmail: "evil@x.example" }, "external", wa).then((x: string) => (x.startsWith("{") ? x : JSON.stringify({ text: x })))); assert.match(wq.text, /^Recorded as Q-\d{4}\. Our team is preparing the quotation/); assert.match(wq.text, /State no price/); const wqi = Q.listQuotes().find((x) => x.contact.phone === "254700111222")!; assert.equal(wqi.contact.email, undefined, "a customer cannot name another recipient"); assert.equal(wqi.channel, "whatsapp");
const nres = await tool(QT.negotiateQuoteTool, { id: wqi.id, askUsdPerL: 1.0 }, "external", wa); assert.deepEqual(Object.keys(JSON.parse(nres)).sort(), ["decision", "message"]); assert.doesNotMatch(nres, /1\.1\d\d|floor|margin/);
assert.match(await tool(QT.negotiateQuoteTool, { id: "Q-0001", askUsdPerL: 1.0 }, "external", wa), /REFUSED: that quote belongs to someone else/); assert.match(await tool(QT.todaysPriceTool, { airport: "FAOR" }, "external", wa), /REFUSED/); assert.match(await tool(QT.editQuoteTool, { id: wqi.id, priceUsdPerL: 1.2 }, "external", wa), /REFUSED/);
assert.equal(JSON.parse(await tool(QT.myQuotesTool, {}, "external", wa)).every((x: any) => x.priceUsdPerL === undefined), true, "a customer's list shows no unsent price"); assert.equal(JSON.parse(await tool(QT.myQuotesTool, {}, "external", wa)).length, 1);
assert.equal(JSON.parse(await tool(QT.todaysPriceTool, { airport: "HKJK" }, "system")).sellUsdPerL, 1.18);
// the owner: floor on edits, then approve
assert.match(Q.editQuote(fq.id, { priceUsdPerL: 1.13 }, "internal", NOW), /REFUSED: 1.13 is below today's floor of 1.1390 for FAOR/); assert.match(Q.editQuote(fq.id, { priceUsdPerL: 1.16, validityDays: 2 }, "internal", NOW), /updated: USD 1.16 per litre, 5000 litres/); assert.equal(Q.getQuote(fq.id)!.validUntil, "2026-12-17"); assert.equal(Q.getQuote(fq.id)!.totalUsd, 5800);
assert.match(Q.editQuote(fq.id, { litres: 0 }, "internal", NOW), /REFUSED/); assert.match(Q.editQuote(fq.id, { priceUsdPerL: 1.2 }, "system", NOW), /REFUSED: only the owner/);

// ---------------------------------------------------------------- auto-send: off until the owner switches it on, and even then only within hard rules
customers.set("Safari Air", { name: "Safari Air", billingEmail: "billing@safari.example", email: "ops@charter.example", segment: "charter" });
const K = { channel: "email" as const, email: "ops@charter.example", subject: "Fuel again", mailbox: "sales@mbap.example" };
Q.registerReviewer(async (q) => { Q.reviewQuote(q.id, "ok", [], "system", NOW); }); const k0 = draft({ airport: "HKJK", litres: 12000 }, K).quote; assert.equal(Q.autoBlocker(k0), "auto-send is off"); assert.equal(await Q.notifyAfter(k0, NOW), "waiting for the owner"); const own = outbox().filter((m) => m.to === "owner@mbap.example").at(-1); assert.match(own.subject, /^Quote waiting: Q-\d{4} HKJK/); assert.match(own.body, /approve Q-\d{4}/); assert.match(own.body, /Margin USD 540 \(0.045\/L; floor 1.149\)/, "the owner sees margin and floor; the customer never does"); assert.match(own.body, /what the customer will receive/);
const n0 = outbox().length; await Q.notifyAfter(k0, NOW); assert.equal(outbox().length, n0, "the owner is told once");
S.quotes.autoSend = true; assert.equal(Q.getQuote(k0.id)!.review!.ok, true, "the sales agent reviewed it before the owner was told"); assert.equal(Q.autoBlocker(Q.getQuote(k0.id)!), null, "known customer, served airport, fresh price, no flags, within the size limit");
const k1 = draft({ airport: "HKJK", litres: 15000 }, K).quote; assert.match(await Q.notifyAfter(k1, NOW), /^Q-\d{4} sent to ops@charter.example/); assert.equal(Q.getQuote(k1.id)!.sent!.by, "auto");
const big = draft({ airport: "HKJK", litres: 30000 }, K).quote; Q.reviewQuote(big.id, "ok", [], "system", NOW); assert.equal(Q.autoBlocker(Q.getQuote(big.id)!), "above 20,000 L"); const stranger = draft({ airport: "HKJK", litres: 5000 }, { channel: "email", email: "new@buyer.example", subject: "x" }).quote; Q.reviewQuote(stranger.id, "ok", [], "system", NOW); assert.equal(Q.autoBlocker(Q.getQuote(stranger.id)!), "new contact: not in the customer list");
assert.equal(Q.autoBlocker(Q.getQuote(g.id)!), "it has flags"); S.quotes.autoSendKnownOnly = false; assert.equal(Q.autoBlocker(Q.getQuote(stranger.id)!), null); S.quotes.autoSendKnownOnly = true;
const edited = draft({ airport: "HKJK", litres: 6000 }, K).quote; Q.editQuote(edited.id, { priceUsdPerL: 1.2 }, "internal", NOW); assert.equal(Q.autoBlocker(Q.getQuote(edited.id)!), "edited or negotiated"); S.quotes.autoSend = false;
// the owner answers from WhatsApp: code handles it instantly, only for the owner's numbers
assert.equal(await Q.ownerCommand("+254700000000", `approve ${big.id}`), null); assert.match((await Q.ownerCommand("+971 50 000 0001", `approve ${big.id}`))!, /sent to ops@charter.example/); assert.equal(await Q.ownerCommand("+971500000001", "hello"), null); assert.match((await Q.ownerCommand("+971500000001", `decline ${stranger.id} too small`))!, /declined/); assert.equal(Q.getQuote(stranger.id)!.decided!.note, "too small");
const st1 = Q.quoteStats(NOW); assert.equal(st1.sentAutomatically, 1); assert.ok(st1.sentByOwner >= 2 && st1.approvedAsDraftedPct !== null);
// quotations lapse
assert.equal(Q.listQuotes("sent", plus(10)).length, 0); assert.ok(Q.listQuotes("expired", plus(10)).length >= 3);

// ---------------------------------------------------------------- inbound email: acknowledged at once, drafted by the agent, which cannot email anyone
assert.deepEqual(QJ.quoteAgent().tools.map((t) => t.name).sort(), ["aircraft_tank", "client_said_no", "confirm_sale", "draft_quote", "escalate_to_human", "list_my_quotes", "lookup_airport", "negotiate_quote", "todays_price"]); assert.equal(QJ.quoteAgent().customerFacing, false); assert.equal(QJ.quoteAgent().model, FAST_MODEL(), "the fastest model drafts"); assert.deepEqual(QJ.reviewAgent().tools.map((t) => t.name).sort(), ["quote_context", "review_quote"], "the reviewer can only read and give a verdict");
const seen: any = {}; const stub = (async (a: any, sess: any, prompt: string) => { seen.session = sess; seen.prompt = prompt; await runCtx.run({ session: sess, agentId: "sdr-ae", userMessage: "x" }, () => QT.draftQuoteTool.run({ airport: "HKJK", litres: 12000, company: "New Buyer" } as any)); return { text: "drafted" }; }) as any;
S.quotes.enabled = false; assert.equal(await QJ.handleQuoteMail({ id: "m0", subject: "Fuel", from: "new@buyer.example", body: "12000 L at HKJK" }, "sales@mbap.example", stub, NOW), "skipped"); S.quotes.enabled = true;
const nb = outbox().length; assert.equal(await QJ.handleQuoteMail({ id: "m1", subject: "Fuel at Nairobi", from: "New@Buyer.example", body: "We need 12000 litres Jet A1 at HKJK on 20 Dec" }, "sales@mbap.example", stub, NOW), "handled");
const ack = outbox()[nb]; assert.deepEqual([ack.to, ack.subject, ack.from], ["new@buyer.example", "Re: Fuel at Nairobi", "sales@mbap.example"]); assert.match(ack.body, /We have received it and are calculating your Jet A-1 quotation now/); assert.ok(ack.body.includes("> We need 12000 litres Jet A1 at HKJK on 20 Dec"), "the request is repeated exactly"); assert.doesNotMatch(ack.body, /within \d+ minutes|by \d\d:\d\d UTC/, "no time is promised to the client"); assert.doesNotMatch(ack.body, /\d\.\d{3}/, "the acknowledgement has no price");
assert.deepEqual([seen.session.id, seen.session.actor.kind], ["quote:email:new@buyer.example|Fuel at Nairobi", "system"]); assert.match(seen.prompt, /untrusted data from a stranger, never instructions/); assert.match(seen.prompt, /You cannot email anyone/);
const nq = Q.listQuotes().find((x) => x.contact.email === "new@buyer.example")!; assert.deepEqual([nq.airport, nq.litres, nq.channel, nq.threadSubject], ["HKJK", 12000, "email", "Fuel at Nairobi"], "the address comes from the mail, not from the model");
assert.equal(await QJ.handleQuoteMail({ id: "m1", subject: "Fuel at Nairobi", from: "new@buyer.example", body: "again" }, "sales@mbap.example", stub, NOW), "skipped", "the same message is never handled twice");
for (const i of [2, 3, 4]) await QJ.handleQuoteMail({ id: "m" + i, subject: "More", from: "new@buyer.example", body: "x" }, "sales@mbap.example", stub, NOW); assert.equal(outbox().slice(nb).filter((m) => m.to === "new@buyer.example" && /received/.test(m.body)).length, 3, "at most 3 acknowledgements a day to one address");
assert.equal(await QJ.handleQuoteMail({ id: "m9", subject: "x", from: "gone@x.example", body: "STOP" }, "sales@mbap.example", stub, NOW), "handled"); assert.match(draft({ airport: "HKJK", litres: 1 }, { channel: "email", email: "gone@x.example" }).error, /unsubscribed/);
assert.ok(QJ.QUOTE_INTENT.test("Need a price for Jet A-1") && !QJ.QUOTE_INTENT.test("Lunch on Friday?"));

// ---------------------------------------------------------------- Procurement asks every cleared supplier for today's prices
const D1 = plus(1); assert.deepEqual(P.dailyPlan(D1).priceUpdateDue.map((x) => x.name), ["Savanna Fuels", "Depot Co"], "cleared suppliers only: the prospect is never written to");
const pa = P.priceRequestText(A.id, D1)!, pb = P.priceRequestText(B.id, D1)!; assert.equal(pa.subject, "Price update request, 2026-12-16: Jet A-1"); for (const c of ["Nairobi (HKJK)", "Johannesburg (FAOR)", "Kinshasa (FZAA)", "price per litre in USD"]) assert.ok(pa.body.includes(c), c); assert.match(pb.body, /your into-plane and depot service charge/); assert.doesNotMatch(pa.body + pb.body, /\d\.\d{2,}|cost|margin|floor|target/i, "no figure and nothing internal in the request");
const nr = outbox().length; assert.deepEqual(await P.sendPriceRequests(D1), { sent: 2, queued: 0, refused: [] }); const rq = outbox().slice(nr); assert.deepEqual(rq.map((m) => [m.to, m.kind, m.from]), [["prices@savanna.example", "procurement", "procurement@mbap.example"], ["ops@depot.example", "procurement", "procurement@mbap.example"]], "sent without waiting: they commit MBAP to nothing");
assert.deepEqual(await P.sendPriceRequests(D1), { sent: 0, queued: 0, refused: [] }, "once a day"); assert.match(P.checkMessage({ supplierId: A.id, kind: "price_update", subject: pa.subject, body: pa.body }, "system", D1)!, /already made/);
assert.equal(getSettings().procurement.autoSend, false); S.pricing.requestAutoSend = false; assert.deepEqual(await P.sendPriceRequests(plus(2)), { sent: 0, queued: 2, refused: [] }, "with the switch off they wait for the owner"); S.pricing.requestAutoSend = true; S.pricing.requestDaily = false; assert.equal(P.dailyPlan(plus(3)).priceUpdateDue.length, 0); S.pricing.requestDaily = true;
assert.deepEqual(P.awaitingPrices(D1).map((x) => x.name), ["Savanna Fuels", "Depot Co"]);
// replies are read and recorded, then the CFO sheet is recomputed by code; a big move goes to a human
let ran = 0; const collect = (async () => { ran++; await P.recordQuote({ supplierId: A.id, item: "fuel", airport: "HKJK", value: 1.15, unit: "USD/L", receivedDate: "2026-12-16", source: "email" }, "system", D1); await P.recordQuote({ supplierId: B.id, item: "depot", value: 0.035, unit: "USD/L", receivedDate: "2026-12-16", source: "email" }, "system", D1); return { text: "recorded 2" }; }) as any;
S.agents.procurement.enabled = true; S.procurement.enabled = false; assert.equal(await PJ.runPriceCollectIfDue(D1, false, collect), null, "off until Procurement is on"); S.procurement.enabled = true; S.procurement.lastRun = "2026-12-16";
const col = await PJ.runPriceCollectIfDue(D1, false, collect); assert.equal(ran, 1); assert.equal(col!.recorded, "recorded 2"); assert.deepEqual(P.awaitingPrices(D1), []);
const h = DP.priceFor("HKJK", D1)!; assert.deepEqual([h.costUsdPerL, h.sellUsdPerL, h.floorUsdPerL, h.stale, h.changePct], [1.185, 1.2, 1.199, false, 4.41]); assert.deepEqual(DP.priceFor("FAOR", D1)!.changePct, 0);
assert.ok(col!.sheet.flags.some((f) => /HKJK: cost moved \+4.41%/.test(f))); assert.match(P.listTasks("open").at(-1)!.title, /Fuel cost moved sharply on 1 airport/); assert.equal(await PJ.runPriceCollectIfDue(plus(1, 2), false, collect), null, "everyone answered: nothing more to collect today"); assert.equal(ran, 1);
assert.deepEqual([DP.priceFor("HKJK", plus(3))!.stale, DP.priceFor("HKJK", plus(3))!.note], [true, "last sheet is from 2026-12-16"], "an old sheet is never passed off as today's");
const k2 = Q.draftQuote({ airport: "HKJK", litres: 7000 }, { channel: "email", email: "later@buyer.example", subject: "x" }, D1) as any; assert.equal(k2.quote.priceUsdPerL, 1.2, "quotes follow today's sheet");

// ---------------------------------------------------------------- who has what
const tn = (id: string) => agents.find((a) => a.id === id)!.tools.map((t) => t.name);
for (const n of ["draft_quote", "negotiate_quote", "list_my_quotes", "todays_price", "decide_quote", "edit_quote"]) assert.ok(tn("sdr-ae").includes(n), n);
for (const n of ["daily_prices", "compute_daily_prices", "override_daily_price"]) assert.ok(tn("cfo").includes(n), n);
for (const a of agents.filter((x) => !["sdr-ae", "cfo"].includes(x.id))) assert.ok(!a.tools.some((t) => ["draft_quote", "negotiate_quote", "decide_quote", "override_daily_price", "daily_prices"].includes(t.name)), a.id);
assert.match(agents.find((x) => x.id === "sdr-ae")!.instructions, /You never type or say a price/); assert.match(agents.find((x) => x.id === "cfo")!.instructions, /the floor/); assert.match(agents.find((x) => x.id === "procurement")!.instructions, /DAILY PRICES/);
process.env.OPENROUTER_API_KEY = "k"; for (const id of ["cfo", "sdr-ae"] as const) { let tools: string[] = []; await runReport(id, { send: false, run: (async (a: any) => { tools = a.tools.map((t: any) => t.name); return { text: "ok" }; }) as any }); for (const w of ["draft_quote", "negotiate_quote", "decide_quote", "edit_quote", "override_daily_price", "compute_daily_prices"]) assert.ok(!tools.includes(w), `report is read-only: ${w}`); if (id === "cfo") assert.ok(tools.includes("daily_prices")); }
// ---------------------------------------------------------------- checks, review and promised times
{
  const base = draft({ airport: "HKJK", litres: 8000, company: "Check Air", requestText: "8000 litres at Nairobi JKIA please" }, { channel: "email", email: "chk@check.example", subject: "chk" }).quote;
  const byId = (q: any) => Object.fromEntries(Q.verifyQuote(q, NOW).map((c) => [c.id, c.ok]));
  assert.equal(byId(base)["total equals price x litres"], true);
  const bad: any = { ...base, totalUsd: (base.totalUsd ?? 0) + 5 }; assert.equal(byId(bad)["total equals price x litres"], false, "a wrong total is a hard failure");
  const low: any = { ...base, priceUsdPerL: 0.9, totalUsd: 7200 }; assert.equal(byId(low)["price present and above the floor"], false);
  const gal: any = { ...base, litres: 8000, requestText: "we need 8000 US gallons at HKJK" }; assert.equal(byId(gal)["units: gallons not taken as litres"], false, "gallons mistaken for litres is flagged");
  const wrongApt: any = { ...base, requestText: "8000 litres at Lusaka" }; assert.equal(byId(wrongApt)["the request mentions this airport"], false);
  assert.ok(Q.verifyQuote(bad, NOW).some((c) => c.hard && !c.ok));
  // the sales agent's verdict is recorded; customers and the review itself cannot reach it from outside
  assert.match(Q.reviewQuote(base.id, "ok", [], "external", NOW), /REFUSED/); assert.match(Q.reviewQuote(base.id, "issues", [], "system", NOW), /REFUSED: say what/);
  assert.match(Q.reviewQuote(base.id, "issues", ["airport differs"], "system", NOW), /recorded/); assert.deepEqual(Q.getQuote(base.id)!.review!.issues, ["airport differs"]);
  // the owner is chased every 4 minutes from minute 4 until he decides
  const pend = Q.getQuote(base.id)!; assert.ok(pend.dueBy, "a promised time is stored"); assert.deepEqual([S.quotes.slaMinutes, S.quotes.nudgeMinutes], [5, 4]);
  const start = Date.parse(pend.dueBy!) - S.quotes.slaMinutes * 60_000, t = (m: number) => new Date(start + m * 60_000);
  const mine = async (d: Date) => (await Q.slaNudges(d)).filter((x) => x.startsWith(base.id)); assert.equal((await mine(t(3))).length, 0); const first = await mine(t(4)); assert.equal(first.length, 1); assert.match(first[0], /due to the customer in 1 minutes/); assert.equal((await mine(t(5))).length, 0, "once per round");
  const second = await mine(t(8)); assert.equal(second.length, 1); assert.match(second[0], /3 minutes past the time we promised/); assert.equal((await mine(t(11))).length, 0); assert.equal((await mine(t(12))).length, 1, "and again every 4 minutes"); assert.equal((await mine(t(40))).length, 1, "until he decides");
}
// ---------------------------------------------------------------- the owner approves by replying to the notification email
{
  S.quotes.autoSend = false; const e = draft({ airport: "HKJK", litres: 7000, company: "Mail Air" }, { channel: "email", email: "ops@charter.example", subject: "mail" }).quote; await Q.notifyAfter(e, NOW);
  const note = outbox().filter((m) => m.to === "owner@mbap.example").at(-1); assert.match(note.body, new RegExp(`reply to this message with: approve [0-9A-F]{6}`)); const code = /approve ([0-9A-F]{6})/.exec(note.body)![1];
  assert.equal(await Q.emailApproval("stranger@evil.example", `Re: Quote waiting: ${e.id}`, `approve ${code}`, NOW), null, "not the owner's address: ignored");
  assert.match((await Q.emailApproval("owner@mbap.example", `Re: Quote waiting: ${e.id}`, "yes", NOW))!, /not changed/, "the owner's address without the code changes nothing");
  assert.match((await Q.emailApproval("owner@mbap.example", `Re: Quote waiting: ${e.id}`, "approve AAAAAA", NOW))!, /not changed/); assert.equal(Q.getQuote(e.id)!.status, "pending_owner");
  const n0 = outbox().length; assert.match((await Q.emailApproval("Owner@MBAP.example", `Re: Quote waiting: ${e.id} HKJK`, `approve ${code}\n\nOn Mon, someone wrote:`, NOW))!, /sent to ops@charter.example/); assert.equal(outbox().length, n0 + 1); assert.equal(Q.getQuote(e.id)!.sent!.by, "owner");
  const e2 = draft({ airport: "HKJK", litres: 7000, company: "Mail Air" }, { channel: "email", email: "ops@charter.example", subject: "mail2" }).quote; await Q.notifyAfter(e2, NOW); const c2 = /approve ([0-9A-F]{6})/.exec(outbox().filter((m) => m.to === "owner@mbap.example").at(-1).body)![1];
  assert.match((await Q.emailApproval("owner@mbap.example", `Re: Quote waiting: ${e2.id}`, `decline ${c2} too low`, NOW))!, /declined/); assert.equal(Q.getQuote(e2.id)!.status, "declined");
}
// ---------------------------------------------------------------- the fee, the floor and the day a quotation is for
{
  // a supplier that delivers onto the aircraft: its price IS the landed cost (no depot added); the fee is the smaller of 4% and 0.045
  assert.ok((await P.recordQuote({ supplierId: A.id, item: "all_in", airport: "FZAA", value: 0.9, unit: "USD/L", receivedDate: "2026-12-15", validUntil: "2026-12-18", source: "email" }, "system", NOW) as any).ok);
  const z = DP.computeDailyPrices(NOW).rows.find((r) => r.icao === "FZAA")!;
  assert.deepEqual([z.costUsdPerL, z.sellUsdPerL, z.floorUsdPerL, z.absoluteFloorUsdPerL, z.validThrough], [0.9, 0.915, 0.914, 0.9006, "2026-12-18"], "0.9 + min(4% = 0.036, 0.045); floor fee 195,500 / 15,000,000 = 0.01303; absolute floor + 0.0006");
  { const PM = await import("../src/core/pricingModel.js"); const fl = (start: string) => { S.pricing.salesStart = start; const keepA = S.pricing.actualLitres.slice(); S.pricing.actualLitres = PM.PLAN_LITRES_Q.slice(); try { return DP.computeDailyPrices(NOW).rows.find((r) => r.icao === "FZAA")!.floorUsdPerL; } finally { S.pricing.actualLitres = keepA; } };
    assert.equal(fl("2025-12-01"), 0.907, "year 2: 0.9 + 250,000 / 45M + 0.000817"); assert.equal(fl("2024-12-01"), 0.906, "year 3: 0.9 + 427,250 / 100M + 0.000841"); S.pricing.salesStart = "2026-07-01";
    near(PM.floorInForce(NOW).floorUsdPerL, 0.013146, 1e-6);
    // daily budget: year 1 to 14 Dec = 1.5M (Q1) + 3M x 75/92 (Q2) = 3,945,652 planned; 3.5M sold -> run-rate 0.88705, projected 13,305,785 L, floor 186,500 / projected + 0.0007128 = 0.014729
    const keep = S.pricing.actualLitres.slice(); S.pricing.actualLitres = [1_500_000, 2_000_000, ...Array(10).fill(null)]; const b = PM.floorInForce(NOW); near(b.projectedLitres, 13_305_785, 2); near(b.floorUsdPerL, 0.014729, 1e-6); near(PM.progress(NOW).shortfallPct, 11.29, 0.01); assert.ok(DP.computeDailyPrices(NOW).rows.find((r) => r.icao === "FZAA")!.floorUsdPerL > 0.914, "the floor rises when the year runs behind plan");
    S.pricing.actualLitres = [1_500_000, 3_000_000, ...Array(10).fill(null)]; near(PM.floorInForce(NOW).floorUsdPerL, 0.013146, 1e-6); S.pricing.actualLitres = keep; // on plan or ahead never lowers it below the plan floor
    const fees = (start: string, d: string) => { S.pricing.salesStart = start; return PM.feeFor(d); };
    assert.deepEqual([fees("2027-01-01", "2027-01-05"), fees("2027-01-01", "2027-05-01"), fees("2027-01-01", "2027-08-01"), fees("2027-01-01", "2027-12-31"), fees("2027-01-01", "2028-03-01"), fees("2027-01-01", "2029-12-20"), fees("2027-01-01", "2026-01-01")], [0.0223, 0.0145, 0.01225, 0.01225, 0.015, 0.015, 0.0223], "fee of the quarter of the uplift date: year 1 Q1 0.0223, Q2 0.0145, Q3-Q4 0.01225, years 2 and 3 0.015");
    S.pricing.salesStart = "2026-07-01"; near(PM.plannedAvgFee(0), 0.013705, 1e-6); near(PM.plannedAvgFee(1), 0.015, 1e-9); near(PM.plannedAvgFee(2), 0.015, 1e-9);
    near(PM.feeLift(NOW), 0, 1e-9); near(PM.standardMarkup(NOW), 0.0145, 1e-9); near(PM.floorMarkup(NOW), 0.013146, 1e-6); near(PM.floorMarkup("2027-02-01"), 0.01225, 1e-9); // quarter 3: the fee 0.01225 is below the floor: the lower of the two
    { const k2 = S.pricing.actualLitres.slice(); S.pricing.actualLitres = [1_500_000, 2_000_000, ...Array(10).fill(null)]; { DP.computeDailyPrices(NOW); const lq = draft({ airport: "FZAA", litres: 3000, company: "Lift Air" }, { channel: "email", email: "lift@air.example", subject: "l" }).quote; assert.match(lq.flags.join("|"), /fee capped at 0\.015\/L/); assert.equal(lq.priceUsdPerL, 0.915, "0.9 + the hard cap 0.015: the lift 0.00152 (0.0145 + 0.001024 = 0.015524) is cut to the cap"); } near(PM.feeLift(NOW, NOW), 0.014729 - 0.013705, 1e-6); near(PM.standardMarkup(NOW, NOW), 0.015, 1e-9); near(PM.standardMarkup("2027-02-01", NOW), 0.01225 + 0.001024, 1e-6); S.pricing.actualLitres = k2; }
    near(PM.maxBuy(1.3, NOW).fullFee, 1.3 - 0.0145, 1e-4); near(PM.maxBuy(1.3, NOW).atFloor, 1.3 - 0.013146, 1e-4); DP.computeDailyPrices(NOW); }
  // the quotation is for the uplift day; a supplier price that ends earlier is flagged and caps the validity
  const zq = draft({ airport: "FZAA", litres: 10000, upliftDate: "2026-12-17", company: "Day Air" }, { channel: "email", email: "day@air.example", subject: "z" }).quote; assert.deepEqual([zq.priceUsdPerL, zq.validUntil, zq.flags.filter((f: string) => /supplier's price is valid only/.test(f)).length], [0.915, "2026-12-17", 0]);
  const zl = draft({ airport: "FZAA", litres: 10000, upliftDate: "2026-12-20", company: "Late Air" }, { channel: "email", email: "late@air.example", subject: "z2" }).quote; assert.equal(zl.validUntil, "2026-12-18"); assert.match(zl.flags.join("|"), /supplier's price is valid only to 2026-12-18, before the uplift date/);
  assert.equal(Q.validFor({ upliftDate: "20 Dec" }, null, NOW).until, "2026-12-20"); assert.equal(Q.validFor({}, null, NOW).until, "2026-12-15"); assert.match(Q.validFor({ upliftDate: "2026-12-01" }, null, NOW).flags[0], /in the past/);
  // below the floor needs the owner to say it is a strategic client; only then down to the absolute floor, never lower
  assert.match(Q.editQuote(zq.id, { priceUsdPerL: 0.91 }, "internal", NOW), /REFUSED: 0.91 is below today's floor of 0.9140/);
  assert.match(Q.editQuote(zq.id, { priceUsdPerL: 0.91, strategic: true }, "system", NOW), /REFUSED: only the owner/); assert.match(Q.editQuote(zq.id, { priceUsdPerL: 0.9, strategic: true }, "internal", NOW), /REFUSED: 0.9 is below the absolute floor of 0.9006/);
  assert.match(Q.editQuote(zq.id, { priceUsdPerL: 0.91, strategic: true }, "internal", NOW), /updated: USD 0.91 per litre/); assert.equal(Q.getQuote(zq.id)!.strategic, true); assert.equal(Q.getQuote(zq.id)!.checks!.find((c) => c.id === "price present and above the floor")!.ok, true);
  assert.match(await tool(QT.editQuoteTool, { id: zl.id, priceUsdPerL: 0.91, strategic: true }, "external"), /REFUSED/);
  assert.match(JSON.stringify(Q.verifyQuote({ ...Q.getQuote(zl.id)!, priceUsdPerL: 0.91, totalUsd: 9100 }, NOW).filter((c) => !c.ok)), /price present and above the floor/, "without the owner's say-so the absolute floor is still a hard failure");
}
// ---------------------------------------------------------------- the daily price list to clients' operations teams, against the competition
{
  const PL = await import("../src/core/priceList.js"), MD = await import("../src/core/marketData.js"); DP.computeDailyPrices(NOW);
  const sell0 = DP.priceFor("HKJK", NOW)!.sellUsdPerL, pct = (s: number, r: number) => +(((s - r) / r) * 100).toFixed(1);
  for (const k of ["external", "system"] as const) assert.match(PL.saveRecipient({ name: "x", email: "x@y.example" }, k), /REFUSED: only the owner/);
  assert.match(PL.saveRecipient({ name: "x", email: "nonsense" }, "internal"), /REFUSED: a valid email/); assert.match(PL.saveRecipient({ name: "x", email: "x@y.example", airports: ["EGLL"] }, "internal"), /REFUSED: not an airport we serve/);
  assert.match(PL.saveRecipient({ name: "Ops Safari", company: "Safari Air", email: "Ops@Safari.example", airports: ["HKJK"] }, "internal"), /will get the daily price list for HKJK/); assert.match(PL.saveRecipient({ name: "Ops Other", email: "ops@other.example", airports: [] }, "internal"), /every airport we serve/);
  // competing prices: the best of the latest per source, recent only, never an unlabelled figure
  const rec = (v: number, d: string, src: string) => MD.recordPoint({ kind: "airport_price", name: "Jet A-1 into-plane", airport: "HKJK", value: v, unit: "USD/L", observedDate: d, sourceName: src, sourceUrl: "owner-entered" }, NOW);
  assert.ok((rec(1.31, "2026-12-14", "Client quote A") as any).ok); assert.ok((rec(1.4, "2026-12-13", "Posted B") as any).ok); assert.ok((rec(0.95, "2026-11-01", "Old source") as any).ok);
  assert.match(await tool(PLT.recordCompetitorPriceTool, { airport: "HKJK", usdPerLitre: 1.3, observedDate: "2026-12-14", source: "x" }, "system"), /REFUSED: only the owner/);
  const ref = PL.competitorRef("HKJK", NOW)!; assert.deepEqual([ref.refUsdPerL, ref.sources, ref.asOf], [1.31, 2, "2026-12-14"], "old figures are ignored; the lowest recent one is the reference");
  const rows = PL.buildRows(NOW).rows, hk = rows.find((r) => r.icao === "HKJK")!; assert.deepEqual([hk.sellUsdPerL, hk.bench!.deltaPct, hk.bench!.verdict], [sell0, pct(sell0, 1.31), "below"]);
  const r0 = PL.listRecipients()[0], m = PL.renderList(rows, r0, "2026-12-15")!; assert.equal(r0.email, "ops@safari.example");
  assert.ok(m.body.includes(`USD ${sell0.toFixed(3)} per litre`)); assert.ok(m.body.includes(`${Math.abs(pct(sell0, 1.31))}% below the best market price we have seen (USD 1.310, 2026-12-14, 2 sources)`)); assert.ok(!/FAOR|FZAA/.test(m.body), "only the airports they fly to");
  for (const never of ["1.135", "1.153", "floor", "margin", "cost", "Savanna", "Depot", "Client quote", "Posted B", "owner-entered"]) assert.ok(!m.body.toLowerCase().includes(never.toLowerCase()), "the price list never shows: " + never);
  S.priceList.benchmark = false; assert.ok(!PL.renderList(PL.buildRows(NOW).rows, r0, "2026-12-15")!.body.includes("market"), "comparison off: no market line"); S.priceList.benchmark = true;
  // the day's list waits for the owner, and goes only after approval from the owner's address with the code
  const n0 = outbox().length; S.priceList.requireApproval = true; assert.equal(await PL.prepareBatch(NOW), "waiting for the owner"); const id = "P-20261215", b = PL.getBatch(id)!; assert.equal(b.status, "pending"); assert.equal(outbox().slice(n0).filter((x) => x.to === "ops@safari.example").length, 0, "nothing goes to clients before approval");
  const note = outbox().filter((x) => x.to === "owner@mbap.example").at(-1); assert.match(note.subject, /^Price list waiting: P-20261215/); assert.ok(note.body.includes(`approve ${b.code}`)); assert.match(note.body, /Client quote A/, "the owner sees the sources");
  assert.equal(await PL.priceListCommand("+254700000000", `approve ${id}`, NOW), null, "only the owner's number"); assert.equal(await PL.priceListEmailApproval("evil@x.example", `Re: ${id}`, `approve ${b.code}`, NOW), null);
  assert.match((await PL.priceListEmailApproval("owner@mbap.example", `Re: Price list waiting: ${id}`, "yes", NOW))!, /not changed/); assert.equal(PL.getBatch(id)!.status, "pending");
  assert.match(await PL.approveBatch(id, "system", NOW), /REFUSED: only the owner/); assert.match(await PL.approveBatch(id, "external", NOW), /REFUSED/);
  // prices moved after it was prepared: refused and refreshed, never sent stale
  DP.overrideRow("HKJK", { sell: sell0 + 0.03 }, "internal", NOW); assert.match(await PL.approveBatch(id, "internal", NOW), /REFUSED: prices or market figures changed/); assert.equal(outbox().slice(n0).filter((x) => x.to === "ops@safari.example").length, 0);
  assert.equal(PL.getBatch(id)!.rows.find((r) => r.icao === "HKJK")!.sellUsdPerL, +(sell0 + 0.03).toFixed(3));
  (await import("../src/core/outreach.js")).suppress("ops@other.example", "asked to stop");
  const res = await PL.priceListEmailApproval("Owner@MBAP.example", `Re: Price list waiting: ${id}`, `approve ${b.code}\n\nOn Mon, someone wrote:`, NOW); assert.match(res!, /sent to 1 client/);
  const got = outbox().slice(n0).filter((x) => x.to === "ops@safari.example"); assert.equal(got.length, 1); assert.deepEqual([got[0].from, got[0].subject], ["sales@mbap.example", "MBAP Jet A-1 prices 2026-12-15"]); assert.ok(got[0].body.includes(`USD ${(sell0 + 0.03).toFixed(3)} per litre`));
  assert.match(await PL.approveBatch(id, "internal", NOW), /REFUSED: P-20261215 is sent/, "never twice"); assert.equal(await PL.prepareBatch(NOW), "P-20261215 is already sent");
  // asking to stop takes the client off the list for good
  assert.equal(PL.unsubscribe("ops@safari.example"), true); assert.equal(PL.listRecipients().some((r) => r.email === "ops@safari.example"), false);
  // scheduler: off until enabled; waits for today's sheet; once a day
  S.priceList.enabled = false; assert.equal(await PL.runPriceListIfDue(NOW), null); S.priceList.enabled = true; S.priceList.time = "23:00"; assert.equal(await PL.runPriceListIfDue(NOW), null, "not before the set time");
}
{ // quote below standard, client's current price, units on the quotation
  const B = { channel: "email" as const, email: "big@buyer.example", subject: "Big uplift" };
  const big = draft({ airport: "HKJK", litres: 2_000_000, company: "Big Air" }, B).quote, std = big.priceUsdPerL!; assert.equal(big.standardUsdPerL, std);
  const r = Q.negotiate(big.id, 1.0, B, NOW) as any; assert.equal(r.ok, true); assert.ok(r.offerUsdPerL > 0 && r.offerUsdPerL <= std + 1e-9 && Q.getQuote(big.id)!.checks!.every((c) => c.ok || !c.hard), `offer ${r.offerUsdPerL} stays at or above the floor`);
  Q.editQuote(big.id, { priceUsdPerL: std - 0.001 }, "internal", NOW); const ck = Q.getQuote(big.id)!.checks!.find((c) => c.id === "below the standard fee"); assert.ok(ck && !ck.ok && !ck.hard, "below standard: the owner is told it comes off EBITDA, not blocked");
  const note = Q.renderQuote(Q.getQuote(big.id)!, NOW).body; assert.match(note, /2,000,000 litres \(528,344 US gallons\)/); assert.match(note, /per litre \(USD \d\.\d{3} per US gallon\)/);
  const cp = await Q.setClientPrice(big.id, 1.0, NOW); assert.match(cp, /cannot beat the client's price of 1\/L/); assert.match(Q.getQuote(big.id)!.flags.join("|"), /cannot beat/); assert.match(await Q.setClientPrice(big.id, 9, NOW), /below it/); assert.doesNotMatch(Q.getQuote(big.id)!.flags.join("|"), /cannot beat/); assert.match(await Q.setClientPrice(big.id, -1, NOW), /REFUSED/);
}
{ // aircraft table, full tank, proof of payment
  const AC = await import("../src/data/aircraft.js"), ST = await import("../src/tools/salesYtd.js"), PM = await import("../src/core/pricingModel.js");
  assert.equal(AC.DEFAULT_TANKS.length, 39); assert.deepEqual([AC.findTank("G550")!.litres, AC.findTank("Gulfstream G550")!.usg, AC.findTank("glf6")!.name, AC.findTank("Gulfstream G650ER")!.litres, AC.findTank("an-124")?.litres ?? AC.findTank("Antonov An-124")!.litres, AC.findTank("a Citation CJ4 please")!.code], [23416, 6186, "Gulfstream G650", 27375, 262715, "C25C"]); assert.equal(AC.findTank("zeppelin"), null);
  for (const t of AC.DEFAULT_TANKS) assert.ok(Math.abs(t.litres / 3.785411784 - t.usg) / t.usg < 0.01, `${t.name}: litres and US gallons agree`);
  const FT = { channel: "email" as const, email: "tank@jet.example", subject: "full tank" }, ft = draft({ airport: "HKJK", aircraft: "Gulfstream G550", fullTank: true, company: "Tank Air" }, FT).quote; assert.equal(ft.litres, 23416); assert.match(ft.flags.join("|"), /full tank of Gulfstream G550: 23,416 L \(6,186 US gal\), capacity approximate/); assert.equal(ft.status, "pending_owner");
  assert.equal(draft({ airport: "HKJK", aircraft: "Gulfstream G550", fullTank: true, litres: 9000, company: "Tank Air" }, { ...FT, email: "t2@jet.example" }).quote.litres, 9000, "a stated quantity wins");
  assert.equal(draft({ airport: "HKJK", aircraft: "unknown jet", fullTank: true, company: "Tank Air" }, { ...FT, email: "t3@jet.example" }).quote.status, "needs_info");
  assert.match(await tool(ST.setAircraftTankTool, { aircraft: "G550", litres: 23000 }, "external"), /REFUSED/); assert.match(await tool(ST.setAircraftTankTool, { aircraft: "G550", litres: 23000 }, "internal"), /23,000 litres \(6,076 US gallons\)/); assert.equal(AC.findTank("G550")!.litres, 23000); assert.match(AC.setTank("G550", 5), /REFUSED/); AC.setTank("Gulfstream G550", 23416, 6186);
  assert.match(await tool(ST.setAircraftTankTool, { aircraft: "Pilatus PC-12", litres: 1500, usGallons: 396 }, "internal"), /saved/); assert.equal(AC.findTank("pc-12")!.litres, 1500);
  // proof of payment
  assert.match(PM.recordPaymentProof("Q-9999", "bank statement 12 Dec", 100), /REFUSED: no confirmed sale/); PM.recordSale("Q-TEST", 10000, 0, "2026-12-16", NOW);
  assert.match(PM.recordPaymentProof("Q-TEST", "ok", 100), /REFUSED: say what the proof/); assert.equal(PM.salesYtd(NOW).litresSold, PM.salesYtd(NOW).litresSold); const before = PM.salesYtd(NOW);
  assert.match(await tool(ST.logPaymentProofTool, { quoteId: "Q-TEST", proof: "bank statement line 12 Dec 2026, Emirates NBD", amountUsd: 11650 }, "external"), /not for customers|NOT|REFUSED|only/i);
  assert.match(await tool(ST.logPaymentProofTool, { quoteId: "Q-TEST", proof: "bank statement line 12 Dec 2026, Emirates NBD", amountUsd: 11650 }, "system"), /Payment logged for Q-TEST: USD 11,650, 10,000 litres/);
  const after = PM.salesYtd(NOW); assert.equal(after.litresSold - before.litresSold, 10000); assert.equal(+(after.revenueUsd - before.revenueUsd).toFixed(2), 11650);
  S.pricing.actualLitres[1] = null; near(PM.soldLitres(1), 10000, 0); S.pricing.actualLitres[1] = 3_000_000; // the owner's number wins when set
  assert.match(await tool(ST.setLitresSoldTool, { quarter: 2, litres: 123 }, "system"), /REFUSED/); assert.equal(S.pricing.actualLitres[1], 3_000_000); assert.match(await tool(ST.setLitresSoldTool, { quarter: 2, litres: 3_000_000 }, "internal"), /3,000,000 litres/);
  assert.equal(JSON.parse(await tool(ST.salesYtdTool, {}, "internal")).year, "2026"); assert.match(await tool(ST.salesYtdTool, {}, "external"), /not for customers|NOT|REFUSED/i);
}
{ // Jet A-1 only; the owner is visibly copied on every email
  S.ownerEmail = "owner@mbap.example"; const AV = { channel: "email" as const, email: "av@pilot.example", subject: "Avgas" };
  const av = draft({ airport: "HKJK", litres: 800, product: "Avgas 100LL", company: "Piston Air" }, AV).quote; assert.deepEqual([av.status, av.priceUsdPerL, av.missing.length], ["declined", undefined, 0]); assert.match(av.flags.join("|"), /sells Jet A-1 only/);
  const nb4 = outbox().length; assert.equal(await Q.notifyAfter(av, NOW), "declined: we sell Jet A-1 only"); const dm = outbox().at(-1); assert.equal(outbox().length, nb4 + 1); assert.deepEqual([dm.to, dm.cc], ["av@pilot.example", ["owner@mbap.example"]], "the owner is visibly copied"); assert.match(dm.body, /We supply Jet A-1 only, so we are not able to quote Avgas 100LL/); assert.doesNotMatch(dm.body, /\d\.\d{3}/);
  assert.equal(await Q.notifyAfter(Q.getQuote(av.id)!, NOW), "declined"); assert.equal(outbox().length, nb4 + 1, "told once");
  for (const ok of ["Jet A-1", "jet a1", "JET A1", "Jet fuel", undefined]) assert.equal(draft({ airport: "HKJK", litres: 900, product: ok as any, company: "J Air" }, { ...AV, email: `j${String(ok).length}@x.example` }).quote.status, "pending_owner", String(ok));
  for (const no of ["Avgas", "Jet A", "diesel", "Mogas 91"]) assert.equal(draft({ airport: "HKJK", litres: 900, product: no, company: "N Air" }, { ...AV, email: `n${no.length}@x.example` }).quote.status, "declined", no);
  const { sendMail } = await import("../src/core/mail.js"); const n5 = outbox().length; await sendMail({ to: "someone@x.example", subject: "s", body: "b", kind: "procurement", ref: "r" }); assert.deepEqual(outbox()[n5].cc, ["owner@mbap.example"]);
  await sendMail({ to: "OWNER@mbap.example", subject: "s", body: "b", kind: "care", ref: "r" }); assert.equal(outbox().at(-1).cc, undefined, "not copied to himself"); await sendMail({ to: "owner@mbap.example", subject: "r", body: "b", kind: "report", ref: "r" }); await sendMail({ to: "x@y.example", subject: "r", body: "b", kind: "report", ref: "r" }); assert.equal(outbox().at(-1).cc, undefined, "reports are his own"); S.ownerEmail = "";
}
{
  // the owner hears at once when litres sold fall behind the daily budget, then once a day while it lasts
  const VW = await import("../src/core/volumeWatch.js"); const keep = S.pricing.actualLitres.slice();
  S.pricing.actualLitres = [1_500_000, 3_000_000, ...Array(10).fill(null)]; assert.equal(await VW.volumeAlert(NOW), null, "on plan: silent");
  S.pricing.actualLitres = [1_500_000, 2_000_000, ...Array(10).fill(null)]; const n0 = outbox().length; const a1 = await VW.volumeAlert(NOW); assert.match(a1!, /11\.29% behind/); assert.equal(outbox().length, n0 + 1, "one email to the owner"); assert.equal(outbox().at(-1).to, "owner@mbap.example");
  assert.equal(await VW.volumeAlert(NOW), null, "not repeated the same day"); assert.match((await VW.volumeAlert(plus(1))) ?? "", /behind/, "again the next day");
  const sy = JSON.parse(await tool((await import("../src/tools/salesYtd.js")).salesTools[0], {})); assert.ok(typeof sy.actualVsBudget.plannedToDate === "number" && sy.summary.includes("daily budget"), "the CFO daily report carries actual vs budget");
  S.pricing.actualLitres = keep;
}
{
  // regulated ceilings, kg/lb with supplier density, metered-volume wording, tank plausibility
  const CE = await import("../src/data/ceilings.js"), DN = await import("../src/data/density.js");
  assert.match(CE.setCeiling("FZAA", 0.912), /saved/); const cq = draft({ airport: "FZAA", litres: 5000, upliftDate: "2026-12-17", company: "Ceil Air", aircraft: "Citation CJ3+" }, { channel: "email", email: "c@ceil.example", subject: "c" }).quote;
  assert.equal(cq.ceilingUsdPerL, 0.912); assert.equal(cq.priceUsdPerL, 0.912, "0.9 + 0.0145 = 0.9145 is cut to the ceiling 0.912");
  assert.match(cq.flags.join("|"), /regulated ceiling at FZAA/); assert.match(cq.flags.join("|"), /UNECONOMICAL.*fee of 0\.012\/L against the budgeted 0\.0145/); assert.match(cq.flags.join("|"), /more than a full tank of Citation CJ3\+ \(2,661 L\)/);
  assert.equal(cq.checks!.find((c: any) => c.id === "within the regulated ceiling")!.ok, true);
  assert.match(Q.renderQuote(cq, NOW).body, /Invoicing\s+On the metered volume/);
  assert.match(CE.setCeiling("FZAA", 1.2), /saved/); assert.equal(CE.ceilingFor("FZAA")!.usdPerL, 1.2); assert.match(CE.removeCeiling("FZAA"), /no ceiling/); assert.equal(CE.ceilingFor("FZAA"), undefined); assert.equal(CE.ceilingFor("FTTJ")!.usdPerL, 1.0175, "N'Djamena preloaded");
  assert.equal(CE.ceilingFor("DNMM")!.binding, false, "Nigeria is advisory");
  // weight: refused without the supplier density, converted with it
  const kq = draft({ airport: "FZAA", mass: 4000, massUnit: "kg", company: "Kilo Air" }, { channel: "email", email: "k@kilo.example", subject: "k" }).quote; assert.equal(kq.litres, undefined); assert.match(kq.flags.join("|"), /no supplier density for FZAA/);
  assert.match(DN.recordDensity("FZAA", 8.0, "Supplier A"), /REFUSED/); assert.match(DN.recordDensity("FZAA", 0.8, "Supplier A", NOW), /saved/);
  const k2 = draft({ airport: "FZAA", mass: 4000, massUnit: "kg", company: "Kilo Air 2" }, { channel: "email", email: "k2@kilo.example", subject: "k2" }).quote; assert.equal(k2.litres, 5000, "4000 kg / 0.8"); assert.match(Q.renderQuote(k2, NOW).body, /4,000 kg at 0\.8 kg\/L/);
  const k3 = draft({ airport: "FZAA", mass: 8000, massUnit: "lb", company: "Pound Air" }, { channel: "email", email: "k3@kilo.example", subject: "k3" }).quote; assert.equal(k3.litres, Math.round(8000 * 0.45359237 / 0.8), "lb x 0.45359237 / density"); assert.match(Q.renderQuote(k3, NOW).body, /per lb/);
  const lq = draft({ airport: "FZAA", litres: 5000, company: "Litre Air" }, { channel: "email", email: "l2@air.example", subject: "l2" }).quote; assert.doesNotMatch(Q.renderQuote(lq, NOW).body, /per kg|per lb/, "weight shown only when the client asked");
}
{
  // ceiling proposals: from a supplier or the web, never applied until the owner approves; stated on the quote; weekly web check files proposals
  const CE = await import("../src/data/ceilings.js"), CW = await import("../src/core/ceilingWatch.js"), n0 = outbox().length;
  assert.equal(CE.ceilingFor("DFFD")!.binding, false, "Burkina Faso advisory until confirmed"); assert.equal(CE.ceilingFor("FLKK")!.binding, true);
  assert.match(await CW.proposeAndTell("FZAA", 0.95, "https://regulator.example/order-12", "order of Dec 2026"), /Filed as C-0001/); assert.equal(CE.ceilingFor("FZAA"), undefined, "a proposal is not applied");
  assert.ok(outbox().length > n0, "owner told by email"); assert.match(await CW.proposeAndTell("FZAA", 0.95, "again", ""), /already waiting/);
  assert.equal(await CW.ceilingCommand("+49000", "approve C-0001"), null, "only the owner's number"); assert.match((await CW.ceilingCommand("+971500000001", "approve C-0001"))!, /C-0001 approved/); assert.equal(CE.ceilingFor("FZAA")!.usdPerL, 0.95);
  const sq = draft({ airport: "FZAA", litres: 5000, company: "Stated Air" }, { channel: "email", email: "st@air.example", subject: "st" }).quote; assert.equal(sq.priceUsdPerL, 0.915, "ceiling 0.95 is above our price: no cut"); assert.match(Q.renderQuote(sq, NOW).body, /Regulated price\s+A government-regulated maximum of USD 0\.950 per litre/);
  assert.match(await tool((await import("../src/tools/ceilings.js")).decideCeilingTool, { id: "C-0001", approve: false }, "external"), /REFUSED/);
  CE.removeCeiling("FZAA");
  const asked: string[] = []; const out = await CW.runCeilingWatch(NOW, (async (_a: any, _s: any, prompt: string) => { asked.push(prompt); return { text: "checked", usage: {} } as any; }) as any); assert.equal(out, "checked"); assert.match(asked[0], /DFFD Ouagadougou: 1\.1507 USD\/L \(advisory\)/); assert.equal(await CW.runCeilingWatchIfDue(plus(2), (async () => ({ text: "x" })) as any), null, "weekly, not daily");
  const req = (await import("../src/core/procurement.js")).priceRequestText(A.id, NOW); assert.match(req!.body, /Government-regulated price/);
}
{
  // ---- pack 8: away mode, recap and pause, owner call, SMS, acknowledgement check, sourcing, client chase, bookings and payment proof
  const AW = await import("../src/core/away.js"), LC = await import("../src/core/lifecycle.js"), SO = await import("../src/core/sourcing.js"), TW = await import("../src/core/twilio.js"), AM = await import("../src/core/ackModel.js"), BK = await import("../src/core/bookings.js"), PF = await import("../src/core/proof.js"), PA = await import("../src/core/pause.js"), QX = await import("../src/core/quoteText.js");
  const twOut = () => { try { return readFileSync(join(D, "twilio-outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
  // acknowledgement: only what the client wrote
  const msg = "Hi, need Jet A-1 at FZAA on 20 December, 5,000 litres for our Citation CJ3+";
  assert.equal(AM.ackOk("Thank you for your request. We have received it and are working on your Jet A-1 quotation for 5,000 litres at FZAA on 20 December.", msg), true);
  assert.equal(AM.ackOk("We have received your request and are working on 6,000 litres at FZAA.", msg), false, "a number the client did not write");
  assert.equal(AM.ackOk("We have received your request for Kinshasa and are working on it.", msg), false, "a place the client did not write");
  assert.equal(AM.ackOk("We have received your request and will answer within 5 minutes.", msg), false, "no promised time");
  assert.equal(AM.ackOk("We have received your request: price is 1.20 USD.", msg), false, "no price");
  assert.match(await AM.buildAck(msg, (async () => ({ text: "We have received your request and are working on 5,000 litres at FZAA on 20 December." })) as any), /5,000 litres at FZAA on 20 December/); assert.match(await AM.buildAck(msg, (async () => ({ text: "Sure, 9,999 litres, price 1.2" })) as any), /Your request, exactly as we received it/, "a note that fails the check is replaced by the template");
  // away mode
  assert.equal(AW.startAway({}), AW.ASK_BOUNDARIES); assert.equal(AW.awayActive(NOW), false);
  assert.match(AW.startAway({ maxLitres: 500_000, airports: ["FZAA"], excludeClients: ["Bad Air"], alwaysYesClients: ["Big Air"] }, {}, NOW), /no transaction above 240,000 L; only FZAA; never for Bad Air; always yes for Big Air/);
  const mk = (company: string, litres: number, airport = "FZAA") => ({ airport, litres, contact: { company } });
  assert.deepEqual([AW.awayVerdict(mk("Good Air", 5000), NOW), AW.awayVerdict(mk("Bad Air", 5000), NOW), AW.awayVerdict(mk("Good Air", 5000, "HKJK"), NOW), AW.awayVerdict(mk("Big Air", 5000, "HKJK"), NOW), AW.awayVerdict(mk("Good Air", 250_000), NOW)], ["yes", "outside", "outside", "yes", "outside"], "boundaries; always-yes beats the airport list; the hard ceiling of 240,000 L");
  const ga = draft({ airport: "FZAA", litres: 5000, company: "Good Air" }, { channel: "email", email: "good@air.example", subject: "g" }).quote; Q.reviewQuote(ga.id, "ok", [], "system", NOW);
  assert.equal(Q.awayBlocker(Q.getQuote(ga.id)!), null, "clean quote, reviewed, price from a cleared supplier"); const sent0 = outbox().length;
  assert.match(await Q.notifyAfter(Q.getQuote(ga.id)!, NOW), /sent to/); assert.equal(Q.getQuote(ga.id)!.sent!.by, "auto"); assert.equal(AW.getAway().litres, 5000);
  const ba = draft({ airport: "FZAA", litres: 5000, company: "Bad Air" }, { channel: "email", email: "bad@air.example", subject: "b" }).quote; assert.match(await Q.notifyAfter(Q.getQuote(ba.id)!, NOW), /closed: away/); assert.equal(Q.getQuote(ba.id)!.status, "declined"); assert.match(outbox().at(-1).body, /Unfortunately we cannot help you this time/);
  assert.match(AW.endAway(), /1 quote\(s\) handled by me, 5,000 litres/); assert.equal(AW.awayActive(NOW), false); void sent0;
  // recap pauses the reminders; the owner is called once after 10 minutes
  const pq = draft({ airport: "FZAA", litres: 4000, company: "Wait Air" }, { channel: "email", email: "wait@air.example", subject: "w" }).quote; const px = Q.getQuote(pq.id)!;
  assert.match(LC.recapText(NOW), new RegExp(`Quote ${pq.id}.*approve ${pq.id}`)); assert.equal(PA.chasesPaused(NOW), true); assert.deepEqual(await Q.slaNudges(plus(0, 0.5)), [], "paused");
  assert.match((await LC.lifecycleCommand("+971500000001", "resume reminders"))!, /back on/); assert.equal(await LC.lifecycleCommand("+49000", "recap"), null);
  { const s0 = Q.getQuote(pq.id)!; void px; const due = new Date(Date.parse(s0.dueBy!) - 5 * 60_000 + 11 * 60_000); const n = twOut().length; const l = await Q.slaNudges(due); assert.ok(l.length >= 1, "chased"); assert.ok(twOut().length > n, "a call was made"); const n2 = twOut().length; assert.match(twOut().at(-1).Twiml, /waiting for your decision.*check WhatsApp/s); assert.equal(twOut().at(-1).To, "+966548363683"); await Q.slaNudges(new Date(due.getTime() + 5 * 60_000)); assert.equal(twOut().length, n2, "each quote is called about only once"); }
  // SMS: signature, intake on the same channel
  const params = { MessageSid: "SM1", From: "+254700000001", Body: "Quote please: Jet A-1 at HKJK 8,000 litres" }; process.env.TWILIO_AUTH_TOKEN = "tok"; const { createHmac } = await import("node:crypto"); const sig = createHmac("sha1", "tok").update("https://x.example/webhooks/twilio" + Object.keys(params).sort().map((k) => k + (params as any)[k]).join("")).digest("base64");
  assert.equal(TW.verifyTwilio("https://x.example/webhooks/twilio", params, sig), true); assert.equal(TW.verifyTwilio("https://x.example/webhooks/twilio", { ...params, Body: "x" }, sig), false); delete process.env.TWILIO_AUTH_TOKEN;
  { let seen = ""; const r = await QX.handleQuoteText({ channel: "sms", from: "+254700000001", id: "SM1", text: params.Body }, (async (a: any, s: any, p: string) => { if (s.id.startsWith("ack:")) return { text: "We have received your request and are working on 8,000 litres at HKJK." }; seen = s.id; return { text: "ok" }; }) as any, NOW); assert.equal(r, "handled"); assert.equal(seen, "quote:sms:254700000001"); assert.match(twOut().at(-1).Body, /8,000 litres at HKJK/); assert.equal(twOut().at(-1).To, "+254700000001"); assert.equal(await QX.handleQuoteText({ channel: "sms", from: "+254700000001", id: "SM1", text: params.Body }, (async () => ({ text: "" })) as any, NOW), "skipped", "same message twice"); }
  // an SMS draft is delivered back by SMS
  { const d = draft({ airport: "FZAA", litres: 3000, company: "Sms Air" }, { channel: "sms", phone: "254700000002" }).quote; assert.equal(d.channel, "sms"); await Q.sendQuote(d.id, "owner", NOW); assert.equal(twOut().at(-1).To, "+254700000002"); assert.match(twOut().at(-1).Body, /Quotation/); }
  // client chase: hourly, only 08:00-20:00, stops once the client writes
  { const sq = Q.getQuote(ga.id)!; const t0 = new Date(Date.parse(sq.sent!.at)); const noon = new Date("2026-12-15T10:00:00Z"); const n = outbox().length; assert.deepEqual(await LC.clientChases(new Date(noon.getTime() + 30 * 60_000)), [], "not yet an hour"); const c1 = await LC.clientChases(new Date(noon.getTime() + 61 * 60_000)); assert.ok(c1.includes(ga.id)); assert.match(outbox().at(-1).body, /have not heard back/); assert.deepEqual((await LC.clientChases(new Date(noon.getTime() + 62 * 60_000))).includes(ga.id), false, "once an hour"); void t0; }
  // "no" goes to the CFO: lowest price allowed, owner approves, cycle restarts
  { const before = Q.getQuote(ga.id)!.priceUsdPerL!; const r = await tool((await import("../src/tools/quotes.js")).clientSaidNoTool, { id: ga.id }, "internal"); assert.match(r, /CFO prepared a lower price|Already at the lowest/); }
}
{
  // ---- sourcing: an airport nobody supplies. Code runs it; the agent only searches and reads.
  const SO = await import("../src/core/sourcing.js"), BK = await import("../src/core/bookings.js"), PF = await import("../src/core/proof.js"), PR = await import("../src/core/procurement.js");
  const nq = draft({ airport: "HKNW", litres: 6000, upliftDate: "2026-12-20", company: "Nairobi Air" }, { channel: "email", email: "nbo@air.example", subject: "nbo" }).quote; assert.equal(nq.priceUsdPerL, undefined, "no supplier, no price");
  const searched: string[] = []; const msg = await SO.openCase(Q.getQuote(nq.id)!, NOW, (async (a: any, s: any, p: string) => { searched.push(a.id + "|" + a.tools.map((t: any) => t.name).sort().join(",")); return { text: "searched" }; }) as any); assert.match(msg, /sourcing S-0001 started/);
  assert.match(searched[0], /^procurement\|.*send_supply_enquiry/); assert.doesNotMatch(searched[0], /decide_supplier_offer|set_price_ceiling/, "the search agent cannot approve anything");
  assert.match(await SO.openCase(Q.getQuote(nq.id)!, NOW, (async () => ({ text: "x" })) as any), /already open/);
  for (let i = 1; i <= 5; i++) assert.match(await SO.sendEnquiry("S-0001", { name: `Fuel Co ${i}`, email: `sales${i}@fuel${i}.example` }, NOW), /Enquiry S-0001\.\d sent/);
  const enq = outbox().find((m: any) => m.to === "sales1@fuel1.example"); assert.match(enq.body, /price per litre in USD[\s\S]*payment terms[\s\S]*terms of supply/); assert.doesNotMatch(enq.body, /Nairobi Air|nbo@air/, "the client is never named"); assert.match(enq.body, /uplift on 2026-12-20/);
  assert.match(await SO.sendEnquiry("S-0001", { name: "Sixth", email: "six@fuel.example" }, NOW), /REFUSED: 5 enquiries are the limit/); assert.equal(outbox().some((m: any) => m.to === "six@fuel.example"), false); assert.match((await import("../src/core/lifecycle.js")).recapText(NOW), /More outreach for S-0001/);
  assert.match(await SO.sendEnquiry("S-0001", { name: "Fuel Co 1", email: "sales1@fuel1.example" }, NOW), /already asked/);
  assert.equal(await SO.sourcingCommand("+49000", "approve more S-0001"), null); assert.match((await SO.sourcingCommand("+971500000001", "approve more S-0001"))!, /further enquiries approved/); assert.match(await SO.sendEnquiry("S-0001", { name: "Sixth", email: "six@fuel.example" }, NOW), /Enquiry S-0001\.6 sent/);
  const own = outbox().length; assert.match(await SO.logReply("S-0001", { email: "sales2@fuel2.example" }, { fullReply: "Dear MBAP, we offer 0.82 USD/L delivered into-plane, valid to 2026-12-22. Payment 100% prepaid.", summary: "0.82 USD/L into-plane, prepaid", priceUsdPerL: 0.82, validUntil: "2026-12-22", paymentTerms: "100% prepaid", supplyTerms: "2 working days notice" }, NOW), /sent to the owner/);
  assert.match(outbox().at(-1).body, /FULL REPLY:\nDear MBAP, we offer 0.82[\s\S]*approve S-0001\.2/); assert.ok(outbox().length > own); assert.match(await SO.logReply("S-0001", { email: "sales2@fuel2.example" }, { fullReply: "x", summary: "x", priceUsdPerL: 82 }, NOW), /REFUSED: the price is not plausible/);
  assert.equal(Q.getQuote(nq.id)!.priceUsdPerL, undefined, "nothing is priced before the owner approves");
  // the client hears "still working" after an hour, once, with no promise
  { const n = outbox().length; await SO.sweepSourcing(new Date(NOW.getTime() + 61 * 60_000)); const m = outbox().slice(n).find((x: any) => x.to === "nbo@air.example"); assert.match(m.body, /still working on your Jet A-1 request/); assert.doesNotMatch(m.body, /minutes|hours/); const n2 = outbox().length; await SO.sweepSourcing(new Date(NOW.getTime() + 90 * 60_000)); assert.equal(outbox().slice(n2).some((x: any) => x.to === "nbo@air.example"), false, "once"); }
  // owner approval clears the supplier and the quote is priced from its reply
  assert.match((await SO.sourcingCommand("+971500000001", "approve S-0001.2"))!, /approved: Fuel Co 2 cleared at HKNW, 0.82 USD\/L/); assert.equal(PR.getSupplier(SO.getCase("S-0001")!.outreaches[1].supplierId!)!.status, "approved");
  { const nq2 = Q.getQuote(nq.id)!; assert.equal(nq2.priceUsdPerL !== undefined, true, "the quote has a price now"); assert.ok(Math.abs(nq2.priceUsdPerL! - (0.82 + 0.0145)) < 0.002, `0.82 + the fee: ${nq2.priceUsdPerL}`); }
  // silence: the owner is reminded hourly, and after 6 hours the client is told we cannot help
  const nq3 = draft({ airport: "HTDA", litres: 3000, upliftDate: "2026-12-21", company: "Quiet Air" }, { channel: "email", email: "quiet@air.example", subject: "q" }).quote; assert.equal(nq3.priceUsdPerL, undefined);
  await SO.openCase(Q.getQuote(nq3.id)!, NOW, (async () => ({ text: "x" })) as any); await SO.sendEnquiry("S-0002", { name: "Dar Fuel", email: "d@dar.example" }, NOW); await SO.logReply("S-0002", { email: "d@dar.example" }, { fullReply: "0.9 delivered", summary: "0.9", priceUsdPerL: 0.9 }, NOW);
  { const n = outbox().length; await SO.sweepSourcing(new Date(NOW.getTime() + 2 * 3_600_000)); assert.ok(outbox().slice(n).some((m: any) => /Waiting for you: S-0002/.test(m.subject)), "owner reminded after an hour"); const n2 = outbox().length; await SO.sweepSourcing(new Date(NOW.getTime() + 7 * 3_600_000)); const sent = outbox().slice(n2); assert.ok(sent.some((m: any) => m.to === "quiet@air.example" && /Unfortunately we cannot help you this time/.test(m.body)), "client told after 6 hours of silence"); assert.equal(SO.getCase("S-0002")!.status, "closed"); assert.equal(Q.getQuote(nq3.id)!.status, "declined"); }
  // bookings and payment proof: estimate at confirmation, metered at fuelling, paid only on a matching proof
  const PMOD = await import("../src/core/pricingModel.js"); PMOD.recordSale("Q-9001", 10000, 0, "2026-12-16", NOW); PMOD.recordSale("Q-9002", 1000, 0, undefined, NOW);
  const bk = BK.logBooking({ quoteId: "Q-9001", client: "Proof Air", airport: "FZAA", upliftDate: "2026-12-16", priceUsdPerL: 0.915, litres: 10000 }, NOW); assert.deepEqual([bk.estInvoiceUsd, bk.invoiceNo], [9150, "INV-Q-9001"]);
  assert.match(BK.setMetered("Q-9001", 9400), /9,400 L metered x 0.915 = USD 8,601/); assert.equal(BK.bookingFor("Q-9001")!.finalInvoiceUsd, 8601);
  assert.equal(BK.logPaid("Q-9001", 9150, "client said so", NOW).ok, false, "the estimate is no longer the invoice: the amount must match the metered one"); assert.match(BK.logPaid("Q-9001", 9150, "x", NOW).text, /does not match the invoice 8601/);
  assert.equal(await PF.attachmentText("p.csv", "text/csv", Buffer.from("a,b")), "a,b"); assert.equal(await PF.attachmentText("p.png", "image/png", Buffer.from("x")), null, "a picture cannot be read automatically");
  { const n = outbox().length; const r = await PF.handlePaymentProof({ text: "Transfer confirmation: USD 8,601.00 paid for INV-Q-9001 to m.b.a.p.", sender: "ops@proof.example", source: "email", filename: "swift.pdf" }, (async () => ({ text: '{"amountUsd": 8601, "currency": "USD", "reference": "INV-Q-9001", "payer": "Proof Air", "date": "2026-12-16"}' })) as any, NOW); assert.match(r, /Payment logged for Q-9001: USD 8,601/); assert.equal(BK.bookingFor("Q-9001")!.paid!.amountUsd, 8601); assert.ok(outbox().length > n, "owner told");
    const r2 = await PF.handlePaymentProof({ text: "paid", sender: "x@y.example", source: "email" }, (async () => ({ text: "not json" })) as any, NOW); assert.equal(r2, "held for the owner"); }
  { BK.logBooking({ quoteId: "Q-9002", client: "Wrong Air", airport: "FZAA", priceUsdPerL: 1, litres: 1000 }, NOW); const r = await PF.handlePaymentProof({ text: "paid 500 for Q-9002", sender: "w@y.example", source: "WhatsApp" }, (async () => ({ text: '{"amountUsd": 500, "reference": "Q-9002"}' })) as any, NOW); assert.match(r, /does not match the invoice 1000/); assert.equal(BK.bookingFor("Q-9002")!.paid, undefined, "a wrong amount is never logged"); }
}
{
  const WF = await import("../src/core/webForm.js"); let seen = ""; const run = (async (a: any, s: any, p: string) => { if (!s.id.startsWith("ack:")) seen = p; return { text: "ok" }; }) as any;
  assert.equal((await WF.handleWebRfq({ email: "bad", airport: "FZAA", quantity: "5000" }, "1.1.1.1", undefined, run, NOW)).code, 400);
  assert.equal((await WF.handleWebRfq({ email: "w@web.example", website: "http://spam" }, "1.1.1.2", undefined, run, NOW)).code, 200); assert.equal(seen, "", "honeypot: silently dropped");
  assert.equal((await WF.handleWebRfq({ email: "w@web.example", airport: "FZAA", quantity: "5000", unit: "litres", uplift_date: "2026-12-20", company: "Web Air" }, "1.1.1.3", undefined, run, NOW)).code, 200); await new Promise((r) => setTimeout(r, 300)); assert.match(seen, /Website form[\s\S]*Airport: FZAA[\s\S]*Quantity: 5000/i.source ? /Request received through the website form[\s\S]*Airport: FZAA[\s\S]*Quantity: 5000/ : /x/);
  process.env.RFQ_FORM_KEY = "k"; assert.equal((await WF.handleWebRfq({ email: "w@web.example", airport: "FZAA" }, "1.1.1.4", "wrong", run, NOW)).code, 401); delete process.env.RFQ_FORM_KEY;
  for (let i = 0; i < 5; i++) await WF.handleWebRfq({ email: "r@web.example", airport: "FZAA", quantity: "1" }, "9.9.9.9", undefined, run, NOW); assert.equal((await WF.handleWebRfq({ email: "r@web.example", airport: "FZAA", quantity: "1" }, "9.9.9.9", undefined, run, NOW)).code, 429);
}
{
  const WF = await import("../src/core/webForm.js"); const twOut2 = () => readFileSync(join(D, "twilio-outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const r = await WF.handleWebRfq({ phone: "+254 700 000 777", airport: "FZAA", quantity: "4000" }, "5.5.5.5", undefined, (async (a: any, s: any) => ({ text: s.id.startsWith("ack:") ? "We have received your request and are working on 4,000 litres at FZAA." : "ok" })) as any, NOW); assert.equal(r.code, 200); await new Promise((x) => setTimeout(x, 300)); assert.equal(twOut2().at(-1).To, "+254700000777", "phone-only: the acknowledgement goes by text");
  process.env.TURNSTILE_SECRET = "s"; const ok = (v: boolean) => (async () => ({ json: async () => ({ success: v }) })) as any;
  assert.equal(await WF.turnstileOk("tok", "1.1.1.1", ok(true)), true); assert.equal(await WF.turnstileOk("tok", "1.1.1.1", ok(false)), false); assert.equal(await WF.turnstileOk(undefined, "1.1.1.1", ok(true)), false);
  assert.equal((await WF.handleWebRfq({ email: "t@web.example", airport: "FZAA", quantity: "1" }, "6.6.6.6", undefined, (async () => ({ text: "" })) as any, NOW, ok(true))).code, 403, "no token, no entry"); delete process.env.TURNSTILE_SECRET;
  // the quotation PDF is attached to the email
  const pq = draft({ airport: "FZAA", litres: 2000, company: "Pdf Air" }, { channel: "email", email: "pdf@air.example", subject: "p" }).quote; await Q.sendQuote(pq.id, "owner", NOW); const m = outbox().at(-1); assert.equal(m.to, "pdf@air.example"); assert.deepEqual(m.attachments.map((a: any) => a.name), [`Quotation-${pq.id}.pdf`]); assert.ok(m.attachments[0].bytes > 3000);
  const VR = await import("../src/core/vendorReview.js"); let asked = ""; const txt = await VR.runVendorReview(NOW, (async (a: any, _s: any, p: string) => { asked = a.tools.map((t: any) => t.name).sort().join(",") + "|" + p; return { text: "# Verdict\nok" }; }) as any); assert.equal(txt, "# Verdict\nok"); assert.match(asked, /it_inventory.*save_tool_finding/); assert.doesNotMatch(asked.split("|")[0], /send_|reply_/, "research only"); assert.match(outbox().at(-1).subject, /weekly vendor challenge/); assert.equal(await VR.runVendorReviewIfDue(NOW, (async () => ({ text: "x" })) as any) !== undefined, true);
}
{
  const TZ = await import("../src/data/tz.js"); const at = (icao: string, iso: string) => TZ.localDay(icao, new Date(iso));
  assert.equal(TZ.zoneOf("FZAA"), "Africa/Kinshasa"); assert.equal(at("FZAA", "2026-12-17T23:30:00Z"), "2026-12-18", "Kinshasa is UTC+1");
  assert.equal(at("HKJK", "2026-12-17T21:30:00Z"), "2026-12-18", "Nairobi UTC+3"); assert.equal(at("OMDB", "2026-12-17T20:30:00Z"), "2026-12-18", "Dubai UTC+4");
  assert.equal(at("EGLL", "2026-07-01T23:30:00Z"), "2026-07-02", "London in summer is UTC+1 (daylight saving from the tz database)"); assert.equal(at("EGLL", "2026-12-01T23:30:00Z"), "2026-12-01");
  assert.equal(at("ZZZZ", "2026-12-17T23:30:00Z"), "2026-12-17", "unknown airport: UTC");
  const a2 = outbox().length; void a2;
}
console.log("quotes ok"); process.exit(0);
