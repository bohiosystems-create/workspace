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
  assert.deepEqual(instinctUsage({ model: "anthropic/claude-sonnet-5.5", inputTokens: 1200, outputTokens: 300, costUsd: 0.011, ts: "2026-12-09T11:00:00Z" }, t), { status: 200, body: { recorded: 1 } });
  assert.equal(instinctUsage({ calls: [{ model: "m", costUsd: 0.01 }, { model: "m", costUsd: 99 }] }, t).status, 400, "one bad call refuses the batch");
  assert.equal(instinctUsage({ model: "m", costUsd: 0.01, ts: "2026-11-01T00:00:00Z" }, t).status, 400, "old times refused");
  assert.equal(instinctUsage({ model: "m", costUsd: 0.01, inputTokens: 1.5 }, t).status, 400);
  assert.equal(instinctUsage({ costUsd: 0.01 }, t).status, 400);
  const mine = readUsage().filter((u) => u.agent === "instinct"); assert.equal(mine.length, 1); assert.deepEqual([mine[0].ts, mine[0].inTok, mine[0].outTok, mine[0].costUsd], ["2026-12-09T11:00:00.000Z", 1200, 300, 0.011]);
  console.log("instinct usage ok"); }
