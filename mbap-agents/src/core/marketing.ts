import { createSign } from "node:crypto";
import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { getSettings } from "./settings.js";
import { askModel } from "./openrouter.js";
import { looksLikePnl } from "./pnlGuard.js";
import { PRICING } from "../knowledge/pricing.js";
import type { Session } from "./types.js";

/**
 * Marketing: SEO, visibility in AI engines (answer engines), content and campaign recommendations.
 * Everything that can be MEASURED is measured in code (rankings from Search Console, whether AI engines name MBAP, site audit, content checks);
 * the agent interprets and writes. It never publishes, posts or spends: content and campaigns wait for the owner.
 */
type Actor = Session["actor"]["kind"];
const day = (d: Date) => d.toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.floor((Date.parse(b) - Date.parse(a)) / 864e5);
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const host = (u: string) => { try { return new URL(/^https?:/i.test(u) ? u : "https://" + u).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };

export interface Keyword { id: string; query: string; page?: string; added: string }
export interface RankObs { query: string; date: string; source: "search_console" | "csv" | "manual"; position: number; clicks: number; impressions: number; page?: string }
export interface Prompt { id: string; text: string; added: string }
export interface Probe { id: string; promptId: string; engine: string; date: string; mentioned: boolean; ownDomainCited: boolean; competitors: string[]; cited: string[]; excerpt: string; costUsd?: number }
export type ContentType = "blog" | "linkedin" | "x" | "newsletter" | "faq" | "landing";
export type ContentStatus = "draft" | "ready_for_review" | "needs_changes" | "approved" | "published" | "rejected";
export interface Content { id: string; type: ContentType; title: string; keyword?: string; metaDescription?: string; body: string; sources: string[]; status: ContentStatus; created: string; updated: string; note?: string }
export type Channel = "linkedin" | "x" | "newsletter" | "email" | "events" | "search_ads" | "whatsapp" | "partnerships" | "other";
export interface Campaign { id: string; channel: Channel; title: string; audience: string; objective: string; message: string; budgetUsd: number; durationDays: number; expectedKpi: string; rationale: string; status: "proposed" | "approved" | "rejected" | "done"; created: string; high?: boolean; note?: string }
interface Store { n: Record<string, number>; keywords: Keyword[]; ranks: RankObs[]; prompts: Prompt[]; probes: Probe[]; competitors: string[]; content: Content[]; campaigns: Campaign[]; audits: SiteAudit[] }
const empty = (): Store => ({ n: {}, keywords: [], ranks: [], prompts: [], probes: [], competitors: [], content: [], campaigns: [], audits: [] });
const st = (): Store => ({ ...empty(), ...loadJson<Store>("marketing", empty()) });
const save = (s: Store) => saveJson("marketing", s);
const nid = (s: Store, p: string) => `${p}-${String((s.n[p] = (s.n[p] ?? 0) + 1)).padStart(4, "0")}`;

export const siteUrl = () => process.env.SITE_URL?.trim() || "";
export const siteHost = () => host(siteUrl());
export const brandNames = () => (process.env.BRAND_NAMES ?? "MBAP,M.B.A.P.").split(",").map((x) => x.trim()).filter(Boolean);
const nameRe = (n: string) => new RegExp(`(?<![A-Za-z0-9])${esc(n)}(?![A-Za-z0-9])`, "i");
export const mentionsBrand = (text: string) => brandNames().some((n) => nameRe(n).test(text)) || (!!siteHost() && text.toLowerCase().includes(siteHost()));

// ================================================================ SEO: tracked queries and rankings
export const listKeywords = () => st().keywords;
export function trackKeyword(query: string, page?: string, now = new Date()): { ok: true; id: string; existing?: boolean } | { ok: false; error: string } {
  const q = query.trim().toLowerCase().replace(/\s+/g, " "); if (q.length < 3 || q.length > 100) return { ok: false, error: "a search query is 3 to 100 characters" };
  const s = st(), ex = s.keywords.find((k) => k.query === q); if (ex) return { ok: true, id: ex.id, existing: true };
  if (s.keywords.length >= 100) return { ok: false, error: "at most 100 tracked queries: drop weak ones first" };
  const k: Keyword = { id: nid(s, "K"), query: q, page, added: day(now) }; s.keywords.push(k); save(s); return { ok: true, id: k.id };
}
export function addRanks(rows: RankObs[]): number {
  const s = st(); let n = 0;
  for (const r of rows) {
    if (!r.query || !(r.position > 0) || r.position > 1000 || !(r.impressions >= 0) || !(r.clicks >= 0) || r.clicks > r.impressions || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) continue;
    const q = r.query.trim().toLowerCase(), i = s.ranks.findIndex((x) => x.query === q && x.date === r.date && x.source === r.source && (x.page ?? "") === (r.page ?? ""));
    const o = { ...r, query: q }; if (i >= 0) s.ranks[i] = o; else s.ranks.push(o); n++;
  }
  s.ranks = s.ranks.slice(-20000); save(s); return n;
}
/** Parse a Search Console "Queries" export (CSV). Columns are found by name; CTR may be "3.5%". */
export function parseSearchConsoleCsv(csv: string, date: string): { rows: RankObs[]; skipped: number } {
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim()); if (lines.length < 2) return { rows: [], skipped: 0 };
  const split = (l: string) => { const out: string[] = []; let cur = "", q = false; for (let i = 0; i < l.length; i++) { const c = l[i]; if (c === '"') { if (q && l[i + 1] === '"') { cur += '"'; i++; } else q = !q; } else if (c === "," && !q) { out.push(cur); cur = ""; } else cur += c; } out.push(cur); return out.map((x) => x.trim()); };
  const head = split(lines[0]).map((h) => h.toLowerCase()), col = (re: RegExp) => head.findIndex((h) => re.test(h));
  const iq = col(/quer|keyword/), ic = col(/click/), ii = col(/impress/), ip = col(/position/), ipg = col(/^(top )?pages?$/);
  if (iq < 0 || ic < 0 || ii < 0 || ip < 0) return { rows: [], skipped: lines.length - 1 };
  const rows: RankObs[] = []; let skipped = 0;
  for (const l of lines.slice(1)) { const f = split(l), num = (x: string | undefined) => Number((x ?? "").replace(/[,%\s]/g, "")); const r: RankObs = { query: f[iq] ?? "", date, source: "csv", position: num(f[ip]), clicks: num(f[ic]), impressions: num(f[ii]), page: ipg >= 0 ? f[ipg] : undefined }; if (r.query && Number.isFinite(r.position) && Number.isFinite(r.clicks) && Number.isFinite(r.impressions)) rows.push(r); else skipped++; }
  return { rows, skipped };
}

