// tellus Analytics, AI costs: our usage log summed by period, assistant and model; the OpenRouter account read without exposing the key.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-ai-"));
const { aiCosts, openRouterAccount, _resetOrCache } = await import("../src/core/aiCosts.js");
const now = new Date("2026-12-09T12:00:00Z");
const U = (ts: string, o: any) => ({ ts, type: "llm", qty: 1, ...o });
const usage: any[] = [
  U("2026-12-07T08:00:00Z", { agent: "owner-desk", model: "anthropic/claude-opus-5.5", costUsd: 0.12, inTok: 10000, outTok: 800 }),
  U("2026-12-07T23:59:59Z", { agent: "router", model: "x/small", costUsd: 0.001, inTok: 300, outTok: 5 }),
  U("2026-12-08T00:00:00Z", { agent: "owner-desk", model: "anthropic/claude-opus-5.5", costUsd: 0.08, est: true, inTok: 7000, outTok: 400, cacheRead: 5000 }),
  U("2026-11-20T10:00:00Z", { agent: "owner-desk", model: "anthropic/claude-opus-5.5", costUsd: 1 }), // outside the range below
  { ts: "2026-12-08T10:00:00Z", type: "whatsapp_text", qty: 1, costUsd: 0.05 },
];
const d = aiCosts({ from: "2026-12-07", to: "2026-12-09", group: "day" }, { "owner-desk": "Owner desk" }, now, usage);
assert.deepEqual(d.buckets.map((b) => [b.key, b.calls, b.costUsd]), [["2026-12-07", 2, 0.121], ["2026-12-08", 1, 0.08], ["2026-12-09", 0, 0]], "UTC days; 23:59:59 stays on its day");
assert.deepEqual([d.totals.costUsd, d.totals.calls, d.totals.inTok, d.totals.outTok, d.totals.cacheReadTok, d.totals.estimatedCalls, d.totals.otherServicesUsd], [0.201, 3, 17300, 1205, 5000, 1, 0.05]);
assert.equal(d.totals.avgCostPerCallUsd, 0.067);
assert.deepEqual(d.byAgent.map((r) => [r.name, r.calls, r.costUsd]), [["Owner desk", 2, 0.2], ["router", 1, 0.001]], "named, most expensive first");
assert.deepEqual(d.byModel.map((r) => r.name), ["anthropic/claude-opus-5.5", "x/small"]);
assert.equal(aiCosts({ group: "month" }, {}, now, usage).from, "2026-11-20", "all time starts at the first call");
assert.equal(aiCosts({}, {}, now, []).totals.avgCostPerCallUsd, null);

// OpenRouter account: reads /key and /credits with the server's key; the key is never part of the answer
process.env.OPENROUTER_API_KEY = "sk-or-test-SECRET"; delete process.env.LLM_PROVIDER;
const seen: string[] = [];
const fake = (async (url: string, init: any) => { seen.push(`${url} ${init.headers.authorization}`);
  if (url.endsWith("/key")) return new Response(JSON.stringify({ data: { usage: 12.5, limit: 100, limit_remaining: 87.5, usage_daily: 0.4, usage_weekly: 3, usage_monthly: 12.5 } }));
  return new Response(JSON.stringify({ data: { total_credits: 50, total_usage: 12.5 } })); }) as typeof fetch;
const a = await openRouterAccount(fake, Date.now());
assert.deepEqual([a.ok, a.balanceUsd, a.purchasedUsd, a.keyRemainingUsd, a.spentTodayUsd, a.spentMonthUsd], [true, 37.5, 50, 87.5, 0.4, 12.5]);
assert.ok(seen.every((x) => x.endsWith("Bearer sk-or-test-SECRET")) && !JSON.stringify(a).includes("SECRET"), "key sent to OpenRouter only, never returned");
_resetOrCache();
const noCredits = (async (url: string) => url.endsWith("/key") ? new Response(JSON.stringify({ data: { usage: 1 } })) : new Response("no", { status: 403 })) as typeof fetch;
const b = await openRouterAccount(noCredits, Date.now()); assert.equal(b.ok, true); assert.equal(b.balanceUsd, null, "a key that cannot read /credits still shows its own spend");
_resetOrCache();
const down = (async () => new Response("x", { status: 401 })) as typeof fetch;
const c = await openRouterAccount(down, Date.now()); assert.equal(c.ok, false); assert.match(c.error!, /OpenRouter 401/);
console.log("ai costs ok");

