// Starts the real server on a random port with a temp data dir; exercises auth, agent selection, settings and report-format editing (no LLM calls).
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-"));
process.env.MBAP_API_TOKEN = "t0k-0123456789abcdef0123456789abcdef";
process.env.PORT = String(20000 + Math.floor(Math.random() * 10000));
const srv = await import("../src/server.js");
await new Promise((r) => setTimeout(r, 300));
const base = `http://localhost:${process.env.PORT}`;
const call = (path: string, body?: unknown, auth = true) =>
  fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: { ...(auth ? { authorization: "Bearer t0k-0123456789abcdef0123456789abcdef" } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

assert.equal((await call("/api/state", undefined, false)).status, 401);
const ui = await fetch(base + "/"); assert.equal(ui.status, 200); assert.match(await ui.text(), /MBAP Agents/);
const st = await (await call("/api/state")).json() as any;
assert.equal(st.agents.length, 13); assert.equal(st.agents.find((a: any) => a.id === "travel-pa").report.enabled, false, "no daily email for the chat-only travel assistant"); assert.equal(st.whatsappLines, 0); assert.ok(st.agents.every((a: any) => a.enabled && a.report.time === "07:00" && a.report.format.length > 20));
assert.equal(st.timezone, "Asia/Dubai");

// select which agents you want
assert.equal((await call("/api/agents/legal", { enabled: false })).status, 200);
assert.equal((await call("/api/agents/cfo", { report: { time: "06:30" } })).status, 200);
assert.equal((await call("/api/agents/cfo", { report: { time: "25:99" } })).status, 400);
const st2 = await (await call("/api/state")).json() as any;
assert.equal(st2.agents.find((a: any) => a.id === "legal").enabled, false);
assert.equal(st2.agents.find((a: any) => a.id === "cfo").report.time, "06:30");
// a switched-off agent can't be talked to (rejected before any model call)
assert.equal((await call("/api/chat", { session: "s", message: "hello", agent: "legal" })).status, 409);
// external contacts can never reach internal agents even if enabled (travel included)
assert.equal((await call("/api/chat", { session: "e2", message: "hi", agent: "travel-pa", external: true })).status, 409);
assert.equal((await call("/api/chat", { session: "e", message: "hi", agent: "cfo", external: true })).status, 409);

// format editing + undo, with history
const original = st.agents.find((a: any) => a.id === "cmo").report.format;
await call("/api/agents/cmo", { report: { format: "Short report: three bullets only, most important first, then one recommendation." } });
let cmo = (await (await call("/api/state")).json() as any).agents.find((a: any) => a.id === "cmo");
assert.match(cmo.report.format, /three bullets/); assert.equal(cmo.report.history[0], original);
await call("/api/agents/cmo", { undoFormat: true });
cmo = (await (await call("/api/state")).json() as any).agents.find((a: any) => a.id === "cmo");
assert.equal(cmo.report.format, original);
// owner email validation; voice endpoints disabled without a key
assert.equal((await call("/api/settings", { ownerEmail: "not-an-email" })).status, 400);
assert.equal((await call("/api/settings", { ownerEmail: "owner@example.com" })).status, 200);
assert.equal((await fetch(base + "/api/stt", { method: "POST", headers: { authorization: "Bearer t0k-0123456789abcdef0123456789abcdef" }, body: "x" })).status, 501);
// email mode, care settings, drafts, memory, integrations
assert.equal((await call("/api/agents/cmo", { emailMode: "send" })).status, 200);
assert.equal((await (await call("/api/state")).json() as any).agents.find((a: any) => a.id === "cmo").emailMode, "send");
assert.equal((await (await call("/api/state")).json() as any).agents.find((a: any) => a.id === "sdr-ae").canEmail, true);
assert.ok(((await (await call("/api/state")).json() as any).agents).every((a: any) => a.canEmail === true), "every agent has an Outlook mailbox and can email on request");
assert.equal((await call("/api/care", { enabled: true, time: "11:15", cadenceDays: 21, dailyCap: 5, channel: "email" })).status, 200);
assert.equal((await call("/api/care", { time: "99:00" })).status, 400);
const care = (await (await call("/api/state")).json() as any).care;
assert.deepEqual([care.enabled, care.time, care.cadenceDays, care.dailyCap, care.channel], [true, "11:15", 21, 5, "email"]);
assert.equal((await call("/api/care", { cadenceDays: 3 })).status, 200); // out-of-range value ignored, not applied
assert.equal((await (await call("/api/state")).json() as any).care.cadenceDays, 21);
assert.deepEqual(await (await call("/api/drafts")).json(), { pending: [], recentSent: [], suppressed: 0 });
assert.equal((await call("/api/drafts/DR-abc123/approve", {})).status, 409);
assert.equal(((await (await call("/api/memory")).json()) as any).insights.current.count, 0);
const integ = (await (await call("/api/state")).json() as any).integrations;
assert.deepEqual([integ.microsoft365, integ.whatsapp, integ.elevenlabs], [false, false, false]); assert.equal(integ.llm.provider, "openrouter");
// WhatsApp webhook: public, but only Meta's signed requests are accepted
process.env.WHATSAPP_VERIFY_TOKEN = "vt"; process.env.WHATSAPP_APP_SECRET = "appsecret";
assert.equal((await fetch(base + "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=42")).status, 200);
assert.equal(await (await fetch(base + "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=42")).text(), "42");
assert.equal((await fetch(base + "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42")).status, 403);
assert.equal((await fetch(base + "/webhooks/whatsapp", { method: "POST", body: "{}" })).status, 401);
assert.equal((await fetch(base + "/webhooks/whatsapp", { method: "POST", headers: { "x-hub-signature-256": "sha256=deadbeef" }, body: "{}" })).status, 401);
{ const { createHmac } = await import("node:crypto"); const b = JSON.stringify({ entry: [] });
  assert.equal((await fetch(base + "/webhooks/whatsapp", { method: "POST", headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", "appsecret").update(b).digest("hex") }, body: b })).status, 200); }
// SDR daily scan settings
assert.equal((await call("/api/sdr", { enabled: true, time: "05:30", newPerDay: 8, followupsPerDay: 12, autoSend: true })).status, 200);
assert.equal((await call("/api/sdr", { time: "7pm" })).status, 400);
assert.equal((await call("/api/sdr", { newPerDay: 500 })).status, 200);                        // out of range: ignored
const sd = (await (await call("/api/state")).json() as any).sdr;
assert.deepEqual([sd.enabled, sd.time, sd.newPerDay, sd.followupsPerDay, sd.autoSend], [true, "05:30", 8, 12, true]);
assert.equal((await call("/api/sdr", { watchHours: 6 })).status, 200); assert.equal((await call("/api/sdr", { watchHours: 99 })).status, 200);
assert.equal(((await (await call("/api/state")).json()) as any).sdr.watchHours, 6);
const sum = await (await call("/api/sdr")).json() as any;
assert.deepEqual([sum.running, sum.due, sum.prospects, sum.intel.length, sum.last], [false, 0, 0, 0, null]);
assert.equal((await call("/api/agents/sdr-ae", { enabled: false })).status, 200);
assert.equal((await call("/api/sdr/run-now", {})).status, 409); assert.equal((await call("/api/sdr/watch-now", {})).status, 409);                                // switched-off agent never runs
assert.equal((await call("/api/agents/sdr-ae", { enabled: true })).status, 200);
// market researcher
assert.deepEqual((await (await call("/api/market")).json() as any).series, []);
assert.equal((await call("/api/market", { enabled: true, time: "04:45", airports: ["nbo", "DXB", "omdw"] })).status, 200);
assert.deepEqual((await (await call("/api/state")).json() as any).agents.find((a: any) => a.id === "market-researcher").report.enabled, true);
const mk = (await (await call("/api/market")).json() as any).settings; assert.deepEqual([mk.enabled, mk.time, mk.airports], [true, "04:45", ["HKJK", "OMDB", "OMDW"]]);   // IATA codes are normalised to ICAO
assert.equal((await call("/api/market", { airports: ["XXXX"] })).status, 400); assert.equal((await call("/api/market", { time: "5am" })).status, 400);
assert.equal((await call("/api/chat", { session: "e3", message: "hi", agent: "market-researcher", external: true })).status, 409);
assert.equal((await call("/api/agents/market-researcher", { enabled: false })).status, 200); assert.equal((await call("/api/market/run-now", {})).status, 409); assert.equal((await call("/api/agents/market-researcher", { enabled: true })).status, 200);
// finance: P&L, sensitivity, expenses
const fin = await (await call("/api/finance?period=2026-11")).json() as any;
assert.deepEqual([typeof fin.costs.opexTotal, Array.isArray(fin.sensitivity.sweeps), fin.categories.includes("people"), "current" in fin, "prior" in fin, "markdown" in fin], ["number", true, true, false, false, false], "the finance API carries no P&L figures: P&Ls are Excel files only");
assert.equal((await call("/api/finance?period=someday")).status, 400);
const ex = await call("/api/finance/expense", { date: "2026-11-03", category: "travel", vendor: "Airline", description: "NBO trip", amountUsd: 750, recurring: "" }); assert.equal(ex.status, 200); const exId = (await ex.json() as any).id;
assert.equal((await call("/api/finance/expense", { date: "03/11/2026", category: "travel", vendor: "Airline", amountUsd: 5 })).status, 400); assert.equal((await call("/api/finance/expense", { date: "2026-11-03", category: "bogus", vendor: "Airline", amountUsd: 5 })).status, 400); assert.equal((await call("/api/finance/expense", { date: "2026-11-03", category: "travel", vendor: "Airline", amountUsd: 0 })).status, 400);
{ const ExcelJS = (await import("exceljs")).default, wbx = new ExcelJS.Workbook(); await wbx.xlsx.load(Buffer.from(await (await call("/api/finance/pnl.xlsx?period=2026-11")).arrayBuffer()) as any); const w = wbx.getWorksheet("P&L")!; let t: any; w.eachRow((r) => { if (r.getCell(1).value === "travel") t = (r.getCell(2).value as any).result; }); assert.equal(t, 750, "travel opex in the Excel P&L"); }
assert.equal((await call("/api/finance/expense", { remove: exId })).status, 200); assert.equal((await call("/api/finance/expense", { remove: "EX-nope" })).status, 404);
// plan: opex and capex forecast, capex register, budgets
const pl = await (await call("/api/plan?months=6&growth=2&inflation=3&openingCash=50000")).json() as any;
assert.deepEqual([pl.plan.months, pl.plan.scenarios.length, pl.plan.scenarios[0].name, pl.plan.scenarios[0].assumptions.litresGrowthPctPerMonth, pl.plan.scenarios[0].assumptions.opexInflationPctAnnual, pl.plan.scenarios[0].cash.opening, pl.opex.months, pl.capex.months.length], [6, 2, "Base", 2, 3, 50000, 6, 6]);
assert.ok(pl.plan.scenarios[1].name.startsWith("Downside")); assert.equal(pl.plan.scenarios[1].assumptions.litresPerMonth, Math.round(pl.plan.scenarios[0].assumptions.litresPerMonth * 0.8)); assert.equal(pl.plan.scenarios[1].assumptions.buyPerLitre, +(pl.plan.scenarios[0].assumptions.buyPerLitre + 0.01).toFixed(4));
assert.equal(((await (await call("/api/plan?months=99")).json()) as any).plan.months, 36);
const cxr = await call("/api/plan/capex", { name: "Laptop fleet", category: "it_equipment", amountUsd: 6000, date: "2027-02-10", status: "planned" }); assert.equal(cxr.status, 200); const cxId = (await cxr.json() as any).id;
assert.equal((await call("/api/plan/capex", { name: "Mouse", category: "it_equipment", amountUsd: 50, date: "2027-02-10" })).status, 400);                 // below the capitalisation threshold
assert.equal((await call("/api/plan/capex", { name: "Laptop fleet", category: "spaceship", amountUsd: 6000, date: "2027-02-10" })).status, 400); assert.equal((await call("/api/plan/capex", { name: "Laptop fleet", category: "vehicles", amountUsd: 6000, date: "10/02/2027" })).status, 400);
assert.equal((await call("/api/plan/capex", { id: cxId, status: "committed" })).status, 200); assert.equal((await call("/api/plan/capex", { id: cxId, status: "bogus" })).status, 400);
assert.equal(((await (await call("/api/plan?months=12")).json()) as any).capex.items[0].status, "committed");
assert.equal((await call("/api/plan/budget", { name: "Budget 2027", year: 2027, inflationPctAnnual: 2 })).status, 200); assert.equal((await call("/api/plan/budget", { name: "x", year: 2027 })).status, 400); assert.equal((await call("/api/plan/budget", { name: "Budget old", year: 1999 })).status, 400);
assert.equal(((await (await call("/api/plan")).json()) as any).budgets.length, 1);
assert.equal((await call("/api/plan/capex", { remove: cxId })).status, 200); assert.equal((await call("/api/plan/capex", { remove: cxId })).status, 404);
// IT manager
const itd = await (await call("/api/it")).json() as any; assert.deepEqual([itd.settings.enabled, itd.settings.budgetMonthlyUsd, itd.inventory.length, Array.isArray(itd.advice), itd.catalogue], [false, 0, 8, true, null]);
assert.equal((await call("/api/it", { enabled: true, time: "05:15", budgetMonthlyUsd: 250, scanDay: 3 })).status, 200); assert.equal((await call("/api/it", { time: "5am" })).status, 400); assert.equal((await call("/api/it", { scanDay: 9, budgetMonthlyUsd: -4 })).status, 200);
const its = (await (await call("/api/it")).json() as any).settings; assert.deepEqual([its.enabled, its.time, its.budgetMonthlyUsd, its.scanDay], [true, "05:15", 250, 3]);
assert.equal((await call("/api/it/item", { id: "hosting", costUsd: 24 })).status, 200); assert.equal((await call("/api/it/item", { id: "nope", costUsd: 1 })).status, 404); assert.equal((await call("/api/it/item", { id: "fullenrich", unitCostUsd: 0.4 })).status, 200); assert.equal((await call("/api/it/item", { id: "hosting", costUsd: -5 })).status, 200);
const inv2 = ((await (await call("/api/it")).json()) as any).inventory; assert.deepEqual([inv2.find((x: any) => x.id === "hosting").costUsd, inv2.find((x: any) => x.id === "fullenrich").unitCostUsd], [24, 0.4], "invalid values are ignored");
assert.equal((await call("/api/chat", { session: "e4", message: "hi", agent: "it-manager", external: true })).status, 409);
assert.equal((await call("/api/agents/it-manager", { enabled: false })).status, 200); assert.equal((await call("/api/it/run-now", {})).status, 409); assert.equal((await call("/api/it/scan-now", {})).status, 409); assert.equal((await call("/api/agents/it-manager", { enabled: true })).status, 200);
// reports refuse to run without an API key, but never crash the server
assert.equal((await call("/api/reports/nope/run", {})).status, 404);
// procurement: panel endpoints (auth, validation, the owner's decisions)
assert.equal((await call("/api/procurement", undefined, false)).status, 401);
const pr0 = await (await call("/api/procurement")).json() as any; assert.deepEqual([pr0.settings.enabled, pr0.settings.autoSend, pr0.tasks.length, pr0.gaps.gaps.length], [false, false, 0, 3]);
assert.equal((await call("/api/procurement", { dailyCap: 0 })).status, 400); assert.equal((await call("/api/procurement", { time: "99:00" })).status, 400); assert.equal((await call("/api/procurement", { scanDay: 9 })).status, 400);
assert.equal((await call("/api/procurement", { enabled: true, autoSend: true, dailyCap: 5, challengeEveryDays: 21 })).status, 200); assert.deepEqual(((await (await call("/api/procurement")).json()) as any).settings, { ...pr0.settings, enabled: true, autoSend: true, dailyCap: 5, challengeEveryDays: 21 });
await call("/api/procurement", { autoSend: false });
{ const P = await import("../src/core/procurement.js"); P.saveSupplier({ name: "Panel Fuels", category: "fuel_supply", country: "Oman", email: "p@panel.example" }, "system");
  assert.equal((await call("/api/procurement/supplier", { id: "S-0001", status: "bogus" })).status, 400); assert.equal((await call("/api/procurement/supplier", { id: "S-9999", status: "approved" })).status, 400);
  assert.equal((await call("/api/procurement/supplier", { id: "S-0001", status: "approved" })).status, 200); assert.equal(P.getSupplier("S-0001")!.status, "approved");
  await P.addTask({ kind: "decision", title: "Renew?", details: "d", urgency: "normal", supplierId: "S-0001" });
  const o = await (await call("/api/procurement")).json() as any; assert.deepEqual([o.tasks.length, o.suppliers.length], [1, 1]);
  assert.equal((await call("/api/procurement/task", { id: "T-0099", approve: true })).status, 400); assert.equal((await call("/api/procurement/task", { id: "T-0001", approve: true })).status, 200); assert.equal((await call("/api/procurement/task", { id: "T-0001", approve: true })).status, 400, "already decided");
  const m = await P.submitSupplierMessage({ supplierId: "S-0001", kind: "rfq", item: "fuel", subject: "Request for quote", body: "Please send your best delivered price in USD per litre for 100,000 litres a month of Jet A-1 at OOMS, 30 day payment, 12 months." }, "system");
  assert.match(m, /^Draft M-0001/); assert.equal(((await (await call("/api/procurement")).json()) as any).messages.length, 1);
  assert.equal((await call("/api/procurement/message", { id: "M-0001", approve: true })).status, 200); assert.equal((await call("/api/procurement/message", { id: "M-0001", approve: true })).status, 400);
  { assert.equal((await call("/api/agents/procurement", { enabled: false })).status, 200); assert.equal((await call("/api/procurement/run-now", {})).status, 409); await call("/api/agents/procurement", { enabled: true }); } }
assert.match(await (await fetch(base + "/")).text(), /id="tProc"/);
// marketing: panel endpoints
assert.equal((await call("/api/marketing", undefined, false)).status, 401);
{ const mk = await (await call("/api/marketing")).json() as any; assert.deepEqual([mk.settings.enabled, mk.visibility.perEngine.length >= 1, mk.seo.totals.queries, mk.audit], [false, true, 0, null]);
  assert.equal((await call("/api/marketing", { aiProbeDays: 0 })).status, 400); assert.equal((await call("/api/marketing", { time: "7am" })).status, 400); assert.equal((await call("/api/marketing", { enabled: true, aiProbeDays: 14, probesPerRun: 8 })).status, 200);
  assert.equal(((await (await call("/api/marketing")).json()) as any).settings.aiProbeDays, 14);
  assert.equal((await call("/api/marketing", { airports: ["ZZZZ"] })).status, 400); assert.equal((await call("/api/marketing", { airportPagesPerWeek: 0 })).status, 400);
  assert.equal((await call("/api/marketing", { airports: ["HKJK", { icao: "OMDB", city: "Dubai" }], airportPagesPerWeek: 2 })).status, 200); { const m2 = await (await call("/api/marketing")).json() as any; assert.deepEqual(m2.airports.airports.map((x: any) => x.icao), ["HKJK", "OMDB"]); assert.equal(m2.settings.airportPagesPerWeek, 2); }
  assert.equal((await call("/api/marketing/seed", {}, false)).status, 401); { const sd = await (await call("/api/marketing/seed", {})).json() as any; assert.equal(sd.airports, 2); assert.ok(sd.keywordsAdded >= 8); }
  assert.equal((await call("/api/marketing/csv", { csv: "Query,Clicks,Impressions,Position\njet fuel kenya,3,60,12.4", date: "yesterday" })).status, 400); assert.equal((await call("/api/marketing/csv", { csv: "nothing", date: "2026-12-01" })).status, 400);
  assert.deepEqual(await (await call("/api/marketing/csv", { csv: "Query,Clicks,Impressions,Position\njet fuel kenya,3,60,12.4", date: "2026-12-01" })).json(), { imported: 1, skipped: 0 });
  const MK = await import("../src/core/marketing.js"); const sv = MK.saveContent({ type: "linkedin", title: "Post", body: "A post about how Jet A-1 supply works for charter operators in East Africa, with sources linked." }, "system") as any;
  assert.equal((await call("/api/marketing/content", { id: sv.id, decision: "published" })).status, 400, "cannot publish what was not approved"); assert.equal((await call("/api/marketing/content", { id: sv.id, decision: "bogus" })).status, 400);
  assert.equal((await call("/api/marketing/content", { id: sv.id, decision: "approved" })).status, 200); assert.equal((await call("/api/marketing/content", { id: sv.id, decision: "published" })).status, 200);
  assert.equal(((await (await call("/api/marketing/content/" + sv.id)).json()) as any).status, "published"); assert.equal((await call("/api/marketing/content/CT-9999")).status, 404);
  const cp = MK.recommendCampaign({ channel: "linkedin", title: "Panel campaign", audience: "a", objective: "o", message: "A plain message about Jet A-1 supply.", budgetUsd: 100, durationDays: 14, expectedKpi: "k", rationale: "r" }, "system") as any;
  assert.equal((await call("/api/marketing/campaign", { id: cp.id, decision: "approved" })).status, 200); assert.equal((await call("/api/marketing/campaign", { id: "CP-9999", decision: "approved" })).status, 400); assert.equal((await call("/api/marketing/campaign", { id: cp.id, decision: "x" })).status, 400);
  assert.equal((await call("/api/agents/marketing", { enabled: false })).status, 200); assert.equal((await call("/api/marketing/run-now", {})).status, 409); await call("/api/agents/marketing", { enabled: true }); }
{ const QQ = await import("../src/core/quoting.js"), DPP = await import("../src/core/dailyPrice.js"); const { getSettings } = await import("../src/core/settings.js");
  assert.equal((await call("/api/quotes", undefined, false)).status, 401); { const q0 = await (await call("/api/quotes")).json() as any; assert.deepEqual([q0.quotes.length, q0.stats.total, q0.templateMissing.length, q0.settings.autoSend, q0.settings.template.legalName, q0.pricing.feeUsdPerL[0]], [0, 0, 9, false, "", 0.0223], "nothing is sent on its own and the template starts empty"); }
  assert.equal((await call("/api/quotes/settings", { validityDays: 0 })).status, 400); assert.equal((await call("/api/quotes/settings", { slaMinutes: 1 })).status, 400); assert.equal((await call("/api/pricelist", { time: "7am" })).status, 400); assert.equal((await call("/api/pricelist", { enabled: true, requireApproval: true, time: "07:45" })).status, 200); assert.equal((await call("/api/pricelist/recipient", { name: "Ops", email: "bad" })).status, 400); assert.equal((await call("/api/pricelist/recipient", { name: "Ops", email: "ops@c.example", airports: [] })).status, 200); assert.equal(((await (await call("/api/pricelist")).json()) as any).recipients.length, 1); assert.equal((await call("/api/quotes/settings", { slaMinutes: 9999 })).status, 400); assert.equal((await call("/api/quotes/settings", { airports: [{ icao: "ZZZZ" }] })).status, 400);
  assert.equal((await call("/api/quotes/settings", { enabled: true, validityDays: 5, template: { legalName: "MBAP FZE", address: "Dubai", email: "sales@mbap.example", signatoryName: "A", signatoryTitle: "MD", productSpec: "ASTM D1655", deliveryTerms: "Into-plane", paymentTerms: "Prepaid", taxesText: "Excl. taxes" }, airports: [{ icao: "HKJK", minLitres: 2000, leadHours: 24 }] })).status, 200); assert.deepEqual(QQ.templateMissing(), []);
  assert.equal((await call("/api/prices/settings", { feeUsdPerL: [0.02, 0.02] })).status, 400); assert.equal((await call("/api/prices/settings", { feeUsdPerL: Array(12).fill(0) })).status, 400); assert.equal((await call("/api/prices/settings", { spikePct: 0 })).status, 400); assert.equal((await call("/api/prices/settings", { feeUsdPerL: [0.0223, 0.0145, 0.01225, 0.01225, 0.0161, 0.0161, 0.0161, 0.0161, 0.0153, 0.0153, 0.0153, 0.0153] })).status, 200);
  getSettings().marketing.airports = [{ icao: "HKJK", city: "Nairobi" }]; const pc = await (await call("/api/prices/compute", {})).json() as any; assert.deepEqual([pc.rows[0].icao, pc.rows[0].costUsdPerL, pc.rows[0].sellUsdPerL, pc.rows[0].floorUsdPerL, pc.rows[0].stale], ["HKJK", 1.12, 1.143, 1.134, true], "no supplier prices yet: the company model, marked stale");
  assert.equal((await call("/api/prices/override", { icao: "HKJK", floorUsdPerL: 1.1 })).status, 400); assert.equal((await call("/api/prices/override", { icao: "HKJK", sellUsdPerL: 1.25 })).status, 200); assert.equal(DPP.priceFor("HKJK")!.sellUsdPerL, 1.25);
  const dq = QQ.draftQuote({ airport: "HKJK", litres: 4000 }, { channel: "email", email: "panel@buyer.example", subject: "Fuel" }) as any; assert.equal(dq.quote.priceUsdPerL, 1.25);
  assert.equal((await call("/api/quotes/decision", { id: dq.quote.id, decision: "edit", priceUsdPerL: 1.0 })).status, 400, "below the floor"); assert.equal((await call("/api/quotes/decision", { id: "Q-9999", decision: "approve" })).status, 400); assert.equal((await call("/api/quotes/decision", { id: dq.quote.id, decision: "maybe" })).status, 400);
  const ap = await (await call("/api/quotes/decision", { id: dq.quote.id, decision: "approve", priceUsdPerL: 1.23 })).json() as any; assert.match(ap.result, /sent to panel@buyer.example/); assert.equal(QQ.getQuote(dq.quote.id)!.edited, true);
  const dq2 = QQ.draftQuote({ airport: "HKJK", litres: 3000 }, { channel: "email", email: "p2@buyer.example", subject: "Fuel" }) as any; assert.equal((await call("/api/quotes/decision", { id: dq2.quote.id, decision: "decline", note: "no" })).status, 200);
  assert.equal((await call("/api/prices/collect", {})).status, 200); }
{ // Instinct as the sales agent: its own key, polling, and nothing about cost or the floor
  const QQ = await import("../src/core/quoting.js");
  const KEY = "k".repeat(32), v1 = (path: string, body?: unknown, auth: string | null = "Bearer " + KEY) => fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: { ...(auth ? { authorization: auth } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.equal((await v1("/api/v1/quotes", undefined, null)).status, 404, "off until a key of 24+ characters is set"); process.env.INSTINCT_API_KEY = KEY;
  assert.equal((await v1("/api/v1/quotes", undefined, null)).status, 401); assert.equal((await v1("/api/v1/quotes", undefined, "Bearer wrong")).status, 401); assert.equal((await v1("/api/v1/quotes", undefined, "Bearer t0k-0123456789abcdef0123456789abcdef")).status, 401, "the panel token does not open the Instinct API"); assert.equal((await fetch(base + "/api/quotes", { headers: { authorization: "Bearer " + KEY } })).status, 401, "the Instinct key does not open the panel");
  const l0 = await (await v1("/api/v1/quotes")).json() as any; assert.ok(Array.isArray(l0.quotes) && "cursor" in l0); assert.equal((await v1("/api/v1/quotes?since=yesterday")).status, 400); assert.equal((await v1("/api/v1/other")).status, 404);
  const day1 = new Date(Date.now() + 864e5).toISOString().slice(0, 10), ev = { type: "request_quote", externalRef: "ig-1", contact: { email: "ops@jetco.example", company: "Jet Co" }, airport: "HKJK", usGallons: 1000, upliftDate: day1, requestText: "Please quote 1000 US gallons Jet A-1 at HKJK Nairobi" };
  assert.equal((await v1("/api/v1/events", { ...ev, contact: {} })).status, 400); assert.equal((await v1("/api/v1/events", { ...ev, usGallons: -1 })).status, 400); assert.equal((await v1("/api/v1/events", { type: "dance" })).status, 400); assert.equal((await v1("/api/v1/events", { type: "accept", quoteId: "Q-9999" })).status, 400);
  const r1 = await (await v1("/api/v1/events", ev)).json() as any; assert.deepEqual([r1.status, r1.missing], ["preparing", []]); const iq = QQ.getQuote(r1.quoteId)!; assert.deepEqual([iq.channel, iq.litres], ["instinct", 3785], "US gallons converted to litres"); assert.equal(iq.requestText, ev.requestText);
  assert.deepEqual(await (await v1("/api/v1/events", ev)).json(), { quoteId: r1.quoteId, status: "preparing", duplicate: true }, "a retry does not make a second quote");
  const l1 = await (await v1("/api/v1/quotes")).json() as any; const lq = l1.quotes.find((x: any) => x.id === r1.quoteId); assert.ok(lq); assert.equal("priceUsdPerL" in lq, false, "no price until the owner approved it"); assert.equal(JSON.stringify(l1).match(/floor|margin|cost|supplier/i), null);
  assert.equal((await (await v1("/api/v1/messages")).json() as any).messages.length, 0, "nothing for the client yet");
  const ap2 = await (await call("/api/quotes/decision", { id: r1.quoteId, decision: "approve" })).json() as any; assert.match(ap2.result, /sent to ops@jetco.example \(instinct\)/);
  const m1 = (await (await v1("/api/v1/messages")).json() as any).messages; assert.equal(m1.length, 1); assert.match(m1[0].subject, /^Quotation Q-\d{4}/); assert.equal(m1[0].to.email, "ops@jetco.example"); assert.doesNotMatch(m1[0].body, /floor|margin|supplier/i);
  const l2 = await (await v1("/api/v1/quotes?since=" + encodeURIComponent(l1.cursor))).json() as any; assert.equal(l2.quotes.find((x: any) => x.id === r1.quoteId).status, "sent"); assert.ok(l2.quotes.find((x: any) => x.id === r1.quoteId).priceUsdPerL > 0); assert.equal(l2.quotes.find((x: any) => x.id === r1.quoteId).message.subject, m1[0].subject);
  const ac = await (await v1("/api/v1/events", { type: "accept", quoteId: r1.quoteId, details: { aircraftType: "G550" } })).json() as any; assert.deepEqual([ac.jobStatus, ac.created], ["awaiting_details", true]); assert.ok(ac.missing.length > 0);
  const m2 = (await (await v1("/api/v1/messages?since=" + encodeURIComponent(m1[0].ts))).json() as any).messages; assert.equal(m2.length, 1); assert.equal(m2[0].kind, "info"); assert.match(m2[0].body, /registration/i, "the missing flight details are asked for through Instinct");
  assert.equal(((await (await v1("/api/v1/quotes")).json()) as any).quotes.find((x: any) => x.id === r1.quoteId).status, "confirmed");
  const rp = await (await v1("/api/v1/events", { type: "reply", quoteId: r1.quoteId, text: "Thanks, can we move to next week?" })).json() as any; assert.equal(rp.recorded, true);
  delete process.env.INSTINCT_API_KEY; }
{ assert.equal((await call("/api/logistics", undefined, false)).status, 401); const l0 = await (await call("/api/logistics")).json() as any; assert.deepEqual([l0.jobs.filter((j: any) => j.channel !== "instinct" && !/jetco/.test(JSON.stringify(j))).length, l0.settings.enabled, l0.settings.autoSend, l0.settings.chaseHours, Object.keys(l0.required).length], [0, false, false, 4, 8], "off, and nothing goes to the airfield without the owner");
  assert.equal((await call("/api/logistics", { chaseHours: 0 })).status, 400); assert.equal((await call("/api/logistics", { checkMinutes: 500 })).status, 400); assert.equal((await call("/api/logistics", { enabled: true, chaseHours: 6 })).status, 200);
  assert.equal((await call("/api/logistics/party", { icao: "ZZZZ", role: "refueller", name: "x", email: "a@b.example" })).status, 400); assert.equal((await call("/api/logistics/party", { icao: "HKJK", role: "refueller", name: "NIP", email: "ops@nip.example" })).status, 200);
  assert.deepEqual(((await (await call("/api/logistics")).json()) as any).parties.map((p: any) => p.email), ["ops@nip.example"]); assert.equal((await call("/api/logistics/party/remove", { id: "PT-9999" })).status, 400); assert.equal((await call("/api/logistics/party/remove", { id: "PT-0001" })).status, 200);
  assert.equal((await call("/api/logistics/confirm", { quoteId: "Q-9999" })).status, 400); assert.equal((await call("/api/logistics/job", { id: "U-9999", status: "confirmed" })).status, 400); assert.equal((await call("/api/logistics/message", { id: "UM-9999", approve: true })).status, 400); assert.match(((await (await call("/api/logistics/dispatch", { jobId: "U-9999" })).json()) as any).result, /Nothing is waiting/);
  assert.equal((await call("/api/logistics/run-now", {})).status, 200); }
for (const id of ["tLogi", "lgSave", "lpAdd"]) assert.match(await (await fetch(base + "/")).text(), new RegExp(`id="${id}"`), id);
for (const id of ["tQuotes", "qSave", "pCompute", "qTpl"]) assert.match(await (await fetch(base + "/")).text(), new RegExp(`id="${id}"`), id);
assert.match(await (await fetch(base + "/")).text(), /id="tMkt"/);
// password login: session cookie, CSRF header, bearer only for the cron route, lockout
{
  const PA = await import("../src/core/panelAuth.js"); srv.clearFails();
  assert.equal(PA.passwordProblem("short"), "use at least 12 characters"); assert.ok(PA.passwordProblem("aaaaaaaaaaaaaa")); assert.ok(PA.passwordProblem("passwordpassword")); assert.equal(PA.passwordProblem("correct horse battery"), null);
  const h = PA.hashPassword("correct horse battery"), h2 = PA.hashPassword("correct horse battery"); assert.notEqual(h, h2, "salted"); assert.ok(PA.verifyPassword("correct horse battery", h) && !PA.verifyPassword("correct horse batterx", h) && !PA.verifyPassword("", h) && !PA.verifyPassword("x", "garbage"));
  const login = (password: unknown, ip = "9.9.9.1") => fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });
  assert.equal((await login("correct horse battery")).status, 404, "not set up: no login");
  process.env.MBAP_PASSWORD_HASH = h;
  const bad = await login("nope"); assert.equal(bad.status, 401); assert.ok(!bad.headers.get("set-cookie"));
  const ok = await login("correct horse battery"); assert.equal(ok.status, 200); const ck = ok.headers.get("set-cookie")!; assert.match(ck, /mbap_session=[\w-]{40,}/); assert.match(ck, /HttpOnly/); assert.match(ck, /SameSite=Strict/); assert.doesNotMatch(ck, /Secure/, "plain http in the test");
  const { csrf } = (await ok.json()) as { csrf: string }; const cookie = ck.split(";")[0]; assert.ok(csrf.length >= 24);
  assert.equal((await fetch(`${base}/api/state`)).status, 401, "no cookie"); assert.equal((await fetch(`${base}/api/state`, { headers: { authorization: `Bearer ${process.env.MBAP_API_TOKEN}` } })).status, 401, "the bearer token no longer opens the panel");
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie } })).status, 200, "reading needs only the cookie");
  const sess = await fetch(`${base}/api/session`, { headers: { cookie } }); assert.equal(sess.status, 200); assert.equal(((await sess.json()) as { csrf: string }).csrf, csrf);
  const post = (extra: Record<string, string>) => fetch(`${base}/api/settings`, { method: "POST", headers: { cookie, "content-type": "application/json", ...extra }, body: JSON.stringify({}) });
  assert.equal((await post({})).status, 401, "a change without the CSRF header is refused"); assert.equal((await post({ "x-mbap-csrf": "wrong" })).status, 401); assert.notEqual((await post({ "x-mbap-csrf": csrf })).status, 401);
  assert.equal((await fetch(`${base}/api/cron/reports`, { method: "POST", headers: { authorization: `Bearer ${process.env.MBAP_API_TOKEN}` } })).status, 200, "the external cron still works with the token");
  assert.equal((await fetch(`${base}/api/cron/reports`, { method: "POST" })).status, 401);
  assert.equal((await fetch(`${base}/api/v1/quotes`)).status, 404, "Instinct has its own key and is not affected");
  const out = await fetch(`${base}/api/logout`, { method: "POST", headers: { cookie, "x-mbap-csrf": csrf } }); assert.equal(out.status, 200); assert.match(out.headers.get("set-cookie") ?? "", /Max-Age=0/);
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie } })).status, 401, "the session is gone after logout");
  const t0 = Date.now(); PA.startSession(t0); const s1 = PA.startSession(t0); assert.ok(PA.readSession(`mbap_session=${s1.id}`, t0 + 59 * 60_000), "alive inside the idle limit"); assert.equal(PA.readSession(`mbap_session=${s1.id}`, t0 + 59 * 60_000 + 61 * 60_000), null, "idle for an hour: closed");
  const s2 = PA.startSession(t0); assert.equal(PA.readSession(`mbap_session=${s2.id}`, t0 + 13 * 3600_000), null, "twelve hours at most");
  for (let k = 0; k < 6; k++) PA.startSession(); assert.equal(PA.readSession(`mbap_session=${s1.id}`), null, "only 5 sessions at once: the oldest is dropped");
  PA.endAllSessions(); delete process.env.MBAP_PASSWORD_HASH; srv.clearFails();
}
{
  const AU = await import("../src/core/audit.js"), { readFileSync: rf, writeFileSync: wf } = await import("node:fs"); const dir = process.env.MBAP_DATA_DIR!;
  AU.audit({ type: "t1" }); AU.audit({ type: "t2" }); assert.equal(AU.verifyAudit(dir).ok, true, "chain intact");
  const f = `${dir}/audit.jsonl`, orig = rf(f, "utf8"); wf(f, orig.replace('"type":"t1"', '"type":"tX"')); assert.equal(AU.verifyAudit(dir).ok, false, "an edited line breaks the chain"); wf(f, orig);
  const ls = orig.trimEnd().split("\n"); wf(f, ls.filter((_, k) => k !== ls.length - 2).join("\n") + "\n"); assert.equal(AU.verifyAudit(dir).ok, false, "a deleted line breaks the chain"); wf(f, orig); assert.equal(AU.verifyAudit(dir).ok, true);
  const r = await fetch(`${base}/api/state`, { headers: { authorization: "Bearer nope" } }); assert.equal(r.status, 401); assert.equal(r.headers.get("x-frame-options"), "DENY"); assert.match(r.headers.get("content-security-policy")!, /default-src 'self'/);
  for (let k = 0; k < 10; k++) await fetch(`${base}/api/state`, { headers: { authorization: "Bearer nope" } }); assert.equal((await fetch(`${base}/api/state`, { headers: { authorization: "Bearer nope" } })).status, 429, "locked out after repeated failures");
  assert.equal((await fetch(`${base}/api/state`, { headers: { authorization: `Bearer ${process.env.MBAP_API_TOKEN}` } })).status, 429, "even the right token waits while locked out (same address)");
}
console.log("server ok");
process.exit(0);