export const gscConfigured = () => !!(process.env.GSC_SITE_URL && process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
const b64u = (x: Buffer | string) => Buffer.from(x).toString("base64url");
/** Read-only Search Console access with a service account added as a user on the property. Needs GSC_SITE_URL and GOOGLE_SERVICE_ACCOUNT_JSON. */
export async function syncSearchConsole(now = new Date()): Promise<{ rows: number; period: string }> {
  const sa = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON!) as { client_email: string; private_key: string }, iat = Math.floor(now.getTime() / 1000);
  const claim = b64u(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/webmasters.readonly", aud: "https://oauth2.googleapis.com/token", iat, exp: iat + 3000 })), unsigned = `${b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${claim}`;
  const jwt = `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(sa.private_key).toString("base64url")}`;
  const t = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }) });
  if (!t.ok) throw new Error(`Google sign-in failed (${t.status}): check GOOGLE_SERVICE_ACCOUNT_JSON`); const { access_token } = (await t.json()) as { access_token: string };
  const end = day(new Date(now.getTime() - 3 * 864e5)), start = day(new Date(now.getTime() - 30 * 864e5)); // Search Console data lags about 2 days
  const r = await fetch(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(process.env.GSC_SITE_URL!)}/searchAnalytics/query`, { method: "POST", headers: { authorization: `Bearer ${access_token}`, "content-type": "application/json" }, body: JSON.stringify({ startDate: start, endDate: end, dimensions: ["query"], rowLimit: 500 }) });
  if (!r.ok) throw new Error(`Search Console query failed (${r.status}): is the service account added as a user of ${process.env.GSC_SITE_URL}?`);
  const j = (await r.json()) as { rows?: { keys: string[]; clicks: number; impressions: number; position: number }[] };
  const n = addRanks((j.rows ?? []).map((x) => ({ query: x.keys[0], date: end, source: "search_console" as const, position: x.position, clicks: x.clicks, impressions: x.impressions })));
  return { rows: n, period: `${start} to ${end}` };
}

const nearest = (obs: RankObs[], latest: RankObs, back: number, maxGap: number) => {
  const target = day(new Date(Date.parse(latest.date) - back * 864e5)); let best: RankObs | undefined;
  for (const o of obs) if (o.date < latest.date && Math.abs(daysBetween(o.date, target)) <= maxGap && (!best || Math.abs(daysBetween(o.date, target)) < Math.abs(daysBetween(best.date, target)))) best = o; return best;
};
export function seoSummary(now = new Date()) {
  const s = st(), by = new Map<string, RankObs[]>(); for (const r of s.ranks) { const a = by.get(r.query) ?? []; a.push(r); by.set(r.query, a); }
  const tracked = new Set(s.keywords.map((k) => k.query));
  const queries = [...by.entries()].map(([query, obs]) => {
    const o = [...obs].sort((a, b) => a.date.localeCompare(b.date)), latest = o[o.length - 1];
    const w = nearest(o, latest, 7, 4), m = nearest(o, latest, 30, 10);
    return { query, tracked: tracked.has(query), date: latest.date, position: +latest.position.toFixed(1), clicks: latest.clicks, impressions: latest.impressions, ctrPct: latest.impressions ? +((latest.clicks / latest.impressions) * 100).toFixed(2) : 0, page: latest.page,
      change7d: w ? +(w.position - latest.position).toFixed(1) : null, change30d: m ? +(m.position - latest.position).toFixed(1) : null, stale: daysBetween(latest.date, day(now)) > 45 };
  }).sort((a, b) => b.impressions - a.impressions);
  const fresh = queries.filter((q) => !q.stale);
  return {
    queries: queries.slice(0, 60), totals: { clicks: fresh.reduce((t, q) => t + q.clicks, 0), impressions: fresh.reduce((t, q) => t + q.impressions, 0), queries: fresh.length },
    strikingDistance: fresh.filter((q) => q.position >= 8 && q.position <= 20 && q.impressions >= 50).map((q) => ({ query: q.query, position: q.position, impressions: q.impressions })).slice(0, 15),
    lowCtr: fresh.filter((q) => q.position <= 10 && q.impressions >= 200 && q.ctrPct < 2).map((q) => ({ query: q.query, position: q.position, impressions: q.impressions, ctrPct: q.ctrPct })).slice(0, 15),
    trackedWithoutData: s.keywords.filter((k) => !by.has(k.query)).map((k) => k.query),
    note: "Positions are Search Console averages over the export period (lower is better). Change is positive when the position improved.",
  };
}

// ================================================================ AI engine visibility
export const listPrompts = () => st().prompts;
export const competitors = () => st().competitors;
export function setCompetitors(names: string[], actor: Actor): string {
  if (actor === "external") return "REFUSED: not available in customer conversations.";
  const s = st(), add = names.map((n) => n.trim()).filter((n) => n.length >= 3 && n.length <= 60);
  for (const n of add) if (!s.competitors.some((c) => c.toLowerCase() === n.toLowerCase()) && !brandNames().some((b) => b.toLowerCase() === n.toLowerCase())) s.competitors.push(n);
  if (s.competitors.length > 20) return "REFUSED: at most 20 competitors."; save(s); return `Tracking ${s.competitors.length} competitor name(s).`;
}
export function trackPrompt(text: string, now = new Date()): { ok: true; id: string; existing?: boolean } | { ok: false; error: string } {
  const t = text.trim().replace(/\s+/g, " "); if (t.length < 15 || t.length > 300) return { ok: false, error: "a prompt is a real buyer question of 15 to 300 characters" };
  if (mentionsBrand(t)) return { ok: false, error: "the prompt names MBAP: ask the question as a buyer who has never heard of us, or the answer is biased" };
  const s = st(), ex = s.prompts.find((p) => p.text.toLowerCase() === t.toLowerCase()); if (ex) return { ok: true, id: ex.id, existing: true };
  if (s.prompts.length >= 40) return { ok: false, error: "at most 40 tracked prompts (each one costs a model call per engine per week): retire some first" };
  const p: Prompt = { id: nid(s, "P"), text: t, added: day(now) }; s.prompts.push(p); save(s); return { ok: true, id: p.id };
}
export const engines = () => (process.env.AI_VISIBILITY_MODELS ?? "perplexity/sonar").split(",").map((x) => x.trim()).filter(Boolean);
export const probesConfigured = () => !!process.env.OPENROUTER_API_KEY;
const MAX_PROBES_PER_DAY = 60;
type Ask = typeof askModel;

export function analyseAnswer(text: string, citations: { url: string; title?: string }[]) {
  const urls = [...citations.map((c) => c.url), ...(text.match(/https?:\/\/[^\s)\]>"']+/g) ?? [])], domains = [...new Set(urls.map(host).filter(Boolean))], own = siteHost();
  return { mentioned: mentionsBrand(text) || (!!own && domains.some((d) => d === own || d.endsWith("." + own))), ownDomainCited: !!own && domains.some((d) => d === own || d.endsWith("." + own)), competitors: competitors().filter((c) => nameRe(c).test(text)), cited: domains.slice(0, 15) };
}
export async function runProbes(opts: { promptIds?: string[]; max: number; now?: Date; ask?: Ask }): Promise<{ ran: number; failed: number; skippedForCap: number; due: number; errors: string[] }> {
  const now = opts.now ?? new Date(), ask = opts.ask ?? askModel, s = st(), cfg = getSettings().marketing, today = day(now), errors: string[] = [];
  const doneToday = s.probes.filter((p) => p.date === today).length;
  const pairs: { p: Prompt; engine: string; last?: string }[] = [];
  for (const p of s.prompts) { if (opts.promptIds && !opts.promptIds.includes(p.id)) continue; for (const e of engines()) { const last = s.probes.filter((x) => x.promptId === p.id && x.engine === e).map((x) => x.date).sort().at(-1); if (last === today) continue; if (!opts.promptIds && last && daysBetween(last, today) < cfg.aiProbeDays) continue; pairs.push({ p, engine: e, last }); } }
  pairs.sort((a, b) => (a.last ?? "").localeCompare(b.last ?? ""));
  const room = Math.max(0, Math.min(opts.max, MAX_PROBES_PER_DAY - doneToday)), batch = pairs.slice(0, room); let ran = 0, failed = 0;
  for (const x of batch) {
    try {
      const r = await ask(x.engine, x.p.text, { agent: "marketing-probe" }), a = analyseAnswer(r.text, r.citations), s2 = st();
      s2.probes.push({ id: nid(s2, "PR"), promptId: x.p.id, engine: x.engine, date: today, mentioned: a.mentioned, ownDomainCited: a.ownDomainCited, competitors: a.competitors, cited: a.cited, excerpt: r.text.slice(0, 500), costUsd: r.costUsd }); s2.probes = s2.probes.slice(-5000); save(s2); ran++;
    } catch (e) { failed++; if (errors.length < 3) errors.push(String((e as Error).message ?? e).slice(0, 150)); }
  }
  audit({ type: "ai_probes", ran, failed }); return { ran, failed, skippedForCap: pairs.length - batch.length, due: pairs.length, errors };
}
export function visibilitySummary(now = new Date(), days = 30) {
  const s = st(), today = day(now), from = day(new Date(now.getTime() - days * 864e5)), prev = day(new Date(now.getTime() - 2 * days * 864e5));
  const cur = s.probes.filter((p) => p.date > from && p.date <= today), old = s.probes.filter((p) => p.date > prev && p.date <= from);
  const rate = (a: Probe[]) => (a.length ? +((a.filter((p) => p.mentioned).length / a.length) * 100).toFixed(1) : null);
  const perEngine = engines().map((e) => { const c = cur.filter((p) => p.engine === e), o = old.filter((p) => p.engine === e), r = rate(c), r0 = rate(o); return { engine: e, probes: c.length, mentionRatePct: r, ownDomainCitedPct: c.length ? +((c.filter((p) => p.ownDomainCited).length / c.length) * 100).toFixed(1) : null, previousMentionRatePct: r0, changePts: r !== null && r0 !== null ? +(r - r0).toFixed(1) : null }; });
  const mentions: Record<string, number> = { [brandNames()[0] ?? "brand"]: cur.filter((p) => p.mentioned).length }; for (const c of competitors()) mentions[c] = cur.filter((p) => p.competitors.includes(c)).length;
  const total = Object.values(mentions).reduce((a, b) => a + b, 0), own = siteHost(), dom = new Map<string, number>();
  for (const p of cur) for (const d of p.cited) if (d !== own && !d.endsWith("." + own)) dom.set(d, (dom.get(d) ?? 0) + 1);
  const latestFor = (pid: string) => engines().map((e) => s.probes.filter((p) => p.promptId === pid && p.engine === e).sort((a, b) => a.date.localeCompare(b.date)).at(-1)).filter((x): x is Probe => !!x);
  const prompts = s.prompts.map((p) => { const l = latestFor(p.id); return { id: p.id, prompt: p.text, probed: l.length, mentionedBy: l.filter((x) => x.mentioned).map((x) => x.engine), absentFrom: l.filter((x) => !x.mentioned).map((x) => x.engine), competitorsNamed: [...new Set(l.flatMap((x) => x.competitors))], lastProbe: l.map((x) => x.date).sort().at(-1) ?? null }; });
  return { windowDays: days, perEngine, shareOfVoice: Object.entries(mentions).map(([name, n]) => ({ name, mentions: n, sharePct: total ? +((n / total) * 100).toFixed(1) : null })), topCitedDomains: [...dom.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([domain, n]) => ({ domain, citations: n })), prompts, promptsWhereAbsent: prompts.filter((p) => p.probed && !p.mentionedBy.length).map((p) => p.prompt),
    note: "These are answers from the API versions of the engines listed, asked without MBAP in the question. Consumer apps can answer differently, and answers vary run to run: watch the trend, not a single result.", probesInWindow: cur.length };
}

// ================================================================ site audit (technical SEO and AI-readiness) of OUR OWN site only
export interface Check { id: string; ok: boolean; detail: string }
export interface PageAudit { url: string; status: number; checks: Check[] }
export interface SiteAudit { date: string; site: string; score: number | null; site_checks: Check[]; pages: PageAudit[]; error?: string }
export const AI_CRAWLERS = ["GPTBot", "ClaudeBot", "PerplexityBot", "Google-Extended", "CCBot", "OAI-SearchBot"] as const;
const tag = (html: string, re: RegExp) => html.match(re)?.[1]?.replace(/\s+/g, " ").trim() ?? "";
const strip = (h: string) => h.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&amp;|&#\d+;/g, " ").replace(/\s+/g, " ").trim();
export function checkPage(url: string, html: string, status: number): PageAudit {
  const title = tag(html, /<title[^>]*>([\s\S]*?)<\/title>/i), desc = tag(html, /<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i) || tag(html, /<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
  const h1 = (html.match(/<h1[\s>]/gi) ?? []).length, canonical = /<link[^>]+rel=["']canonical["']/i.test(html), noindex = /<meta[^>]+name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(html);
  const jsonld = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]); const types = new Set<string>();
  for (const j of jsonld) for (const t of j.matchAll(/"@type"\s*:\s*"([^"]+)"/g)) types.add(t[1]);
  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]), noAlt = imgs.filter((i) => !/\balt=["'][^"']+["']/i.test(i)).length, words = strip(html).split(" ").filter(Boolean).length;
  const og = /<meta[^>]+property=["']og:title["']/i.test(html) && /<meta[^>]+property=["']og:description["']/i.test(html), lang = /<html[^>]+lang=/i.test(html), viewport = /<meta[^>]+name=["']viewport["']/i.test(html);
  const c = (id: string, ok: boolean, detail: string): Check => ({ id, ok, detail });
  return { url, status, checks: [
    c("status 200", status === 200, `HTTP ${status}`), c("title 30-60 characters", title.length >= 30 && title.length <= 60, title ? `${title.length} characters: "${title.slice(0, 70)}"` : "missing"),
    c("meta description 70-160 characters", desc.length >= 70 && desc.length <= 160, desc ? `${desc.length} characters` : "missing"), c("exactly one h1", h1 === 1, `${h1} h1 tag(s)`), c("canonical link", canonical, canonical ? "present" : "missing"),
    c("indexable", !noindex, noindex ? "meta robots says noindex" : "ok"), c("open graph tags", og, og ? "present" : "og:title or og:description missing"), c("language and viewport", lang && viewport, `lang ${lang ? "yes" : "no"}, viewport ${viewport ? "yes" : "no"}`),
    c("structured data (JSON-LD)", types.size > 0, types.size ? [...types].join(", ") : "none"), c("images have alt text", noAlt === 0, `${noAlt} of ${imgs.length} without alt`), c("enough text (300+ words)", words >= 300, `${words} words`),
  ] };
}
export function parseRobots(txt: string): { blocked: string[]; allowed: string[]; sitemaps: string[] } {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = []; let cur: (typeof groups)[number] | null = null, lastWasAgent = false; const sitemaps: string[] = [];
  for (const raw of txt.split(/\r?\n/)) { const l = raw.replace(/#.*/, "").trim(); const m = l.match(/^([A-Za-z-]+)\s*:\s*(.*)$/); if (!m) continue; const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === "user-agent") { if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(v.toLowerCase()); lastWasAgent = true; continue; } lastWasAgent = false;
    if (k === "sitemap") sitemaps.push(v); else if ((k === "disallow" || k === "allow") && cur) cur.rules.push({ allow: k === "allow", path: v }); }
  const blocks = (agent: string) => { const g = groups.find((x) => x.agents.includes(agent.toLowerCase())) ?? groups.find((x) => x.agents.includes("*")); if (!g) return false; const root = g.rules.filter((r) => r.path === "/" || r.path === ""); const dis = root.some((r) => !r.allow && r.path === "/"), al = g.rules.some((r) => r.allow && r.path === "/"); return dis && !al; };
  return { blocked: AI_CRAWLERS.filter(blocks), allowed: AI_CRAWLERS.filter((a) => !blocks(a)), sitemaps };
}
async function fetchOwn(url: string, depth = 0): Promise<{ status: number; text: string }> {
  const u = new URL(url); if (host(u.href) !== siteHost()) throw new Error(`refusing to fetch ${u.hostname}: only ${siteHost()} may be audited`);
  if (!/^https?:$/.test(u.protocol)) throw new Error("only http and https");
  const r = await fetch(u.href, { redirect: "manual", signal: AbortSignal.timeout(15000), headers: { "user-agent": "MBAP-SEO-audit/1.0" } });
  if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { if (depth >= 3) return { status: r.status, text: "" }; return fetchOwn(new URL(r.headers.get("location")!, u).href, depth + 1); }
  const buf = Buffer.from(await r.arrayBuffer()).subarray(0, 1_500_000); return { status: r.status, text: buf.toString("utf8") };
}
export async function auditSite(now = new Date(), maxPages = 8): Promise<SiteAudit> {
  const site = siteUrl(), s = st();
  if (!site) { const a: SiteAudit = { date: day(now), site: "", score: null, site_checks: [], pages: [], error: "SITE_URL is not set: nothing to audit" }; return a; }
  const base = new URL(site), origin = base.origin, c = (id: string, ok: boolean, detail: string): Check => ({ id, ok, detail }); const checks: Check[] = []; const pages: PageAudit[] = [];
  try {
    const rob = await fetchOwn(origin + "/robots.txt").catch(() => ({ status: 0, text: "" })), pr = rob.status === 200 ? parseRobots(rob.text) : { blocked: [], allowed: [...AI_CRAWLERS], sitemaps: [] as string[] };
    checks.push(c("robots.txt exists", rob.status === 200, `HTTP ${rob.status}`), c("AI crawlers allowed", pr.blocked.length === 0, pr.blocked.length ? `blocked: ${pr.blocked.join(", ")} (they cannot read the site, so engines that rely on them cannot cite it)` : `allowed: ${AI_CRAWLERS.join(", ")}`));
    const smUrl = pr.sitemaps[0] ?? origin + "/sitemap.xml", sm = await fetchOwn(smUrl).catch(() => ({ status: 0, text: "" }));
    checks.push(c("sitemap.xml", sm.status === 200 && /<urlset|<sitemapindex/i.test(sm.text), `HTTP ${sm.status}`));
    const llms = await fetchOwn(origin + "/llms.txt").catch(() => ({ status: 0, text: "" })); checks.push(c("llms.txt (a plain-language guide for AI engines)", llms.status === 200 && llms.text.trim().length > 50, llms.status === 200 ? `${llms.text.length} characters` : "missing: optional, no engine is known to require it, but it is cheap to add"));
    const urls = [site, ...[...sm.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1])].filter((u, i, a) => a.indexOf(u) === i && host(u) === siteHost()).slice(0, maxPages);
    for (const u of urls) { try { const r = await fetchOwn(u); pages.push(checkPage(u, r.text, r.status)); } catch (e) { pages.push({ url: u, status: 0, checks: [c("fetched", false, String((e as Error).message).slice(0, 100))] }); } }
    const types = new Set(pages.flatMap((p) => p.checks.filter((x) => x.id.startsWith("structured data") && x.ok).flatMap((x) => x.detail.split(", "))));
    checks.push(c("Organization structured data", types.has("Organization"), types.has("Organization") ? "present" : "add Organization JSON-LD (name, url, logo, sameAs): engines use it to recognise the company"), c("FAQ or Article structured data", types.has("FAQPage") || types.has("Article") || types.has("BlogPosting"), [...types].join(", ") || "none"));
  } catch (e) { const a: SiteAudit = { date: day(now), site, score: null, site_checks: checks, pages, error: String((e as Error).message).slice(0, 200) }; return a; }
  const all = [...checks, ...pages.flatMap((p) => p.checks)], a: SiteAudit = { date: day(now), site, score: all.length ? Math.round((all.filter((x) => x.ok).length / all.length) * 100) : null, site_checks: checks, pages };
  const s2 = st(); s2.audits = [...s.audits.filter((x) => x.date !== a.date), a].slice(-30); save(s2); audit({ type: "site_audit", score: a.score }); return a;
}
export const latestAudit = () => st().audits.at(-1) ?? null;

// ================================================================ content
const LEAK = new RegExp(`${PRICING.buyCost.toFixed(3)}|${PRICING.partner.price.toFixed(3)}|buy cost|our margin|cost price|partner (fee|rate)|depot (fee|rate)|below cost|walk[- ]?away`, "i");
const ABSOLUTE = /\b(cheapest|lowest[- ]price|best price|guarantee[ds]?|no\.? ?1|number one|#1|risk[- ]free|never (late|fails?)|100% )/i;
export const listContent = (status?: ContentStatus) => st().content.filter((c) => !status || c.status === status);
export const getContent = (id: string) => st().content.find((c) => c.id === id);
const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
export function checkContent(c: Pick<Content, "type" | "title" | "body" | "keyword" | "metaDescription" | "sources">): Check[] {
  const ok = (id: string, v: boolean, detail: string): Check => ({ id, ok: v, detail }), w = words(c.body), kw = c.keyword?.toLowerCase(), head = c.body.split(/\s+/).slice(0, 100).join(" ").toLowerCase();
  const out: Check[] = [ok("no internal costs or margins", !LEAK.test(c.title + " " + c.body + " " + (c.metaDescription ?? "")), LEAK.test(c.title + " " + c.body) ? "mentions MBAP's cost or margin figures" : "ok"), ok("no P&L lines", !looksLikePnl(c.body), "ok"),
    ok("no unprovable absolutes", !ABSOLUTE.test(c.title + " " + c.body), ABSOLUTE.test(c.title + " " + c.body) ? `contains "${(c.title + " " + c.body).match(ABSOLUTE)![0]}": remove or prove it (legal should see price and guarantee claims)` : "ok")];
  if (c.type === "x") out.push(ok("280 characters or fewer", c.body.length <= 280, `${c.body.length} characters`));
  else if (c.type === "linkedin") out.push(ok("3000 characters or fewer", c.body.length <= 3000, `${c.body.length} characters`));
  if (c.type === "blog" || c.type === "landing" || c.type === "faq") {
    const t = c.title.length, m = (c.metaDescription ?? "").length, h2 = (c.body.match(/^##\s+\S/gm) ?? []).length, q = (c.body.match(/^#{2,3}\s+.*\?\s*$/gm) ?? []).length;
    const links = [...c.body.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)].map((x) => x[1]), internal = links.filter((l) => l.startsWith("/") || (siteHost() && host(l) === siteHost())).length, external = links.length - internal;
    out.push(ok("title 30-60 characters", t >= 30 && t <= 60, `${t} characters`), ok("meta description 120-160 characters", m >= 120 && m <= 160, `${m} characters`), ok(c.type === "blog" ? "800+ words" : "300+ words", w >= (c.type === "blog" ? 800 : 300), `${w} words`), ok("at least 3 subheadings (##)", h2 >= 3, `${h2}`),
      ok("target keyword in title", !!kw && c.title.toLowerCase().includes(kw), kw ? "" : "no target keyword given"), ok("target keyword in the first 100 words", !!kw && head.includes(kw), ""), ok("question-style headings for answer engines (2+)", q >= 2, `${q} question heading(s)`),
      ok("2+ internal links", internal >= 2, `${internal}`), ok("cites sources (2+ sources or external links)", c.sources.length + external >= 2, `${c.sources.length} listed, ${external} linked`));
  }
  return out;
}
export function saveContent(i: { type: ContentType; title: string; body: string; keyword?: string; metaDescription?: string; sources?: string[]; id?: string }, actor: Actor, now = new Date()): { ok: true; id: string; checks: Check[]; failing: number } | { ok: false; error: string } {
  if (actor === "external") return { ok: false, error: "not available in customer conversations" };
  const probe = { type: i.type, title: i.title, body: i.body, keyword: i.keyword, metaDescription: i.metaDescription, sources: i.sources ?? [] };
  if (LEAK.test(i.title + " " + i.body + " " + (i.metaDescription ?? ""))) return { ok: false, error: "the text mentions MBAP's internal costs or margins, which are never published: rewrite without them" };
  if (looksLikePnl(i.body)) return { ok: false, error: "the text contains P&L lines" };
  if (i.body.trim().length < 20 || i.title.trim().length < 3) return { ok: false, error: "title or body too short" };
  if (i.body.length > 40000) return { ok: false, error: "text too long" };
  const s = st(); let c = i.id ? s.content.find((x) => x.id === i.id) : undefined;
  if (i.id && !c) return { ok: false, error: "unknown content id" };
  if (c && (c.status === "approved" || c.status === "published")) return { ok: false, error: `${c.id} is ${c.status}: ask the owner to reopen it before changing it` };
  if (!c) {
    const week = s.content.filter((x) => daysBetween(x.created, day(now)) < 7).length, cap = getSettings().marketing.maxDraftsPerWeek;
    if (week >= cap) return { ok: false, error: `${cap} drafts in the last 7 days is the limit: the owner has not reviewed them yet, so stop writing more` };
    c = { id: nid(s, "CT"), type: i.type, title: i.title.trim(), body: i.body.trim(), keyword: i.keyword?.trim(), metaDescription: i.metaDescription?.trim(), sources: i.sources ?? [], status: "draft", created: day(now), updated: day(now) }; s.content.push(c);
  } else { Object.assign(c, { title: i.title.trim(), body: i.body.trim(), keyword: i.keyword?.trim() ?? c.keyword, metaDescription: i.metaDescription?.trim() ?? c.metaDescription, sources: i.sources ?? c.sources, updated: day(now), status: "draft" }); }
  save(s); audit({ type: "content_saved", id: c.id, contentType: c.type }); const checks = checkContent(c); return { ok: true, id: c.id, checks, failing: checks.filter((x) => !x.ok).length };
}
export function markReady(id: string): string { const s = st(), c = s.content.find((x) => x.id === id); if (!c) return "REFUSED: unknown content."; if (c.status !== "draft" && c.status !== "needs_changes") return `REFUSED: ${id} is ${c.status}.`; c.status = "ready_for_review"; c.updated = day(new Date()); save(s); return `${id} is ready for the owner's review.`; }
export function decideContent(id: string, decision: "approved" | "published" | "rejected" | "needs_changes", note: string | undefined, actor: Actor): string {
  if (actor !== "internal") return "REFUSED: only the owner approves, publishes or rejects content.";
  const s = st(), c = s.content.find((x) => x.id === id); if (!c) return "REFUSED: unknown content.";
  if (decision === "published" && c.status !== "approved") return "REFUSED: only approved content can be marked published (publishing itself is done by you, in your CMS or social account).";
  c.status = decision; c.note = note?.slice(0, 300); c.updated = day(new Date()); save(s); audit({ type: "content_decision", id, decision }); return `${id} is now ${decision}.`;
}

