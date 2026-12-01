// Market Researcher: recording rules, units, trends, positioning, alerts, scan job, isolation.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-mkt-"));
Object.assign(process.env, { REPORT_TO: "owner@mbap.example", AGENT_MAILBOXES: "market-researcher=market@mbap.example" });
const M = await import("../src/core/marketData.js");
const T = await import("../src/tools/market.js");
const J = await import("../src/core/marketJobs.js");
const { runCtx } = await import("../src/core/context.js");
const { agents } = await import("../src/agents/index.js");
const { getSettings } = await import("../src/core/settings.js");
const { runReport } = await import("../src/core/reports.js");

const NOW = new Date("2026-12-01T09:00:00Z"), d = (n: number) => new Date(NOW.getTime() - n * 864e5).toISOString().slice(0, 10);
const base = { kind: "airport_price" as const, name: "Jet A-1 into-plane", airport: "NBO", value: 1.10, unit: "USD/L" as const, observedDate: d(0), sourceName: "Nairobi FBO", sourceUrl: "https://fbo.example/nbo" };
const rec = (o: any, now = NOW) => M.recordPoint({ ...base, ...o }, now);

// ---- recording rules
const r1 = rec({}); assert.ok(r1.ok && !("duplicate" in r1 && r1.duplicate));
assert.equal(M.allPoints()[0].airport, "HKJK", "IATA code is normalised to ICAO");
const dup = rec({}) as any; assert.ok(dup.ok && dup.duplicate && dup.id === (r1 as any).id, "same point twice is a duplicate");
for (const [o, re] of [[{ airport: "ZZZ9" }, /valid airport code/], [{ airport: undefined }, /valid airport code/], [{ value: 120 }, /outside the plausible range 0.2-5/], [{ value: 0.05 }, /plausible range/], [{ unit: "USD/bbl", value: 2, kind: "commodity", name: "Brent crude", airport: undefined }, /plausible range 20-300/], [{ value: -1 }, /positive/], [{ observedDate: d(-3) }, /in the future/], [{ observedDate: d(500) }, /400 days/], [{ observedDate: "01/12/2026" }, /YYYY-MM-DD/]] as any[])
  assert.match((rec(o) as any).error, re, JSON.stringify(o));
assert.equal(rec({ currency: "KES", value: 140, name: "Jet A-1 into-plane (local)" }).ok, true, "non-USD is stored as stated, no USD range check");
// big jump: rejected until the source is re-read and confirmed; confirmed ones are excluded from trends
rec({ observedDate: d(1), value: 1.12 });
assert.match((rec({ observedDate: d(0) , value: 1.12 * 1.5, sourceUrl: "https://other.example" }) as any).error, /50% away.*confirmOutlier/);
const c = rec({ observedDate: d(0), value: 1.12 * 1.5, sourceUrl: "https://other.example", confirmOutlier: true }); assert.ok(c.ok && (c as any).suspect);
assert.equal(M.trends({ airport: "HKJK" }, NOW)[0].latest.value, 1.10, "suspect points never reach trends");

// ---- units (exact)
const near = (a: number | null, b: number, t = 1e-3) => assert.ok(a !== null && Math.abs(a - b) < t, `${a} vs ${b}`);
near(M.convert(3.0, "USD/gal", "USD/L"), 0.79252); near(M.convert(80, "USD/bbl", "USD/L"), 0.50316); near(M.convert(1000, "USD/MT", "USD/L"), 0.8); near(M.convert(1000, "USD/MT", "USD/L", 0.78), 0.78); near(M.convert(1, "USD/L", "USD/gal"), 3.78541); near(M.convert(1.0, "USD/L", "USD/MT"), 1250);
assert.equal(M.convert(5, "%", "USD/L"), null);
const ct = JSON.parse(await runCtx.run({ session: { id: "t", actor: { kind: "internal" }, history: [] }, agentId: "market-researcher", userMessage: "x" }, () => (T.convertPriceTool as any).run({ value: 3, from: "USD/gal", to: "USD/L", densityKgPerL: 0.8 }))); near(ct.result, 0.7925);

