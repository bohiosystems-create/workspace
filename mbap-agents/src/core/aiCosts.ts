import { readUsage, type Usage } from "./usage.js";
import { utcDay } from "./clock.js";
import { addDay, keyOf, type Group } from "./analytics.js";

/**
 * tellus Analytics, "AI costs": what the AI calls cost, from our own usage log (usage.jsonl: every model call with the cost the provider
 * reported, or an estimate from token counts when it did not), plus the OpenRouter account's own figures (balance and spend) when that is the provider.
 * Days are UTC days, as everywhere else.
 */
export interface AiBucket { key: string; costUsd: number; calls: number; inTok: number; outTok: number }
interface Row { name: string; calls: number; costUsd: number; inTok: number; outTok: number }
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

export function aiCosts(o: { from?: string; to?: string; group?: Group }, names: Record<string, string> = {}, now = new Date(), usage: Usage[] = readUsage()) {
  const g: Group = ["day", "week", "month", "year"].includes(o.group as string) ? o.group! : "day", ok = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const llm = usage.filter((u) => u.type === "llm"), today = utcDay(now), first = llm.map((u) => u.ts.slice(0, 10)).sort()[0];
  const from = ok(o.from) ? o.from! : first ?? today, to = ok(o.to) ? o.to! : today;
  const keys: string[] = []; for (let d = from, i = 0; d <= to && i < 4000; d = addDay(d, 1), i++) { const k = keyOf(d, g); if (keys.at(-1) !== k) keys.push(k); }
  const B = new Map<string, AiBucket>(keys.slice(-400).map((k) => [k, { key: k, costUsd: 0, calls: 0, inTok: 0, outTok: 0 }]));
  const inR = (u: Usage) => { const d = u.ts.slice(0, 10); return d >= from && d <= to; }, cost = (u: Usage) => (typeof u.costUsd === "number" && u.costUsd > 0 ? u.costUsd : 0);
  const sel = llm.filter(inR), byAgent = new Map<string, Row>(), byModel = new Map<string, Row>();
  const add = (m: Map<string, Row>, name: string, u: Usage) => { const r = m.get(name) ?? { name, calls: 0, costUsd: 0, inTok: 0, outTok: 0 }; r.calls += u.qty || 1; r.costUsd += cost(u); r.inTok += u.inTok ?? 0; r.outTok += u.outTok ?? 0; m.set(name, r); };
  for (const u of sel) {
    const b = B.get(keyOf(u.ts.slice(0, 10), g)); if (b) { b.calls += u.qty || 1; b.costUsd += cost(u); b.inTok += u.inTok ?? 0; b.outTok += u.outTok ?? 0; }
    add(byAgent, names[u.agent ?? ""] ?? u.agent ?? "other", u); add(byModel, u.model ?? "unknown", u);
  }
  const other = usage.filter((u) => u.type !== "llm" && inR(u) && cost(u) > 0), sum = (xs: Usage[], f: (u: Usage) => number) => xs.reduce((a, u) => a + f(u), 0);
  const total = sum(sel, cost), calls = sum(sel, (u) => u.qty || 1), list = (m: Map<string, Row>) => [...m.values()].map((r) => ({ ...r, costUsd: r4(r.costUsd) })).sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls);
  return { from, to, group: g,
    buckets: [...B.values()].map((b) => ({ ...b, costUsd: r4(b.costUsd) })),
    totals: { costUsd: r4(total), calls, inTok: sum(sel, (u) => u.inTok ?? 0), outTok: sum(sel, (u) => u.outTok ?? 0), cacheReadTok: sum(sel, (u) => u.cacheRead ?? 0),
      avgCostPerCallUsd: calls ? r4(total / calls) : null, estimatedCalls: sel.filter((u) => u.est).length, otherServicesUsd: r4(sum(other, cost)) },
    byAgent: list(byAgent), byModel: list(byModel) };
}

/** The OpenRouter account behind OPENROUTER_API_KEY: balance left and spend. Read-only; the key itself never leaves the server. Cached 5 minutes. */
export interface OrAccount { ok: boolean; error?: string; balanceUsd?: number | null; purchasedUsd?: number | null; keyLimitUsd?: number | null; keyRemainingUsd?: number | null; spentTodayUsd?: number | null; spentWeekUsd?: number | null; spentMonthUsd?: number | null; spentAllUsd?: number | null; checked: string }
let cache: { at: number; v: OrAccount } | null = null;
const num = (v: unknown) => (typeof v === "number" && isFinite(v) ? r4(v) : null);
export async function openRouterAccount(f: typeof fetch = fetch, now = Date.now()): Promise<OrAccount> {
  if (cache && now - cache.at < 5 * 60e3) return cache.v;
  const checked = new Date(now).toISOString(), key = process.env.OPENROUTER_API_KEY, base = process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1";
  if (process.env.LLM_PROVIDER === "anthropic") return { ok: false, error: "The AI runs on Anthropic directly, not OpenRouter: see the Anthropic console for the balance.", checked };
  if (!key) return { ok: false, error: "OPENROUTER_API_KEY is not set on the server.", checked };
  const get = async (path: string) => { const r = await f(`${base}${path}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error(`OpenRouter ${r.status}`); return ((await r.json()) as { data?: any }).data ?? {}; };
  let v: OrAccount;
  try {
    const k = await get("/key"), c = await get("/credits").catch(() => null); // /credits is account-wide; some keys may not be allowed to read it
    v = { ok: true, checked, purchasedUsd: c ? num(c.total_credits) : null, balanceUsd: c && num(c.total_credits) !== null && num(c.total_usage) !== null ? r4(c.total_credits - c.total_usage) : null,
      keyLimitUsd: num(k.limit), keyRemainingUsd: num(k.limit_remaining), spentTodayUsd: num(k.usage_daily), spentWeekUsd: num(k.usage_weekly), spentMonthUsd: num(k.usage_monthly), spentAllUsd: num(k.usage) };
  } catch (e) { v = { ok: false, error: `Could not read the OpenRouter account (${String((e as Error).message ?? e).slice(0, 80)}).`, checked }; }
  cache = { at: now, v }; return v;
}
export const _resetOrCache = () => { cache = null; };