// ================================================================ campaign recommendations
export const listCampaigns = (status?: Campaign["status"]) => st().campaigns.filter((c) => !status || c.status === status);
export function recommendCampaign(i: Omit<Campaign, "id" | "status" | "created" | "high" | "note">, actor: Actor, now = new Date()): { ok: true; id: string; high: boolean } | { ok: false; error: string } {
  if (actor === "external") return { ok: false, error: "not available in customer conversations" };
  if (!(i.budgetUsd >= 0 && i.budgetUsd <= 1_000_000)) return { ok: false, error: "budget must be between 0 and 1,000,000 USD" };
  if (!(i.durationDays >= 1 && i.durationDays <= 365)) return { ok: false, error: "duration must be 1 to 365 days" };
  if (LEAK.test([i.message, i.rationale, i.title].join(" "))) return { ok: false, error: "mentions MBAP's internal costs or margins: campaign material is public-facing" };
  if (ABSOLUTE.test(i.message)) return { ok: false, error: "the message makes an absolute claim (cheapest, guaranteed, #1): rewrite with provable wording" };
  const s = st(); if (s.campaigns.filter((c) => c.status === "proposed").length >= 12) return { ok: false, error: "12 recommendations are already waiting for the owner: do not add more" };
  if (s.campaigns.some((c) => c.status === "proposed" && c.title.toLowerCase() === i.title.toLowerCase())) return { ok: false, error: "that campaign is already proposed" };
  const high = i.budgetUsd >= getSettings().marketing.flagBudgetUsd, c: Campaign = { ...i, id: nid(s, "CP"), status: "proposed", created: day(now), high }; s.campaigns.push(c); save(s); audit({ type: "campaign_recommended", id: c.id, budgetUsd: c.budgetUsd }); return { ok: true, id: c.id, high };
}
export function decideCampaign(id: string, decision: "approved" | "rejected" | "done", note: string | undefined, actor: Actor): string {
  if (actor !== "internal") return "REFUSED: only the owner decides on campaigns.";
  const s = st(), c = s.campaigns.find((x) => x.id === id); if (!c) return "REFUSED: unknown campaign."; c.status = decision; c.note = note?.slice(0, 300); save(s); audit({ type: "campaign_decision", id, decision });
  return `${id} is now ${decision}.${decision === "approved" ? " Nothing is posted or paid by the agent: you run it." : ""}`;
}

export const marketingOverview = (now = new Date()) => { const s = st(); return { seo: seoSummary(now), visibility: visibilitySummary(now), audit: latestAudit(), content: s.content.map((c) => ({ id: c.id, type: c.type, title: c.title, status: c.status, keyword: c.keyword, updated: c.updated, failing: checkContent(c).filter((x) => !x.ok).length, note: c.note })), campaigns: s.campaigns, competitors: s.competitors, keywords: s.keywords, engines: engines(), config: { site: siteUrl(), brands: brandNames(), searchConsole: gscConfigured(), probes: probesConfigured() } }; };