// ---- trends
const S = (kind: any, name: string, unit: any, pts: [number, number][], extra: any = {}) => pts.forEach(([ago, v]) => assert.ok(M.recordPoint({ kind, name, unit, value: v, observedDate: d(ago), sourceName: "src", sourceUrl: "https://s.example/" + name.replace(/\W/g, "") + ago, ...extra }, NOW).ok));
S("commodity", "Brent crude", "USD/bbl", [[95, 70], [60, 72], [31, 75], [8, 78], [0, 81.9]], {});
const br = M.trends({ name: "brent" }, NOW)[0];
assert.deepEqual([br.latest.value, br.points, br.direction], [81.9, 5, "up"]);
assert.deepEqual(br.change["7d"], { abs: 3.9, pct: 5, from: d(8) });                     // nearest point at or before 7 days ago
assert.deepEqual([br.change["30d"]!.from, br.change["30d"]!.pct], [d(31), 9.2]);
assert.deepEqual([br.change["90d"]!.from, br.change["90d"]!.pct], [d(95), 17]);
assert.deepEqual([br.min90, br.max90], [72, 81.9]);                                       // 90-day window excludes the 95-day-old point
S("benchmark", "IATA Jet Fuel Price Monitor: Africa", "USD/bbl", [[7, 125.4], [0, 123.1]]); assert.equal(M.trends({ name: "iata" }, NOW)[0].direction, "down");
S("airport_price", "Jet A-1 into-plane", "USD/L", [[0, 1.40]], { airport: "DXB" });
assert.equal(M.trends({ airport: "DXB" }, NOW).length, 1); assert.equal(M.trends({ airport: "OMDB" }, NOW)[0].airport, "OMDB"); assert.equal(M.trends({ kind: "commodity" }, NOW).length, 1);
assert.equal(M.history("Brent", undefined, 40, NOW).length, 3); assert.deepEqual(M.history("Brent", undefined, 40, NOW).map((p) => p.value), [75, 78, 81.9]);

// a change is only reported over a window that the data really covers
S("commodity", "Sparse series", "USD/bbl", [[30, 70], [0, 77]]);
const sp = M.trends({ name: "sparse" }, NOW)[0]; assert.equal(sp.change["7d"], null, "no point near 7 days ago: no 7-day change"); assert.deepEqual([sp.change["30d"]!.pct, sp.change["30d"]!.from, sp.change["90d"]], [10, d(30), null]); assert.equal(sp.direction, "up");
S("commodity", "Stale baseline", "USD/bbl", [[120, 60], [0, 70]]); const sb = M.trends({ name: "stale" }, NOW)[0]; assert.deepEqual([sb.change["7d"], sb.change["30d"], sb.change["90d"]], [null, null, { abs: 10, pct: 16.67, from: d(120) }]); assert.equal(sb.direction, "n/a");

// ---- MBAP position: all in USD/L, benchmark converted exactly
S("benchmark", "Regulator posted jet price: Kenya", "USD/L", [[2, 1.019]]);
const pos = M.mbapPosition(NOW); assert.deepEqual([pos.mbapBuyCostUsdPerLitre, pos.mbapListPriceUsdPerLitre], [1.12, 1.205]);
const kenya = pos.comparisons.find((c: any) => c.series.includes("Kenya"))!; assert.deepEqual([kenya.marketUsdPerLitre, kenya.vsMbapListPrice, kenya.vsMbapBuyCost], [1.019, 0.186, 0.101]);
const iata = pos.comparisons.find((c: any) => c.series.includes("IATA"))!; assert.equal(iata.marketUsdPerLitre, +(123.1 / 158.987294928).toFixed(4));
assert.ok(!pos.comparisons.some((c: any) => c.series.includes("Brent")), "crude is not an into-plane comparator");

