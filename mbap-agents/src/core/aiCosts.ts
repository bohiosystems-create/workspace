import { readUsage, recordUsage, type Usage } from "./usage.js";
import { utcDay } from "./clock.js";
import { addDay, keyOf, type Group } from "./analytics.js";
import { loadJson } from "./persist.js";
import { priceFor } from "./modelCatalog.js";
import { isTestQuote } from "./supplierGuard.js";
import type { Quote } from "./quoting.js";
import type { Job } from "./logistics.js";

/**
 * tellus Analytics, "AI costs": what the AI calls cost, from our own usage log (usage.jsonl: every model call with the cost the provider
 * reported, or an estimate from token counts when it did not), plus the OpenRouter account's own figures (balance and spend) when that is the provider.
 * Days are UTC days, as everywhere else.
 */
export interface AiBucket { key: string; costUsd: number; calls: number; inTok: number; outTok: number }
interface Row { name: string; calls: number; costUsd: number; inTok: number; outTok: number }
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

/** Instinct is a fixed subscription, booked as a separate expense: its calls never count in the AI cost figures. */
const metered = (u: Usage) => u.agent !== "instinct";
/** The one request an owner-desk message is about ("payment received for Q-0006", "U-0001 fuelled"), so its cost lands on that request. None when it names no request or several. */
export function requestRefIn(text: string): string | undefined {
  const jobs = loadJson<{ jobs: Job[] }>("logistics", { jobs: [] } as any).jobs ?? [], ids = new Set<string>();
  for (const m of text.matchAll(/\bQ-\d{4,}\b/gi)) ids.add(m[0].toUpperCase());
  for (const m of text.matchAll(/\bU-\d{4,}\b/gi)) { const j = jobs.find((x) => x.id === m[0].toUpperCase()); if (j) ids.add(j.quoteId); }
  return ids.size === 1 ? [...ids][0] : undefined;
}
export function aiCosts(o: { from?: string; to?: string; group?: Group }, names: Record<string, string> = {}, now = new Date(), usage: Usage[] = readUsage()) {
  usage = usage.filter(metered);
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

/**
 * Instinct reports its own AI calls (POST /api/v1/usage) so tellus shows them beside ours, under "Instinct".
 * Body: one call { model, inputTokens, outputTokens, costUsd, ts?, quoteId? | jobId? | contactEmail? | contactPhone? } or { calls: [up to 200 of those] }.
 * The quote (or job, or the client before the quote exists) puts the call into that request's cost. Figures are checked, never trusted blindly:
 * a cost must be 0..50 USD per call, tokens 0..5M, a time (if given) within the last 7 days and not in the future.
 * Without a cost (or with 0), the tokens are priced from the model's list price (the OpenRouter catalogue) and marked as estimated.
 */
export function instinctUsage(b: unknown, now = new Date()): { status: number; body: unknown } {
  const list = Array.isArray((b as any)?.calls) ? (b as any).calls : [b];
  if (!list.length || list.length > 200) return { status: 400, body: { error: "send 1 to 200 calls" } };
  let estimated = 0; const unpriced = new Set<string>();
  const ok: Omit<Usage, "ts">[] & { ts?: string }[] = [], tok = (v: unknown) => (v === undefined ? 0 : Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 5e6 ? (v as number) : NaN);
  for (const [i, c] of list.entries()) {
    const model = typeof c?.model === "string" ? c.model.trim().slice(0, 100) : "", cost = c?.costUsd, inT = tok(c?.inputTokens), outT = tok(c?.outputTokens);
    if (!model) return { status: 400, body: { error: `call ${i}: model is required` } };
    if (cost !== undefined && cost !== null && !(typeof cost === "number" && cost >= 0 && cost <= 50)) return { status: 400, body: { error: `call ${i}: costUsd, if given, must be a number from 0 to 50` } };
    if (Number.isNaN(inT) || Number.isNaN(outT)) return { status: 400, body: { error: `call ${i}: inputTokens and outputTokens must be whole numbers from 0 to 5,000,000` } };
    let ts: string | undefined; if (c?.ts !== undefined) { const t = Date.parse(String(c.ts)); if (Number.isNaN(t) || t > now.getTime() + 5 * 60e3 || t < now.getTime() - 7 * 864e5) return { status: 400, body: { error: `call ${i}: ts must be an ISO time within the last 7 days` } }; ts = new Date(t).toISOString(); }
    let ref: string | undefined; const qid = typeof c?.quoteId === "string" ? c.quoteId.trim() : "", jid = typeof c?.jobId === "string" ? c.jobId.trim() : "";
    if (qid) { if (!/^Q-\d{4,}$/.test(qid)) return { status: 400, body: { error: `call ${i}: quoteId looks like Q-0001` } }; ref = qid; }
    else if (jid) { const j = loadJson<{ jobs: Job[] }>("logistics", { jobs: [] } as any).jobs?.find((x) => x.id === jid); if (!j) return { status: 400, body: { error: `call ${i}: unknown jobId` } }; ref = j.quoteId; }
    else { const e = typeof c?.contactEmail === "string" ? c.contactEmail.trim().toLowerCase().slice(0, 120) : "", ph = typeof c?.contactPhone === "string" ? c.contactPhone.replace(/\D/g, "").slice(0, 20) : ""; if (e || ph) ref = e ? `contact:${e}` : `contact:${ph}`; }
    // no cost (or 0) with tokens: price the tokens from the model's list price, marked as an estimate; an unknown model is kept unpriced and reported back
    let usd: number | undefined = typeof cost === "number" && cost > 0 ? cost : undefined, est = false;
    if (usd === undefined && inT + outT > 0) { const p = priceFor(model); if (p) { usd = +((inT * p.inPerM + outT * p.outPerM) / 1e6).toFixed(6); est = true; } else unpriced.add(model); }
    else if (usd === undefined && cost === 0) usd = 0;
    if (est) estimated++;
    ok.push({ type: "llm", agent: "instinct", model, qty: 1, ...(usd !== undefined ? { costUsd: usd } : {}), ...(est ? { est: true } : {}), inTok: inT, outTok: outT, ...(ts ? { ts } : {}), ...(ref ? { ref } : {}) } as any);
  }
  for (const u of ok) recordUsage(u as any);
  return { status: 200, body: { recorded: ok.length, estimated, ...(unpriced.size ? { unpriced: [...unpriced], note: "No list price for these models: send costUsd, or the model id as OpenRouter writes it (for example anthropic/claude-sonnet-5.5)." } : {}) } };
}

/**
 * The cost of each client request, from first contact to delivery. Every recorded cost carries the request it served (usage.ref):
 * a quote id, or the client ("contact:...") before the quote existed. A client's cost goes to the request it led to (their next quote
 * within 6 hours), otherwise to their latest earlier request (within 60 days: a payment proof, a later question).
 * "Answer and quote" is everything until the client accepted (the logistics job opened); "fulfil" is everything after.
 * Messages without a provider price are counted, and priced from MSG_PRICE_USD ("sms=0.05,whatsapp_template=0.04,...") when set.
 * Costs tied to no request (the owner's general chats, supplier price mail) are not put on any request: they show in the period totals only.
 */
const msgPrices = (): Record<string, number> => Object.fromEntries((process.env.MSG_PRICE_USD ?? "").split(",").map((x) => x.split("=").map((y) => y.trim())).filter(([k, v]) => k && Number(v) >= 0).map(([k, v]) => [k, Number(v)]));
export function requestCosts(o: { from?: string; to?: string }, now = new Date(), usage: Usage[] = readUsage()) {
  usage = usage.filter(metered);
  const quotes = loadJson<{ quotes: Quote[] }>("quotes", { quotes: [] }).quotes, jobs = loadJson<{ jobs: Job[] }>("logistics", { jobs: [] } as any).jobs ?? [], price = msgPrices();
  const byId = new Map(quotes.map((q) => [q.id, q])), root = (id: string) => { let q = byId.get(id), n = 0; while (q?.revisionOf && byId.get(q.revisionOf) && n++ < 50) q = byId.get(q.revisionOf); return q; };
  const keyOfC = (c: Quote["contact"]) => (c?.email ? `contact:${c.email.toLowerCase()}` : c?.phone ? `contact:${c.phone.replace(/\D/g, "")}` : "");
  const roots = quotes.filter((q) => !q.revisionOf), byContact = new Map<string, Quote[]>();
  for (const q of roots) { const k = keyOfC(q.contact); if (k) byContact.set(k, [...(byContact.get(k) ?? []), q]); }
  for (const l of byContact.values()) l.sort((a, b) => a.created.localeCompare(b.created));
  const jobOf = new Map(jobs.map((j) => [root(j.quoteId)?.id ?? j.quoteId, j]));
  const resolve = (u: Usage): Quote | undefined => { if (!u.ref) return undefined; if (/^Q-/.test(u.ref)) return root(u.ref); if (/^U-/.test(u.ref)) { const j = jobs.find((x) => x.id === u.ref); return j ? root(j.quoteId) : undefined; } const l = byContact.get(u.ref) ?? [], t = Date.parse(u.ts);
    return l.find((q) => Date.parse(q.created) >= t && Date.parse(q.created) - t <= 6 * 3600e3) ?? [...l].reverse().find((q) => Date.parse(q.created) <= t && t - Date.parse(q.created) <= 60 * 864e5); };
  const costOf = (u: Usage) => (typeof u.costUsd === "number" && u.costUsd > 0 ? u.costUsd : u.type !== "llm" && price[u.type] !== undefined ? price[u.type] * (u.qty || 1) : 0);
  type Acc = { quoteUsd: number; fulfilUsd: number; aiCalls: number; messages: Record<string, number>; unpriced: number; unpricedAi: number; estAi: number };
  const acc = new Map<string, Acc>(), shared = { usd: 0, aiCalls: 0 }, ok = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const from = ok(o.from) ? o.from! : "0000-00-00", to = ok(o.to) ? o.to! : utcDay(now), inR = (d: string) => d >= from && d <= to;
  for (const u of usage) {
    const q = resolve(u), c = costOf(u);
    if (!q) { if (inR(u.ts.slice(0, 10)) && (c > 0 || u.type === "llm")) { shared.usd += c; if (u.type === "llm") shared.aiCalls += u.qty || 1; } continue; }
    const a = acc.get(q.id) ?? { quoteUsd: 0, fulfilUsd: 0, aiCalls: 0, messages: {}, unpriced: 0, unpricedAi: 0, estAi: 0 }, j = jobOf.get(q.id);
    if (u.type === "llm" && !(typeof u.costUsd === "number")) a.unpricedAi += u.qty || 1; if (u.type === "llm" && u.est) a.estAi += u.qty || 1;
    if (j && Date.parse(u.ts) >= Date.parse(j.created) - 5 * 60e3) a.fulfilUsd += c; else a.quoteUsd += c; // fulfil starts with reading the acceptance (the order opens a few seconds after it)
    if (u.type === "llm") a.aiCalls += u.qty || 1; else { a.messages[u.type] = (a.messages[u.type] ?? 0) + (u.qty || 1); if (!(typeof u.costUsd === "number") && price[u.type] === undefined && u.type !== "email_sent") a.unpriced += u.qty || 1; }
    acc.set(q.id, a);
  }
  const sentRoots = new Set(quotes.filter((q) => q.sent || ["sent", "accepted", "expired"].includes(q.status as string)).map((q) => root(q.id)?.id ?? q.id));
  const rows = roots.filter((q) => inR(utcDay(new Date(q.created)))).map((q) => { const a = acc.get(q.id) ?? { quoteUsd: 0, fulfilUsd: 0, aiCalls: 0, messages: {}, unpriced: 0, unpricedAi: 0, estAi: 0 }, j = jobOf.get(q.id);
    return { quoteId: q.id, created: q.created, test: isTestQuote(q), client: q.contact?.company || q.contact?.name || q.contact?.email || q.contact?.phone || "", airport: q.airport ?? "", litres: q.litres ?? null,
      stage: j?.status === "fuelled" ? "fulfilled" : j ? "accepted" : q.status, quoted: sentRoots.has(q.id) || !!j, quoteUsd: r4(a.quoteUsd), fulfilUsd: r4(a.fulfilUsd), totalUsd: r4(a.quoteUsd + a.fulfilUsd), aiCalls: a.aiCalls, estimatedAiCalls: a.estAi, unpricedAiCalls: a.unpricedAi, messages: a.messages, unpricedMessages: a.unpriced }; })
    .sort((a, b) => b.created.localeCompare(a.created));
  // Quote = only what producing and sending that quote cost; Fulfil = everything after the client accepted. Costs tied to no request
  // (the owner's general chats, supplier price mail) stay in the period totals and are not spread over requests.
  // A request is one whole process (many AI calls and messages), never one call. Quote average: only requests that actually got a
  // quotation sent (a declined or unanswered request is not a quote, and would pull the average down). Fulfil and Total: delivered ones only.
  const avg = (xs: number[]) => (xs.length ? r4(xs.reduce((s, x) => s + x, 0) / xs.length) : null), done = rows.filter((r) => r.stage === "fulfilled"), quoted = rows.filter((r) => r.quoted);
  return { from: ok(o.from) ? from : rows.at(-1)?.created.slice(0, 10) ?? utcDay(now), to,
    summary: { requests: rows.length, quoted: quoted.length, fulfilled: done.length, avgAnswerQuoteUsd: avg(quoted.map((r) => r.quoteUsd)), notQuotedUsd: r4(rows.filter((r) => !r.quoted).reduce((s, r) => s + r.quoteUsd, 0)), avgFulfilUsd: avg(done.map((r) => r.fulfilUsd)), avgFullUsd: avg(done.map((r) => r.totalUsd)),
      sharedUsd: r4(shared.usd), sharedAiCalls: shared.aiCalls, sharedPerRequestUsd: rows.length ? r4(shared.usd / rows.length) : null, unpricedMessages: rows.reduce((s, r) => s + r.unpricedMessages, 0), estimatedAiCalls: rows.reduce((s, r) => s + r.estimatedAiCalls, 0), unpricedAiCalls: rows.reduce((s, r) => s + r.unpricedAiCalls, 0) },
    requests: rows.slice(0, 300) };
}
