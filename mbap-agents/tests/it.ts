// IT manager: usage log, measured costs, inventory, forecast, model catalogue, savings detectors, alerts, jobs, isolation.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-it-"));
Object.assign(process.env, { REPORT_TO: "owner@mbap.example", AGENT_MAILBOXES: "it-manager=itmgr@mbap.example", OPENROUTER_API_KEY: "k", OR_RETRY_MS: "1" });
const D = process.env.MBAP_DATA_DIR!;
const U = await import("../src/core/usage.js");
const C = await import("../src/core/modelCatalog.js");
const I = await import("../src/core/itcosts.js");
const J = await import("../src/core/itJobs.js");
const T = await import("../src/tools/it.js");
const TF = await import("../src/core/toolFindings.js");
const { runCtx } = await import("../src/core/context.js");
const { agents } = await import("../src/agents/index.js");
const { getSettings } = await import("../src/core/settings.js");
const { runReport } = await import("../src/core/reports.js");
const { runAgent, route } = await import("../src/core/agent.js");
const { sendWhatsAppText } = await import("../src/core/whatsapp.js");

const NOW = new Date("2026-12-10T12:00:00Z"), near = (a: number | null | undefined, b: number, t = 0.01) => assert.ok(a !== null && a !== undefined && Math.abs(a - b) <= t, `${a} vs ${b}`);
const outbox = () => { try { return readFileSync(join(D, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };

// ---- model catalogue (mock of OpenRouter's public /models)
const m = (id: string, i: number, o: number, over: any = {}) => ({ id, name: id, context_length: 1_000_000, pricing: { prompt: String(i / 1e6), completion: String(o / 1e6) }, supported_parameters: ["tools", "reasoning"], ...over });
const CAT1 = [m("anthropic/claude-opus-5.5", 4, 20), m("google/gemini-4-hydrogen", 1.5, 7.5), m("deepseek/deepseek-v4.1-flash", 0.05, 0.57), m("cheap/no-tools", 0.01, 0.02, { supported_parameters: ["reasoning"] }), m("cheap/small-ctx", 0.1, 0.2, { context_length: 32000 }), m("vendor/free", 0, 0), m("vendor/slightly-cheaper", 3.5, 17), m("anthropic/claude-opus-5.5:batch", 2, 10), m("~anthropic/claude-opus-latest", 4, 20)];
const CAT2 = [m("anthropic/claude-opus-5.5", 3.2, 16), m("google/gemini-4-hydrogen", 1.5, 7.5), m("new/model", 1, 5), m("cheap/no-tools", 0.01, 0.02, { supported_parameters: ["reasoning"] }), m("cheap/small-ctx", 0.1, 0.2, { context_length: 32000 }), m("vendor/free", 0, 0), m("vendor/slightly-cheaper", 3.5, 17)];
let catalog = CAT1; const fakeFetch = (async (url: any) => { assert.ok(String(url).endsWith("/models")); return new Response(JSON.stringify({ data: catalog })); }) as any;
const r1 = await C.refreshCatalog(fakeFetch); assert.deepEqual([r1.count, r1.added.length, r1.removed.length, r1.priceChanges.length], [7, 0, 0, 0], "first fetch has nothing to diff; :batch and ~alias entries are excluded");
const cat = C.loadCatalog().models; assert.deepEqual(cat.find((x) => x.id === "anthropic/claude-opus-5.5"), { id: "anthropic/claude-opus-5.5", name: "anthropic/claude-opus-5.5", ctx: 1000000, inPerM: 4, outPerM: 20, tools: true, reasoning: true });
assert.deepEqual(C.priceOf("claude-opus-5-5"), { inPerM: 4, outPerM: 20 }); assert.deepEqual(C.priceOf("anthropic/claude-opus-5.5"), { inPerM: 4, outPerM: 20 }); assert.equal(C.priceOf("nope/nothing"), null);
assert.equal(C.estimateCost("anthropic/claude-opus-5.5", 1_000_000, 100_000), 6); assert.equal(C.estimateCost("nope/x", 1, 1), undefined);
const alts = C.alternatives("anthropic/claude-opus-5.5", { inShare: 0.85 }, { needTools: true, needReasoning: true, minCtx: 200000 });
assert.deepEqual(alts.map((a) => [a.id, a.savingPct]), [["deepseek/deepseek-v4.1-flash", 98], ["google/gemini-4-hydrogen", 63]], "no-tools, small-context, free, <30%-cheaper and batch/alias models are excluded");
assert.equal(C.alternatives("unknown/model", { inShare: 0.8 }).length, 0);

// ---- usage log + measured costs
const ev = (o: any) => U.recordUsage({ type: "llm", qty: 1, ...o });
ev({ agent: "sdr-ae", model: "anthropic/claude-opus-5.5", costUsd: 4, inTok: 150000, outTok: 10000, cacheRead: 10000, searches: 40, ts: "2026-12-08T08:00:00Z" });
ev({ agent: "sdr-ae", model: "anthropic/claude-opus-5.5", costUsd: 6, inTok: 150000, outTok: 10000, cacheRead: 10000, searches: 40, ts: "2026-12-09T08:00:00Z" });
ev({ agent: "sdr-ae", model: "anthropic/claude-opus-5.5", costUsd: 10, inTok: 150000, outTok: 10000, cacheRead: 10000, searches: 40, ts: "2026-12-10T08:00:00Z" });
ev({ agent: "cfo", model: "anthropic/claude-opus-5.5", costUsd: 2, inTok: 1000, outTok: 100, ts: "2026-12-10T09:00:00Z" }); ev({ agent: "cfo", model: "anthropic/claude-opus-5.5", inTok: 1000, outTok: 100, ts: "2026-12-10T09:30:00Z" });
for (const d of ["05", "06", "07"]) ev({ agent: "partners", model: "anthropic/claude-opus-5.5", costUsd: 1, inTok: 100, outTok: 10, ts: `2026-12-${d}T08:00:00Z` });
for (let i = 0; i < 100; i++) U.recordUsage({ type: "whatsapp_template", qty: 1, ts: "2026-12-04T08:00:00Z" });
U.recordUsage({ type: "fullenrich_contacts", qty: 8, ts: "2026-12-06T08:00:00Z" });
U.recordUsage({ type: "llm", qty: 1, agent: "old", model: "x", costUsd: 99, ts: "2026-11-02T08:00:00Z" });
assert.equal(U.readUsage("2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z").filter((u) => u.type === "llm").length, 8);
I.upsertItem({ id: "hosting", name: "Server hosting (control panel, scheduler)", category: "hosting", purpose: "x", billing: "monthly", costUsd: 20 });
I.upsertItem({ id: "domain", name: "Domain, DNS and TLS", category: "hosting", purpose: "x", billing: "annual", costUsd: 120, startDate: "2025-12-20" });
I.upsertItem({ id: "whatsapp", name: "WhatsApp Business Cloud API (Meta)", category: "messaging", purpose: "x", billing: "usage", costUsd: null, usageType: "whatsapp_template", unitCostUsd: 0.02 });
I.upsertItem({ id: "fullenrich", name: "FullEnrich (contact data)", category: "data", purpose: "x", billing: "usage", costUsd: null, usageType: "fullenrich_contacts", unitCostUsd: 0.5 });
I.upsertItem({ id: "elevenlabs", name: "ElevenLabs (voice)", category: "voice", purpose: "x", billing: "monthly", costUsd: 22, usageType: "tts_chars" });
const dec = I.costForMonth("2026-12");
assert.equal(dec.llmUsd, 25); assert.deepEqual(dec.byAgent.map((a) => [a.agent, a.costUsd, a.calls, a.unpricedCalls]), [["sdr-ae", 20, 3, 0], ["partners", 3, 3, 0], ["cfo", 2, 2, 1]], "ordered by cost; the call the provider did not price is counted, not guessed");
assert.deepEqual([dec.byAgent[0].inTok, dec.byAgent[0].cacheRead, dec.byAgent[0].searches], [450000, 30000, 120]);
assert.deepEqual([dec.fixedUsd, dec.usageUsd, dec.totalUsd, dec.unpricedLlmCalls], [52, 6, 83, 1]);              // fixed 20 + 120/12 + 22; usage 100 x 0.02 + 8 x 0.5
assert.deepEqual(dec.unpriced.sort(), ["Duffel (flights and hotels)", "Microsoft 365 / Exchange Online (agent mailboxes, calendar)"]);
assert.equal(I.costForMonth("2026-11").llmUsd, 99); assert.equal(I.costForMonth("2026-10").llmUsd, 0);
assert.equal(I.itCostForMonth("2026-12"), 83);
// forecast against a budget
getSettings().it.budgetMonthlyUsd = 100;
const f = I.forecast(NOW); assert.deepEqual([f.month, f.soFar, f.budget, f.overBudget], ["2026-12", 83, 100, true]); near(f.projected, 83 + (25 / 7 + 6 / 9.5) * (31 - 9.5), 0.05);   // soFar + trailing 7-day model rate + metered rate, over the days left assert.ok(f.pctOfBudget! > 100);
assert.deepEqual(I.dailyLlm(NOW).map((d) => d.date), ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
getSettings().it.budgetMonthlyUsd = 0; assert.equal(I.forecast(NOW).budget, null); assert.equal(I.forecast(NOW).overBudget, false); getSettings().it.budgetMonthlyUsd = 100;

// ---- savings detectors
const adv = I.advise(NOW), by = (id: string) => adv.find((a) => a.id === id);
const model = by("model:sdr-ae")!;
assert.deepEqual([model.type, model.severity, model.confidence, model.savingUsdPerMonth], ["model", "act", "low", 19.6]);
assert.ok(model.detail.includes("deepseek/deepseek-v4.1-flash") && model.detail.includes("about 98% cheaper") && model.detail.includes("$20.00") && model.detail.includes("200k context")); assert.match(model.verify, /20 real tasks/);
assert.equal(by("model:partners")!.savingUsdPerMonth, 2.94); assert.equal(by("model:partners")!.severity, "watch"); assert.ok(by("model:cfo"), "$2 of spend is enough to look at");
const cache = by("cache:sdr-ae")!; assert.equal(cache.savingUsdPerMonth, 0.86); assert.ok(/7% of input tokens/.test(cache.title) && !by("cache:cfo") && !by("cache:partners"), "only agents with real volume and a weak cache share");
const srch = by("search:sdr-ae")!; assert.equal(srch.savingUsdPerMonth, 0.67); assert.ok(srch.title.includes("40.0 web searches per call"));
assert.ok(/80% of model spend/.test(by("conc:sdr-ae")!.title)); assert.ok(!by("conc:cfo"));
assert.ok(by("unpriced")!.detail.includes("Duffel") && by("unpriced")!.detail.includes("Microsoft 365") && !by("unpriced")!.detail.includes("WhatsApp"));
assert.deepEqual([by("idle:elevenlabs")!.severity, by("idle:elevenlabs")!.savingUsdPerMonth], ["act", 22]); assert.ok(!by("idle:hosting"), "only items tied to a usage metric can be shown idle");
assert.ok(/renews in 10 days \(\$120\/year\)/.test(by("renewal:domain")!.title));
assert.ok(/vs budget \$100/.test(by("budget")!.title)); assert.equal(by("budget")!.severity, "act");
assert.ok(/spike on 2026-12-10: \$12 vs \$2.60 daily average/.test(by("spike:2026-12-10")!.title));
assert.deepEqual(adv.slice(0, 4).map((a) => a.id), ["idle:elevenlabs", "model:sdr-ae", "budget", "spike:2026-12-10"], "most urgent and most valuable first");

// ---- daily job: refresh the catalogue, diff it, alert ONCE about what matters
catalog = CAT2;
const d1 = await J.runItDaily(NOW, fakeFetch);
assert.equal(d1.catalog, "7 models; 1 new, 1 price changes"); assert.equal(d1.newAlerts, 3);
const diff = JSON.parse(await runCtx.run({ session: { id: "t", actor: { kind: "internal" }, history: [] }, agentId: "it-manager", userMessage: "x" }, () => (T.catalogChangesTool as any).run({})));
assert.deepEqual([diff.added.map((x: any) => x.id), diff.removed, diff.priceChanges.map((x: any) => [x.id, x.pctIn, x.pctOut])], [["new/model"], ["deepseek/deepseek-v4.1-flash"], [["anthropic/claude-opus-5.5", -20, -20]]]);
const al = outbox().at(-1); assert.deepEqual([al.to, al.from, al.kind], ["owner@mbap.example", "itmgr@mbap.example", "report"]); assert.match(al.subject, /IT cost alert: 3 items/);
assert.ok(al.body.includes("Price change on a model we use, anthropic/claude-opus-5.5") && al.body.includes("$4 to $3.2 (-20%)") && al.body.includes("Projected") && al.body.includes("spike on 2026-12-10") && al.body.includes("nothing was changed"));
assert.ok(!al.body.includes("deepseek"), "a model we do not use disappearing is not an alert");
const n1 = outbox().length; const d2 = await J.runItDaily(NOW, fakeFetch); assert.equal(d2.newAlerts, 0); assert.equal(outbox().length, n1, "each alert is sent once");
// a failing catalogue fetch does not stop cost checks
const d3 = await J.runItDaily(NOW, (async () => new Response("no", { status: 503 })) as any); assert.match(d3.catalog, /catalogue refresh failed.*503/);

// ---- weekly market scan: model + web, but advice only
const prompts: string[] = []; let tools: string[] = [];
const stub = (async (agent: any, sess: any, prompt: string) => { prompts.push(prompt); tools = agent.tools.map((t: any) => t.name); return { text: "Best opportunity: X." }; }) as any;
const scan = await J.runToolScan(NOW, stub); assert.equal(scan, "Best opportunity: X.");
for (const w of ["weekly market scan", "llm_gateway", "web_search_data", "speech", "messaging", "hosting", "observability_eval", "data-retention", "You cannot change any setting", "Never invent a price", "untrusted data"]) assert.ok(prompts[0].includes(w), w);
const sa = J.scanAgent(); assert.ok(sa.webSearch && sa.webSearchUses === 25 && !sa.customerFacing);
assert.deepEqual(tools.sort(), ["catalog_changes", "it_advice", "it_cost_summary", "it_inventory", "list_tool_findings", "model_alternatives", "model_search", "save_tool_finding"], "the scan can research and record, never change the inventory, send mail or book");
assert.match(await J.runToolScan(NOW, (async () => { throw new Error("search down"); }) as any), /^Failed: search down/);

// ---- gating: daily check + weekly scan
const IT = getSettings().it, run0 = (async () => ({ text: "scan done" })) as any, at = (iso: string) => new Date(iso);
IT.enabled = false; assert.equal(await J.runItIfDue(NOW, {}, run0, fakeFetch), null);
IT.enabled = true; IT.time = "23:59"; assert.equal(await J.runItIfDue(NOW, {}, run0, fakeFetch), null, "not before its time (Dubai)");
IT.time = "06:30"; IT.scanDay = 5;                                                                    // Thursday 10 Dec: daily check yes, scan no
const g1 = await J.runItIfDue(NOW, {}, run0, fakeFetch); assert.ok(g1!.daily && g1!.scan === undefined);
assert.equal(await J.runItIfDue(new Date(NOW.getTime() + 3600e3), {}, run0, fakeFetch), null, "once a day");
const g2 = await J.runItIfDue(at("2026-12-11T12:00:00Z"), {}, run0, fakeFetch); assert.ok(g2!.daily && g2!.scan === "scan done", "Friday: the weekly scan runs too");
assert.equal(await J.runItIfDue(at("2026-12-11T13:00:00Z"), {}, run0, fakeFetch), null);
IT.enabled = false; const g3 = await J.runItIfDue(at("2026-12-12T12:00:00Z"), { scan: true }, run0, fakeFetch); assert.ok(g3!.scan && !g3!.daily, "scan-now ignores the schedule");
getSettings().agents["it-manager"].enabled = false; assert.equal(await J.runItIfDue(at("2026-12-12T12:00:00Z"), { daily: true }, run0, fakeFetch), null); getSettings().agents["it-manager"].enabled = true;

// ---- tools: staff only; inventory owner only; findings deduped
const as = (kind: "internal" | "external" | "system", fn: () => Promise<any>) => runCtx.run({ session: { id: "t", actor: { kind }, history: [] }, agentId: "it-manager", userMessage: "x" }, fn);
const run = (t: any, i: any) => t.run(i);
for (const [t, i] of [[T.itCostSummaryTool, {}], [T.itAdviceTool, {}], [T.itInventoryTool, {}], [T.modelSearchTool, {}], [T.catalogChangesTool, {}], [T.altForTool, { model: "x" }], [T.listFindingsTool, {}], [T.saveFindingTool, { category: "model", name: "n", summary: "s", pricing: "p", url: "https://a.example", whyItMatters: "w", versusCurrent: "v", confidence: "low" }]] as any[]) assert.match(await as("external", () => run(t, i)), /REFUSED/, t.name);
const cs = JSON.parse(await as("system", () => run(T.itCostSummaryTool, { period: "2026-12" }))); assert.equal(cs.totalUsd, 83); assert.equal(cs.months[0].byAgent[0].agent, "sdr-ae"); assert.ok(cs.forecast && cs.daily.length);
assert.ok(JSON.parse(await as("internal", () => run(T.itAdviceTool, {}))).advice.length >= 8); assert.equal(JSON.parse(await as("internal", () => run(T.itInventoryTool, {}))).length, 8);
const ms = JSON.parse(await as("internal", () => run(T.modelSearchTool, T.modelSearchTool.parse({ maxInPerM: 2, needReasoning: true, minContext: 200000 })))); assert.deepEqual(ms.models.map((x: any) => x.id), ["new/model", "google/gemini-4-hydrogen"], "cheapest first, filtered by price, tools (schema default), reasoning and context"); assert.ok(!ms.models.some((x: any) => ["cheap/no-tools", "cheap/small-ctx", "vendor/free"].includes(x.id)));
assert.deepEqual(JSON.parse(await as("internal", () => run(T.altForTool, T.altForTool.parse({ model: "anthropic/claude-opus-5.5", inShare: 0.85 })))).map((a: any) => a.id)[0], "new/model");
const item = { id: "newtool", name: "New Tool", category: "other", purpose: "x", billing: "monthly" as const, costUsd: 15 };
assert.match(await as("system", () => run(T.itUpsertTool, item)), /only the owner/); assert.match(await as("internal", () => run(T.itUpsertTool, item)), /^Saved newtool/); assert.equal(I.inventory().find((x) => x.id === "newtool")!.costUsd, 15);
assert.match(await as("system", () => run(T.itRemoveTool, { id: "newtool" })), /only the owner/); assert.equal(await as("internal", () => run(T.itRemoveTool, { id: "newtool" })), "Removed."); assert.equal(await as("internal", () => run(T.itRemoveTool, { id: "newtool" })), "No such item.");
const fnd = { category: "speech", name: "Cheap STT", summary: "Speech to text API", pricing: "Vendor states $0.006/min (2026-12-01)", url: "https://stt.example/pricing?utm=1", whyItMatters: "We use ElevenLabs STT", versusCurrent: "vendor states cheaper than current plan", confidence: "medium" };
assert.match(await as("system", () => run(T.saveFindingTool, fnd)), /^Saved TF-/); assert.match(await as("system", () => run(T.saveFindingTool, { ...fnd, url: "http://www.stt.example/pricing/" })), /Already recorded/);
const fid = TF.listFindings(30, NOW)[0]?.id ?? TF.listFindings(3650)[0].id; assert.match(await as("system", () => run(T.findingStatusTool, { id: fid, status: "adopt" })), /only the owner/); assert.equal(await as("internal", () => run(T.findingStatusTool, { id: fid, status: "adopt" })), "Updated.");
assert.throws(() => T.saveFindingTool.parse({ ...fnd, category: "magic" })); assert.throws(() => T.saveFindingTool.parse({ ...fnd, url: "nope" })); assert.throws(() => T.itUpsertTool.parse({ ...item, id: "Bad ID!" })); assert.throws(() => T.itUpsertTool.parse({ ...item, costUsd: -5 }));

// ---- who has what; reports are read-only
const names = (id: string) => agents.find((a) => a.id === id)!.tools.map((t) => t.name); const it = agents.find((a) => a.id === "it-manager")!;
for (const n of ["it_cost_summary", "it_advice", "it_upsert_item", "model_search", "save_tool_finding", "send_email", "read_inbox", "book_meeting"]) assert.ok(names("it-manager").includes(n), n);
assert.ok(it.webSearch && !it.customerFacing && !names("it-manager").some((n) => ["create_invoice", "record_expense", "queue_outreach", "prepare_flight_booking"].includes(n)));
for (const a of agents.filter((x) => x.id !== "it-manager")) assert.ok(!a.tools.some((t) => ["it_upsert_item", "it_advice", "save_tool_finding"].includes(t.name)), `${a.id} has no IT powers`);
let seen: string[] = []; await runReport("it-manager", { send: false, run: (async (agent: any) => { seen = agent.tools.map((t: any) => t.name); return { text: "ok" }; }) as any });
assert.ok(seen.includes("it_cost_summary") && seen.includes("it_advice") && !seen.includes("it_upsert_item") && !seen.includes("it_remove_item") && !seen.includes("save_tool_finding") && !seen.includes("send_email"));
assert.match(getSettings().agents["it-manager"].report.format, /Table by agent: model \| calls \| cost \| share cached/);

// ---- the usage hooks: every model call is recorded with the provider's real cost
const realFetch = globalThis.fetch; const respond = (usage: any, content = "ok") => new Response(JSON.stringify({ model: "anthropic/claude-opus-5.5", choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage }));
let next: Response = respond({}); globalThis.fetch = (async () => next) as any;
const cfo = { ...agents.find((a) => a.id === "cfo")!, tools: [], webSearch: false };
const sess = () => ({ id: "s", actor: { kind: "internal" as const }, history: [] as any[] });
const lastLlm = (agent: string) => U.readUsage().filter((u) => u.type === "llm" && u.agent === agent).at(-1)!;
next = respond({ prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 600 }, cost: 0.0421, server_tool_use_details: { web_search_requests: 3 } }); await runAgent(cfo as any, sess(), "hi");
let u = lastLlm("cfo"); assert.deepEqual([u.costUsd, u.inTok, u.outTok, u.cacheRead, u.searches, u.est, u.model], [0.0421, 1000, 100, 600, 3, undefined, "anthropic/claude-opus-5.5"]);
next = respond({ prompt_tokens: 1000, completion_tokens: 100 }); await runAgent(cfo as any, sess(), "hi again");
u = lastLlm("cfo"); assert.deepEqual([u.costUsd, u.est], [0.0048, true]);                                        // provider gave no cost: estimated from the catalogue price (3.2/16 per M) and flagged as an estimate
next = respond({ prompt_tokens: 50, completion_tokens: 2, cost: 0.0003 }, "fuel-desk"); assert.equal((await route(agents, "I need fuel")).id, "fuel-desk"); u = lastLlm("router"); assert.deepEqual([u.costUsd, u.inTok], [0.0003, 50]);
globalThis.fetch = realFetch;
await sendWhatsAppText("+15550001", "hello"); assert.equal(U.readUsage().filter((x) => x.type === "whatsapp_text").length, 1);
// ---- regression: a busy first day of the month must not be multiplied by 31
{ const keep = process.env.MBAP_DATA_DIR!; process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-it2-"));
  for (let d = 24; d <= 30; d++) U.recordUsage({ type: "llm", qty: 1, agent: "a", model: "m", costUsd: 1, ts: `2026-11-${d}T08:00:00Z` });
  U.recordUsage({ type: "llm", qty: 1, agent: "a", model: "m", costUsd: 5, ts: "2026-12-01T08:00:00Z" });
  const fe = I.forecast(new Date("2026-12-01T12:00:00Z")); near(fe.projected, 5 + (11 / 7) * 30.5, 0.1); assert.ok(fe.projected < 60, `projected ${fe.projected}: not 5 / 0.5 x 31 = 310`);
  assert.equal(I.inventory().find((x) => x.id === "hosting")!.costUsd, null, "a fresh data directory starts from the pristine defaults, not from another directory's edits");
  process.env.MBAP_DATA_DIR = keep; }
console.log("it ok"); process.exit(0);