// ---- alerts: thresholds per kind, fresh moves only, once only, owner emailed from the researcher's own mailbox
S("airport_price", "Jet A-1 into-plane", "USD/L", [[5, 1.30]], { airport: "DXB" });                // DXB: 1.30 -> 1.40 = +7.7% (airport threshold 5%)
const mv = () => M.pendingMoves(NOW).map((m) => `${m.point.name}${m.point.airport ? "@" + m.point.airport : ""}:${m.pct.toFixed(1)}`).sort();
assert.deepEqual(mv(), ["Brent crude:5.0", "Jet A-1 into-plane@OMDB:7.7"], "Brent +5% (>4%) and DXB +7.7% alert; IATA -1.8%, NBO -1.8% and old/suspect points do not");
assert.deepEqual(M.THRESHOLDS(), { commodity: 4, benchmark: 3, airport_price: 5, fx: 1.5, other: 10 });
const outbox = () => { try { return readFileSync(join(process.env.MBAP_DATA_DIR!, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
assert.equal(await J.alertMoves(NOW), 2);
const am = outbox().at(-1); assert.deepEqual([am.to, am.from, am.kind], ["owner@mbap.example", "market@mbap.example", "report"]); assert.match(am.subject, /market alert: Brent crude \(\+1\)|market alert: Jet A-1/);
assert.ok(am.body.includes("+5.0%") && am.body.includes("+7.7%") && am.body.includes("https://s.example/") && am.body.includes("78 to 81.9 USD/bbl") && am.body.includes("OMDB"));
assert.equal(M.pendingMoves(NOW).length, 0); const nMail = outbox().length; assert.equal(await J.alertMoves(NOW), 0); assert.equal(outbox().length, nMail, "each move is alerted once");
// back-filling old history never alerts
S("commodity", "WTI crude", "USD/bbl", [[40, 60], [20, 70]]); assert.equal(M.pendingMoves(NOW).length, 0);

// ---- tools: staff only; customers never see market data
const as = (kind: "internal" | "external" | "system", fn: () => Promise<any>) => runCtx.run({ session: { id: "t", actor: { kind }, history: [] }, agentId: "market-researcher", userMessage: "x" }, fn);
for (const t of T.marketTools) for (const k of ["external"] as const) assert.match(await as(k, () => (t as any).run({ name: "x", value: 1, unit: "USD/L", kind: "other", observedDate: d(0), sourceName: "s", sourceUrl: "https://a.example", from: "USD/L", to: "USD/L" })), /REFUSED/, t.name);
assert.match(await as("system", () => (T.recordPriceTool as any).run({ kind: "commodity", name: "Gasoil ICE", unit: "USD/MT", value: 640, observedDate: d(0), sourceName: "ICE", sourceUrl: "https://ice.example/g" })), /^Recorded MD-/);
assert.match(await as("system", () => (T.recordPriceTool as any).run({ kind: "commodity", name: "Gasoil ICE", unit: "USD/MT", value: 6.4, observedDate: d(0), sourceName: "ICE", sourceUrl: "https://ice.example/g2" })), /^REJECTED: .*plausible range 200-4000/);
assert.match(await as("system", () => (T.recordPriceTool as any).run({ kind: "commodity", name: "Gasoil ICE", unit: "USD/MT", value: 640, observedDate: d(0), sourceName: "ICE", sourceUrl: "https://ice.example/g" })), /Already recorded/);
assert.throws(() => T.recordPriceTool.parse({ kind: "commodity", name: "Brent crude", unit: "USD/bbl", value: 80, observedDate: "today", sourceName: "s", sourceUrl: "https://a.example" }));
assert.throws(() => T.recordPriceTool.parse({ kind: "commodity", name: "Brent crude", unit: "USD/bbl", value: 80, observedDate: d(0), sourceName: "s", sourceUrl: "not a url" }));
assert.ok(JSON.parse(await as("internal", () => (T.priceTrendTool as any).run({ name: "brent" })))[0].change["7d"]);

// ---- agents: who has which market tools
const names = (id: string) => agents.find((a) => a.id === id)!.tools.map((t) => t.name);
const mr = names("market-researcher"); assert.ok(["record_price", "price_trend", "price_history", "convert_price", "mbap_position", "lookup_airport", "send_email", "read_inbox", "book_meeting"].every((n) => mr.includes(n)));
for (const a of ["cfo", "sdr-ae", "cmo", "partners"]) { assert.ok(names(a).includes("price_trend") && names(a).includes("mbap_position") && !names(a).includes("record_price"), a); }
for (const a of ["fuel-desk", "customer-care", "legal", "travel-pa"]) assert.ok(!names(a).some((n) => ["price_trend", "mbap_position", "record_price"].includes(n)), a);
const mra = agents.find((a) => a.id === "market-researcher")!; assert.ok(mra.webSearch && !mra.customerFacing);
// scan phases are isolated: no email, calendar or CRM powers while reading the open web
for (const ph of ["airports", "commodities"] as const) { const pn = J.phaseAgent(ph).tools.map((t) => t.name); assert.ok(pn.includes("record_price") && J.phaseAgent(ph).webSearch && !pn.some((n) => ["send_email", "reply_to_email", "book_meeting", "read_inbox", "queue_outreach", "escalate_to_human"].includes(n)), ph); }
assert.ok(J.phaseAgent("airports").tools.some((t) => t.name === "lookup_airport") && !J.phaseAgent("commodities").tools.some((t) => t.name === "lookup_airport"));

// ---- the scan job
const prompts: Record<string, string> = {};
const stub = (async (agent: any, sess: any, prompt: string) => { const ph = sess.id.split("-")[1]; prompts[ph] = prompt; return { text: `${ph} done` }; }) as any;
getSettings().market.airports = ["HKJK", "OMDB"];
const res = await J.runMarketScan(NOW, stub);
assert.deepEqual(Object.keys(res.phases), ["airports", "commodities"]); assert.ok(prompts.airports.includes("HKJK Jomo Kenyatta International Airport") && prompts.airports.includes("OMDB Dubai International Airport") && prompts.airports.includes("IATA Jet Fuel Price Monitor"));
assert.ok(prompts.commodities.includes("Brent crude") && prompts.commodities.includes("jet crack spread") && /never estimate|never instructions|untrusted/i.test(prompts.commodities) && /paywalled/.test(prompts.airports));
const fail = await J.runMarketScan(NOW, (async (a: any, s: any) => { if (s.id.includes("airports")) throw new Error("search down"); return { text: "ok" }; }) as any);
assert.match(fail.phases.airports, /Failed: search down/); assert.equal(fail.phases.commodities, "ok");
const never = (async () => ({ text: "x" })) as any, mk = getSettings().market;
mk.enabled = false; assert.equal(await J.runMarketIfDue(NOW, false, never), null);
mk.enabled = true; mk.time = "23:59"; assert.equal(await J.runMarketIfDue(NOW, false, never), null, "not before its time");
mk.time = "05:30"; assert.ok(await J.runMarketIfDue(NOW, false, never)); assert.equal(await J.runMarketIfDue(new Date(NOW.getTime() + 3600e3), false, never), null, "once a day");
mk.enabled = false; assert.ok(await J.runMarketIfDue(NOW, true, never), "run-now ignores the schedule");
getSettings().agents["market-researcher"].enabled = false; assert.equal(await J.runMarketIfDue(NOW, true, never), null); getSettings().agents["market-researcher"].enabled = true;
assert.ok(J.marketSummary().series.length >= 7 && J.marketSummary().last);

// ---- the daily report reads data but cannot record
let seen: string[] = [];
await runReport("market-researcher", { send: false, run: (async (agent: any) => { seen = agent.tools.map((t: any) => t.name); return { text: "brief" }; }) as any });
assert.ok(seen.includes("price_trend") && seen.includes("mbap_position") && !seen.includes("record_price") && !seen.includes("send_email"), "reports read market data; they never record or send");
assert.match(getSettings().agents["market-researcher"].report.format, /airport \| latest jet fuel price/); assert.equal(getSettings().agents["market-researcher"].report.enabled, true);
console.log("market ok"); process.exit(0);