// Instinct reports its own calls; bad figures are refused whole
{ const { instinctUsage } = await import("../src/core/aiCosts.js"); const { readUsage } = await import("../src/core/usage.js");
  const t = new Date("2026-12-09T12:00:00Z");
  assert.deepEqual(instinctUsage({ model: "anthropic/claude-sonnet-5.5", inputTokens: 1200, outputTokens: 300, costUsd: 0.011, ts: "2026-12-09T11:00:00Z" }, t), { status: 200, body: { recorded: 1, estimated: 0 } });
  assert.equal(instinctUsage({ calls: [{ model: "m", costUsd: 0.01 }, { model: "m", costUsd: 99 }] }, t).status, 400, "one bad call refuses the batch");
  assert.equal(instinctUsage({ model: "m", costUsd: 0.01, ts: "2026-11-01T00:00:00Z" }, t).status, 400, "old times refused");
  assert.equal(instinctUsage({ model: "m", costUsd: 0.01, inputTokens: 1.5 }, t).status, 400);
  assert.equal(instinctUsage({ costUsd: 0.01 }, t).status, 400);
  const mine = readUsage().filter((u) => u.agent === "instinct"); assert.equal(mine.length, 1); assert.deepEqual([mine[0].ts, mine[0].inTok, mine[0].outTok, mine[0].costUsd], ["2026-12-09T11:00:00.000Z", 1200, 300, 0.011]);
  console.log("instinct usage ok"); }

// cost per request: every cost goes to the request it served; quote stage until the client accepted, fulfil after
{ const { requestCosts } = await import("../src/core/aiCosts.js"); const { withCostRef, recordUsage, readUsage, contactRef } = await import("../src/core/usage.js"); const { saveJson } = await import("../src/core/persist.js");
  await withCostRef("Q-0009", async () => { await Promise.resolve(); recordUsage({ type: "llm", agent: "x", model: "m", qty: 1, costUsd: 0.5 }); });
  assert.equal(readUsage().at(-1)!.ref, "Q-0009", "a cost recorded inside withCostRef carries the request, across awaits");
  recordUsage({ type: "llm", agent: "x", model: "m", qty: 1 }); assert.equal(readUsage().at(-1)!.ref, undefined, "and nothing outside it");
  assert.equal(contactRef({ email: " Ops@Air.example " }), "contact:ops@air.example"); assert.equal(contactRef({ phone: "+971 50 123" }), "contact:97150123");
  const q = (id: string, created: string, o: any = {}) => ({ id, created, updated: created, status: "sent", channel: "email", contact: { email: "ops@air.example", company: "Air" }, flags: [], missing: [], infoRequests: 0, ...o });
  saveJson("quotes", { seq: 4, quotes: [q("Q-0001", "2026-12-09T08:00:05Z", { airport: "OMDB", litres: 8000, contact: { email: "ops@air.example", company: "TEST" } }), q("Q-0002", "2026-12-09T08:30:00Z", { revisionOf: "Q-0001" }),
    q("Q-0003", "2026-12-09T09:00:00Z", { contact: { email: "other@b.example" } })], processed: [], acks: {}, promises: {} });
  saveJson("logistics", { n: 1, jobs: [{ id: "U-0001", quoteId: "Q-0002", created: "2026-12-09T10:00:00Z", updated: "2026-12-10T09:00:00Z", status: "fuelled", events: [] }], messages: [], parties: [], alerts: [] });
  process.env.MSG_PRICE_USD = "sms=0.05, whatsapp_text=0";
  const L = (ts: string, ref: string | undefined, costUsd: number, o: any = {}) => ({ ts, type: "llm", qty: 1, model: "m", costUsd, ...(ref ? { ref } : {}), ...o });
  const usage: any[] = [
    L("2026-12-09T08:00:00Z", "contact:ops@air.example", 0.01),      // the "received" note, seconds before the quote existed
    L("2026-12-09T08:00:06Z", "Q-0001", 0.10),                        // reading the client's words, review
    L("2026-12-09T08:30:01Z", "Q-0002", 0.05),                        // a revision: same request
    { ts: "2026-12-09T08:31:00Z", type: "email_sent", qty: 1, ref: "Q-0002" },
    L("2026-12-09T10:00:00Z", "Q-0002", 0.20),                        // after acceptance: fulfil
    { ts: "2026-12-09T11:00:00Z", type: "sms", qty: 2, ref: "Q-0001" }, // priced from MSG_PRICE_USD
    { ts: "2026-12-09T11:05:00Z", type: "whatsapp_template", qty: 1, ref: "Q-0001" }, // no price: counted only
    L("2026-12-11T09:00:00Z", "contact:ops@air.example", 0.03),      // a payment proof two days later: latest earlier request
    L("2026-12-09T09:00:30Z", "Q-0003", 0.07),
    L("2026-12-09T12:00:00Z", undefined, 0.40),                       // the owner's chat: shared
    L("2026-12-09T12:00:00Z", "contact:nobody@z.example", 0.02),     // a client who never got a quote: shared
  ];
  const r = requestCosts({ from: "2026-12-09", to: "2026-12-11" }, new Date("2026-12-11T12:00:00Z"), usage);
  const a = r.requests.find((x) => x.quoteId === "Q-0001")!, b = r.requests.find((x) => x.quoteId === "Q-0003")!;
  assert.equal(r.requests.length, 2, "a revision is not a separate request");
  assert.deepEqual([a.test, a.stage, a.quoteUsd, a.fulfilUsd, a.totalUsd, a.aiCalls, a.unpricedMessages], [true, "fulfilled", 0.16, 0.33, 0.49, 5, 1], "quote = that quote's own cost; total = quote + fulfil; shared costs are not spread");
  assert.deepEqual(a.messages, { email_sent: 1, sms: 2, whatsapp_template: 1 });
  assert.deepEqual([b.stage, b.quoteUsd, b.fulfilUsd], ["sent", 0.07, 0]);
  assert.deepEqual([r.summary.requests, r.summary.fulfilled, r.summary.avgAnswerQuoteUsd, r.summary.avgFulfilUsd, r.summary.avgFullUsd, r.summary.sharedUsd, r.summary.sharedAiCalls], [2, 1, 0.115, 0.33, 0.49, 0.42, 2]);
  delete process.env.MSG_PRICE_USD;
  // Instinct can tag its calls with the quote, the job or the client
  const { instinctUsage } = await import("../src/core/aiCosts.js"), t = new Date("2026-12-09T12:00:00Z");
  assert.equal(instinctUsage({ calls: [{ model: "m", costUsd: 0.01, jobId: "U-0001" }, { model: "m", costUsd: 0.01, contactEmail: "Ops@Air.example" }, { model: "m", costUsd: 0.01, quoteId: "Q-0003" }] }, t).status, 200);
  assert.deepEqual(readUsage().slice(-3).map((u) => u.ref), ["Q-0002", "contact:ops@air.example", "Q-0003"]);
  assert.equal(instinctUsage({ model: "m", costUsd: 0.01, jobId: "U-9999" }, t).status, 400);
  console.log("cost per request ok"); }

// Instinct cannot see its dollars: tokens are priced from the model's list price, marked as estimated
{ const { instinctUsage } = await import("../src/core/aiCosts.js"); const { readUsage } = await import("../src/core/usage.js"); const { saveJson } = await import("../src/core/persist.js"); const { modelPricesIfDue, loadCatalog, priceFor } = await import("../src/core/modelCatalog.js");
  saveJson("model-catalog", { fetched: "2026-12-09T00:00:00Z", models: [{ id: "anthropic/claude-sonnet-5.5", name: "S", ctx: 1, inPerM: 3, outPerM: 15, tools: true, reasoning: true }] });
  assert.equal(priceFor("Claude Sonnet 5.5")?.id, "anthropic/claude-sonnet-5.5"); assert.equal(priceFor("anthropic/claude-opus-5.5")?.id, "claude-opus-5-5", "falls back to the direct list"); assert.equal(priceFor("gpt-x"), null);
  const t = new Date("2026-12-09T12:00:00Z");
  const r = instinctUsage({ calls: [{ model: "anthropic/claude-sonnet-5.5", inputTokens: 10000, outputTokens: 2000, costUsd: 0, quoteId: "Q-0001" }, { model: "Claude Sonnet 5.5", inputTokens: 1000, outputTokens: 0 }, { model: "gpt-x", inputTokens: 5, outputTokens: 5 }, { model: "anthropic/claude-sonnet-5.5", costUsd: 0.2 }] }, t);
  assert.deepEqual(r, { status: 200, body: { recorded: 4, estimated: 2, unpriced: ["gpt-x"], note: (r.body as any).note } });
  const last = readUsage().slice(-4); assert.deepEqual(last.map((u) => [u.costUsd, u.est]), [[0.06, true], [0.003, true], [undefined, undefined], [0.2, undefined]], "0 + tokens = estimate; a reported cost is kept");
  // the catalogue refreshes once a day, retries at most hourly
  let calls = 0; const f = (async () => { calls++; return new Response(JSON.stringify({ data: [{ id: "a/b", pricing: { prompt: "0.000001", completion: "0.000002" } }] })); }) as typeof fetch;
  await modelPricesIfDue(Date.parse("2026-12-09T12:00:00Z"), f); assert.equal(calls, 0, "fresh: no fetch");
  await modelPricesIfDue(Date.parse("2026-12-10T12:00:00Z"), f); assert.equal(calls, 1); assert.deepEqual(loadCatalog().models.map((m) => [m.id, m.inPerM, m.outPerM]), [["a/b", 1, 2]]);
  console.log("instinct pricing ok"); }
{ const { aiCosts } = await import("../src/core/aiCosts.js"), t = new Date("2026-12-09T12:00:00Z");
  const u = [{ ts: "2026-12-09T10:00:00Z", type: "llm", agent: "sdr-ae", model: "m", qty: 1, costUsd: 0.01, inTok: 100, outTok: 10 }, { ts: "2026-12-09T10:00:00Z", type: "llm", agent: "instinct", model: "m", qty: 1, costUsd: 5, inTok: 9000, outTok: 900 }] as any;
  const r = aiCosts({ from: "2026-12-09", to: "2026-12-09" }, {}, t, u); assert.deepEqual([r.totals.costUsd, r.totals.calls, r.byAgent.some((a: any) => /instinct/i.test(JSON.stringify(a)))], [0.01, 1, false], "Instinct (a fixed subscription) is never in the AI cost figures");
  console.log("instinct excluded ok"); }
{ const { requestRefIn } = await import("../src/core/aiCosts.js"); const { saveJson } = await import("../src/core/persist.js");
  saveJson("logistics", { n: 1, jobs: [{ id: "U-0001", quoteId: "Q-0006", created: "2026-12-09T10:00:00Z", updated: "2026-12-09T10:00:00Z", status: "fuelled", events: [] }], messages: [], parties: [], alerts: [] });
  assert.equal(requestRefIn("payment received for Q-0006, USD 9144"), "Q-0006"); assert.equal(requestRefIn("U-0001 fuelled 8000 L"), "Q-0006", "a job names its quote");
  assert.equal(requestRefIn("compare Q-0005 and Q-0006"), undefined, "two requests: shared"); assert.equal(requestRefIn("how are sales this week?"), undefined);
  console.log("owner desk tagging ok"); }
