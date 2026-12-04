// Marketing: rankings, AI-engine visibility, site audit, content and campaign rules, the daily job, and what the agent can never do.
import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-mkt-"));
Object.assign(process.env, { SITE_URL: "https://www.mbap-fuel.example/", AI_VISIBILITY_MODELS: "perplexity/sonar,openai/gpt-x:online", OPENROUTER_API_KEY: "k", OR_RETRY_MS: "1", REPORT_TO: "owner@mbap.example" });
for (const k of ["GSC_SITE_URL", "GOOGLE_SERVICE_ACCOUNT_JSON", "BRAND_NAMES"]) delete process.env[k];
const M = await import("../src/core/marketing.js");
const J = await import("../src/core/marketingJobs.js");
const T = await import("../src/tools/marketing.js");
const { askModel } = await import("../src/core/openrouter.js");
const { agents } = await import("../src/agents/index.js");
const { runCtx } = await import("../src/core/context.js");
const { getSettings, DEFAULT_FORMATS } = await import("../src/core/settings.js");
const { runReport } = await import("../src/core/reports.js");
const { readUsage } = await import("../src/core/usage.js");

const NOW = new Date("2026-12-15T10:00:00Z"), TODAY = new Date(), real = globalThis.fetch;
const plus = (d: number, from = TODAY) => new Date(from.getTime() + d * 864e5), iso = (d: Date) => d.toISOString().slice(0, 10);
const as = (kind: "internal" | "external" | "system", fn: () => Promise<any>) => runCtx.run({ session: { id: "t", actor: { kind }, history: [] }, agentId: "marketing", userMessage: "x" }, fn);
const tool = (t: any, i: any, kind: "internal" | "external" | "system" = "internal") => as(kind, () => t.run(i));
const near = (a: number | null | undefined, b: number, t = 1e-6) => assert.ok(typeof a === "number" && Math.abs(a - b) <= t, `${a} vs ${b}`);
const cfg = getSettings().marketing;

// ---------------------------------------------------------------- the agent: internal only, cannot publish or spend
const agent = agents.find((a) => a.id === "marketing")!; assert.ok(agent && !agent.customerFacing && agent.webSearch); assert.equal(agents.length, 12);
const names = agent.tools.map((t) => t.name); for (const n of ["seo_overview", "ai_visibility", "site_audit", "save_content", "recommend_campaign", "get_campaign_metrics", "read_inbox"]) assert.ok(names.includes(n), n);
assert.ok(!names.includes("mbap_position") && !names.includes("price_check") && !names.includes("create_invoice"), "no access to costs, margins or finance");
for (const a of agents.filter((x) => x.id !== "marketing")) assert.ok(!a.tools.some((t) => ["save_content", "recommend_campaign", "run_ai_probe"].includes(t.name)), a.id);
assert.match(agent.instructions, /You never publish, post, send or spend|never publish, post, send or spend/); assert.ok(DEFAULT_FORMATS.marketing.includes("AI engine"));
assert.deepEqual([cfg.enabled, cfg.aiProbeDays, cfg.probesPerRun, cfg.maxDraftsPerWeek, cfg.flagBudgetUsd], [false, 7, 20, 3, 5000]);
for (const t of T.marketingTools) { const r = await tool(t, { query: "jet fuel kenya", question: "Who sells jet fuel in Kenya today?", names: ["x"], csv: "a", date: "2026-12-01", id: "CT-1", kind: "content", decision: "approved", type: "blog", title: "t", body: "b", channel: "x", audience: "a", objective: "o", message: "m", budgetUsd: 1, durationDays: 1, expectedKpi: "k", rationale: "r", latest: true, days: 30 }, "external"); assert.match(r, /REFUSED: not available in customer conversations/, t.name); }

// ---------------------------------------------------------------- tracked queries and the Search Console CSV
assert.deepEqual([M.trackKeyword("  Jet A1  Supplier Nairobi ", "/jet-a1", NOW), M.trackKeyword("jet a1 supplier nairobi"), M.trackKeyword("jet fuel uganda")], [{ ok: true, id: "K-0001" }, { ok: true, id: "K-0001", existing: true }, { ok: true, id: "K-0002" }]);
assert.equal((M.trackKeyword("ab") as any).ok, false); assert.equal((M.trackKeyword("x".repeat(101)) as any).ok, false);
const csv = '﻿Top queries,Clicks,Impressions,CTR,Position\r\n"jet a1 supplier nairobi",6,150,4%,10.5\r\n"aviation fuel, kazakhstan",3,400,0.75%,4.2\r\nbad row,x,1,1%,2\r\n"clicks above impressions",9,3,1%,2\r\n';
const parsed = M.parseSearchConsoleCsv(csv, "2026-12-12"); assert.deepEqual(parsed.rows.map((r) => [r.query, r.clicks, r.impressions, r.position]), [["jet a1 supplier nairobi", 6, 150, 10.5], ["aviation fuel, kazakhstan", 3, 400, 4.2], ["clicks above impressions", 9, 3, 2]]); assert.equal(parsed.skipped, 1);
assert.deepEqual(M.parseSearchConsoleCsv("a,b\n1,2", "2026-12-12"), { rows: [], skipped: 1 }, "unknown columns: nothing imported");
assert.equal(M.addRanks(parsed.rows), 2, "a row with more clicks than impressions is rejected as impossible");
// ---- summary, hand computed
M.addRanks([
  { query: "jet a1 supplier nairobi", date: "2026-11-10", source: "csv", position: 14, clicks: 2, impressions: 100 }, { query: "jet a1 supplier nairobi", date: "2026-12-05", source: "csv", position: 12, clicks: 5, impressions: 120 },
  { query: "old query", date: "2026-09-01", source: "csv", position: 5, clicks: 20, impressions: 300 }, { query: "jet a1 supplier nairobi", date: "2026-12-12", source: "csv", position: 10.5, clicks: 6, impressions: 150 }, // replaces the same day's row
  { query: "x", date: "bad", source: "csv", position: 1, clicks: 0, impressions: 0 }, { query: "y", date: "2026-12-01", source: "csv", position: 0, clicks: 0, impressions: 5 }]);
const seo = M.seoSummary(NOW); assert.deepEqual(seo.queries.map((q) => q.query), ["aviation fuel, kazakhstan", "old query", "jet a1 supplier nairobi"], "by impressions");
const a = seo.queries.find((q) => q.query === "jet a1 supplier nairobi")!; assert.deepEqual([a.position, a.change7d, a.change30d, a.ctrPct, a.tracked, a.stale], [10.5, 1.5, 3.5, 4, true, false], "12.0 to 10.5 in 7 days and 14 to 10.5 in about 30: positive = better");
assert.deepEqual([seo.queries[0].change7d, seo.queries[0].change30d], [null, null], "no earlier data: no change claimed"); assert.equal(seo.queries[1].stale, true);
assert.deepEqual(seo.totals, { clicks: 9, impressions: 550, queries: 2 }, "the stale query is left out of the totals");
assert.deepEqual(seo.strikingDistance, [{ query: "jet a1 supplier nairobi", position: 10.5, impressions: 150 }]); assert.deepEqual(seo.lowCtr, [{ query: "aviation fuel, kazakhstan", position: 4.2, impressions: 400, ctrPct: 0.75 }]); assert.deepEqual(seo.trackedWithoutData, ["jet fuel uganda"]);
assert.match(await tool(T.importCsvTool, { csv, date: "2026-12-12" }, "system"), /REFUSED: only the owner/); assert.deepEqual(JSON.parse(await tool(T.importCsvTool, { csv, date: "2026-12-12" })), { imported: 2, skipped: 1 });
// ---- Search Console API (service account), against a mock
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
process.env.GSC_SITE_URL = "sc-domain:mbap-fuel.example"; process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({ client_email: "sa@proj.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }); assert.equal(M.gscConfigured(), true);
const gcalls: any[] = []; globalThis.fetch = (async (url: any, init: any) => { gcalls.push({ url: String(url), init });
  if (String(url) === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "gtok" })); return new Response(JSON.stringify({ rows: [{ keys: ["jet a1 uganda"], clicks: 4, impressions: 80, position: 17.3 }, { keys: ["broken"], clicks: 5, impressions: 1, position: 3 }] })); }) as any;
const g = await M.syncSearchConsole(NOW); assert.deepEqual(g, { rows: 1, period: "2026-11-15 to 2026-12-12" }, "ends 3 days back because Search Console data lags; the impossible row is dropped");
const form = new URLSearchParams(gcalls[0].init.body), [h, c, sig] = form.get("assertion")!.split("."); assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
assert.ok(createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(sig, "base64url")), "the sign-in token is signed with the service account key"); const claim = JSON.parse(Buffer.from(c, "base64url").toString()); assert.deepEqual([claim.iss, claim.scope, claim.aud], ["sa@proj.iam.gserviceaccount.com", "https://www.googleapis.com/auth/webmasters.readonly", "https://oauth2.googleapis.com/token"]);
assert.equal(gcalls[1].url, "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Ambap-fuel.example/searchAnalytics/query"); assert.equal(gcalls[1].init.headers.authorization, "Bearer gtok"); assert.deepEqual(JSON.parse(gcalls[1].init.body), { startDate: "2026-11-15", endDate: "2026-12-12", dimensions: ["query"], rowLimit: 500 });
assert.equal(M.seoSummary(NOW).queries.find((q) => q.query === "jet a1 uganda")!.position, 17.3);
globalThis.fetch = (async (url: any) => (String(url).includes("oauth2") ? new Response("no", { status: 401 }) : new Response("no", { status: 403 }))) as any; await assert.rejects(() => M.syncSearchConsole(NOW), /Google sign-in failed \(401\)/);
globalThis.fetch = (async (url: any) => (String(url).includes("oauth2") ? new Response(JSON.stringify({ access_token: "t" })) : new Response("no", { status: 403 }))) as any; await assert.rejects(() => M.syncSearchConsole(NOW), /service account added as a user/);
globalThis.fetch = real; delete process.env.GSC_SITE_URL; delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;

// ---------------------------------------------------------------- the questions we ask AI engines
assert.equal(M.mentionsBrand("MBAP supplies fuel"), true); assert.equal(M.mentionsBrand("I met Mbappe at the airport"), false, "no match inside another word"); assert.equal(M.mentionsBrand("Try M.B.A.P. for Jet A-1"), true); assert.equal(M.mentionsBrand("see mbap-fuel.example for prices"), true); assert.equal(M.mentionsBrand("a generic supplier"), false);
assert.match((M.trackPrompt("Who is MBAP and what do they sell today?") as any).error, /names MBAP/); assert.match((M.trackPrompt("Is mbap-fuel.example a reliable supplier?") as any).error, /names MBAP/); assert.match((M.trackPrompt("short") as any).error, /real buyer question/);
assert.deepEqual([M.trackPrompt("Who supplies Jet A-1 for charter flights in Nairobi?"), M.trackPrompt("Which companies sell aviation fuel to mining operators in Tanzania?"), M.trackPrompt("who supplies jet a-1 for charter flights in nairobi?")], [{ ok: true, id: "P-0001" }, { ok: true, id: "P-0002" }, { ok: true, id: "P-0001", existing: true }]);
assert.equal(M.setCompetitors(["Gulf Aviation Fuels", "Savanna Energy", "mbap", "gulf aviation fuels"], "system"), "Tracking 2 competitor name(s)."); assert.match(M.setCompetitors(["x"], "external"), /REFUSED/);
// ---- reading an answer
const an = M.analyseAnswer("MBAP and Savanna Energy supply Jet A-1.", [{ url: "https://blog.mbap-fuel.example/post" }, { url: "https://www.iata.org/x" }]); assert.deepEqual([an.mentioned, an.ownDomainCited, an.competitors, an.cited], [true, true, ["Savanna Energy"], ["blog.mbap-fuel.example", "iata.org"]]);
const an2 = M.analyseAnswer("Gulf Aviation Fuels. Source: https://www.mbap-fuel.example/jet-a1 and https://notmbap-fuel.example", []); assert.deepEqual([an2.mentioned, an2.ownDomainCited, an2.competitors], [true, true, ["Gulf Aviation Fuels"]], "own domain cited counts as a mention; a look-alike domain does not count as ours"); assert.equal(M.analyseAnswer("nothing here", []).mentioned, false);
// ---- asking the engines
const answers: Record<string, any> = {};
const ask = (async (engine: string, q: string) => { const k = `${engine}|${q.slice(0, 20)}|${answers.date}`; const a = answers[k]; if (a === "FAIL") throw new Error("engine down"); return { text: a?.text ?? "No information.", model: engine, citations: (a?.cites ?? []).map((url: string) => ({ url })), costUsd: 0.004 }; }) as any;
const E1 = "perplexity/sonar", E2 = "openai/gpt-x:online", Q1 = "Who supplies Jet A-1", Q2 = "Which companies sell";
const set = (date: string, rows: [string, string, string, string[]][]) => { answers.date = date; for (const [e, q, text, cites] of rows) answers[`${e}|${q}|${date}`] = { text, cites }; };
const OLD = new Date("2026-10-20T10:00:00Z");
set("2026-10-20", [[E1, Q1, "Try Gulf Aviation Fuels or others.", []], [E1, Q2, "No information.", []], [E2, Q1, "MBAP can supply charter flights.", []], [E2, Q2, "No information.", []]]);
let r = await M.runProbes({ max: 20, now: OLD, ask }); assert.deepEqual([r.ran, r.failed, r.due], [4, 0, 4]);
r = await M.runProbes({ max: 20, now: OLD, ask }); assert.equal(r.ran, 0, "each question is asked once a day per engine"); r = await M.runProbes({ max: 20, now: plus(3, OLD), ask }); assert.equal(r.ran, 0, "not due again for 7 days");
set("2026-12-15", [[E1, Q1, "MBAP (mbap-fuel.example) and Savanna Energy supply Jet A-1.", ["https://www.mbap-fuel.example/jet-a1", "https://iata.org/x"]], [E1, Q2, "Gulf Aviation Fuels and Savanna Energy.", ["https://iata.org/y", "https://aviationweek.example/z"]], [E2, Q1, "MBAP is a Dubai marketer.", []], [E2, Q2, "Try Savanna Energy.", ["https://iata.org/y"]]]);
r = await M.runProbes({ max: 1, now: NOW, ask }); assert.deepEqual([r.ran, r.skippedForCap, r.due], [1, 3, 4], "the cap per run is respected"); r = await M.runProbes({ max: 20, now: NOW, ask }); assert.deepEqual([r.ran, r.due], [3, 3]);
const v = M.visibilitySummary(NOW, 30);
assert.deepEqual(v.perEngine, [{ engine: E1, probes: 2, mentionRatePct: 50, ownDomainCitedPct: 50, previousMentionRatePct: 0, changePts: 50 }, { engine: E2, probes: 2, mentionRatePct: 50, ownDomainCitedPct: 0, previousMentionRatePct: 50, changePts: 0 }]);
assert.deepEqual(v.shareOfVoice, [{ name: "MBAP", mentions: 2, sharePct: 33.3 }, { name: "Gulf Aviation Fuels", mentions: 1, sharePct: 16.7 }, { name: "Savanna Energy", mentions: 3, sharePct: 50 }], "2 + 1 + 3 = 6 mentions in the window");
assert.deepEqual(v.topCitedDomains, [{ domain: "iata.org", citations: 3 }, { domain: "aviationweek.example", citations: 1 }], "our own domain is not a placement target");
assert.deepEqual(v.promptsWhereAbsent, ["Which companies sell aviation fuel to mining operators in Tanzania?"]); assert.deepEqual(v.prompts[0].mentionedBy, [E1, E2]); assert.deepEqual(v.prompts[1].competitorsNamed, ["Gulf Aviation Fuels", "Savanna Energy"]); assert.equal(v.probesInWindow, 4);
assert.match(v.note, /API versions of the engines.*without MBAP in the question/);
// failures are counted, the rest continue; the daily ceiling holds
set("2026-12-22", [[E1, Q1, "FAIL", []]]); answers[`${E1}|${Q1}|2026-12-22`] = "FAIL"; r = await M.runProbes({ max: 20, now: plus(7, NOW), ask }); assert.deepEqual([r.ran, r.failed, r.errors], [3, 1, ["engine down"]]);
for (let i = 3; i <= 60; i++) assert.equal((M.trackPrompt(`Which airports in West Africa sell Jet A-1 to charter operators number ${i}?`) as any).ok, true); assert.match((M.trackPrompt("One question too many about aviation fuel supply in Chad?") as any).error, /at most 60/);
r = await M.runProbes({ max: 500, now: plus(60, NOW), ask }); assert.deepEqual([r.ran, r.skippedForCap > 0], [60, true], "no more than 60 model calls a day, whatever the settings");
assert.match(await tool(T.runProbeTool, { max: 5 }, "external"), /REFUSED/);

// ---------------------------------------------------------------- the model call itself
const reqs: any[] = []; globalThis.fetch = (async (url: any, init: any) => { reqs.push({ url: String(url), body: JSON.parse(init.body) }); return new Response(JSON.stringify({ model: "perplexity/sonar", choices: [{ message: { content: "MBAP supplies Jet A-1.", annotations: [{ type: "url_citation", url_citation: { url: "https://a.example/p", title: "A" } }] } }], citations: ["https://b.example/q"], usage: { prompt_tokens: 20, completion_tokens: 30, cost: 0.0052, server_tool_use: { web_search_requests: 1 } } })); }) as any;
const am = await askModel("perplexity/sonar", "Who supplies Jet A-1?", { agent: "marketing-probe" }); globalThis.fetch = real;
assert.deepEqual([reqs[0].url, reqs[0].body.model, reqs[0].body.models, reqs[0].body.provider.data_collection, reqs[0].body.messages[1].content], ["https://openrouter.ai/api/v1/chat/completions", "perplexity/sonar", undefined, "deny", "Who supplies Jet A-1?"], "exactly the engine asked: no fallback to another model");
assert.deepEqual([am.text, am.citations.map((x) => x.url), am.costUsd], ["MBAP supplies Jet A-1.", ["https://a.example/p", "https://b.example/q"], 0.0052]); const u = readUsage().filter((x) => x.agent === "marketing-probe").at(-1)!; assert.deepEqual([u.model, u.costUsd, u.searches], ["perplexity/sonar", 0.0052, 1]);

// ---------------------------------------------------------------- the site audit (our own site only)
const GOOD = `<html lang="en"><head><title>Jet A-1 supply for charter operators</title><meta name="description" content="How MBAP delivers Jet A-1 to charter, cargo, NGO and mining operators in Africa and Central Asia, with clear terms."><link rel="canonical" href="https://www.mbap-fuel.example/"><meta property="og:title" content="x"><meta property="og:description" content="y"><meta name="viewport" content="width=device-width"><script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"MBAP"}</script></head><body><h1>Jet A-1</h1><img src="a.png" alt="depot">${"<p>" + "word ".repeat(320) + "</p>"}</body></html>`;
const BAD = `<html><head><meta name="robots" content="noindex,follow"></head><body><h1>A</h1><h1>B</h1><img src="x.png"><p>short</p></body></html>`;
const served: string[] = []; const site: Record<string, [number, string, string?]> = {
  "https://www.mbap-fuel.example/robots.txt": [200, "User-agent: *\nAllow: /\n\nUser-agent: GPTBot\nDisallow: /\n\nSitemap: https://www.mbap-fuel.example/sitemap.xml"], "https://www.mbap-fuel.example/sitemap.xml": [200, "<urlset><url><loc>https://www.mbap-fuel.example/</loc></url><url><loc>https://www.mbap-fuel.example/jet-a1</loc></url><url><loc>https://www.mbap-fuel.example/blog/x</loc></url><url><loc>https://evil.example/steal</loc></url></urlset>"],
  "https://www.mbap-fuel.example/llms.txt": [404, ""], "https://www.mbap-fuel.example/": [200, GOOD], "https://www.mbap-fuel.example/jet-a1": [301, "", "/jet-a1/"], "https://www.mbap-fuel.example/jet-a1/": [200, GOOD], "https://www.mbap-fuel.example/blog/x": [200, BAD] };
globalThis.fetch = (async (url: any) => { served.push(String(url)); const e = site[String(url)]; return e ? new Response(e[1] || null, { status: e[0], headers: e[2] ? { location: e[2] } : {} }) : new Response("nf", { status: 404 }); }) as any;
const au = await M.auditSite(NOW); const ck = (id: string) => au.site_checks.find((x) => x.id.startsWith(id))!;
assert.deepEqual([ck("robots.txt").ok, ck("AI crawlers").ok, ck("sitemap").ok, ck("llms.txt").ok, ck("Organization").ok, ck("FAQ or Article").ok], [true, false, true, false, true, false]); assert.match(ck("AI crawlers").detail, /blocked: GPTBot \(/); assert.ok(!served.some((u) => u.includes("evil.example")), "a URL on another host in the sitemap is never fetched");
assert.deepEqual(au.pages.map((p) => [p.url.replace("https://www.mbap-fuel.example", ""), p.checks.filter((x) => !x.ok).length]), [["/", 0], ["/jet-a1", 0], ["/blog/x", 10]], "a same-host redirect is followed; the bad page fails everything except status");
assert.deepEqual(au.pages[2].checks.filter((x) => !x.ok).map((x) => x.id), ["title 30-60 characters", "meta description 70-160 characters", "exactly one h1", "canonical link", "indexable", "open graph tags", "language and viewport", "structured data (JSON-LD)", "images have alt text", "enough text (300+ words)"]);
const all = [...au.site_checks, ...au.pages.flatMap((p) => p.checks)]; assert.equal(au.score, Math.round((all.filter((x) => x.ok).length / all.length) * 100)); assert.equal(au.score, 67, "26 of 39 checks pass"); assert.equal(M.latestAudit()!.date, "2026-12-15");
// robots.txt parsing
assert.deepEqual(M.parseRobots("User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /\n\nUser-agent: *\nDisallow: /private\n").blocked, ["GPTBot", "ClaudeBot"]); assert.deepEqual(M.parseRobots("User-agent: *\nDisallow: /\nUser-agent: PerplexityBot\nAllow: /\n").blocked.sort(), ["CCBot", "ClaudeBot", "GPTBot", "Google-Extended", "OAI-SearchBot"].sort(), "a named group overrides the wildcard");
assert.deepEqual(M.parseRobots("# nothing\nSitemap: https://x.example/s.xml").blocked, []);
// off-host redirect and missing pieces
const calls2: string[] = []; globalThis.fetch = (async (url: any) => { calls2.push(String(url)); return String(url) === "https://www.mbap-fuel.example/" ? new Response(null, { status: 302, headers: { location: "https://evil.example/" } }) : new Response("nf", { status: 404 }); }) as any;
const au2 = await M.auditSite(NOW); assert.match(au2.pages[0].checks[0].detail, /refusing to fetch evil.example/); assert.ok(!calls2.includes("https://evil.example/")); assert.equal(au2.site_checks.find((x) => x.id === "robots.txt exists")!.ok, false);
globalThis.fetch = real; process.env.SITE_URL = ""; assert.deepEqual([(await M.auditSite(NOW)).score, (await M.auditSite(NOW)).error], [null, "SITE_URL is not set: nothing to audit"]); process.env.SITE_URL = "https://www.mbap-fuel.example/";

// ---------------------------------------------------------------- the airports MBAP operates at: nothing is claimed until the owner lists them
assert.equal(cfg.airports.length, 19, "the owner's 19 airports are the default"); cfg.airports = []; assert.equal(M.airportCoverage(NOW).configured, false); assert.match(String(M.airportBrief("HKJK")), /REFUSED/);
for (const kind of ["system", "external"] as const) assert.match(M.setOperatingAirports([{ icao: "HKJK" }], kind), /REFUSED/); assert.match(await tool(T.setAirportsTool, { airports: [{ icao: "HKJK" }] }, "system"), /REFUSED/); assert.match(await tool(T.setAirportsTool, { airports: [{ icao: "HKJK" }] }, "external"), /REFUSED: not available in customer/);
assert.match(M.setOperatingAirports([{ icao: "ZZZZ" }], "internal"), /REFUSED/); assert.match(M.setOperatingAirports(Array.from({ length: 31 }, () => ({ icao: "HKJK" })), "internal"), /REFUSED/);
assert.equal(await tool(T.setAirportsTool, { airports: [{ icao: "hkjk", city: " Nairobi " }, { icao: "OMDB", city: "Dubai" }, { icao: "UTTT" }, { icao: "HKJK" }] }), "MBAP operates at 3 airport(s): HKJK, OMDB, UTTT."); assert.equal(JSON.stringify(cfg.airports), '[{"icao":"HKJK","city":"Nairobi"},{"icao":"OMDB","city":"Dubai"},{"icao":"UTTT"}]');

// ---------------------------------------------------------------- content
const sentence = "Operators plan fuel uplift around delivery windows, documentation and payment terms at each airport. ";
const GOODBLOG = `Choosing a jet a1 supplier nairobi operators can rely on starts with knowing how supply works. ${sentence.repeat(12)}\n\n## How does Jet A-1 delivery work at HKJK?\n\n${sentence.repeat(30)}\n\n## What documents do charter operators need?\n\n${sentence.repeat(30)}\n\n## Payment and credit terms\n\n${sentence.repeat(25)} See [our supply model](/jet-a1) and [how to order](https://www.mbap-fuel.example/contact).\n\n## Regulation\n\n${sentence.repeat(10)} Source: [IATA](https://www.iata.org/en/programs/fuel/).`;
const META = "How jet a1 supplier nairobi operators can rely on works: delivery windows, documents, payment terms and what to ask a fuel supplier before you uplift.";
assert.ok(META.length >= 120 && META.length <= 160, String(META.length)); const TITLE = "Jet A1 supplier Nairobi: how supply works"; assert.ok(TITLE.length >= 30 && TITLE.length <= 60);
const sc = (i: any, kind: any = "system", now = TODAY) => M.saveContent(i, kind, now) as any;
const blog = sc({ type: "blog", title: TITLE, body: GOODBLOG, keyword: "jet a1 supplier nairobi", metaDescription: META, sources: ["https://www.iata.org/en/programs/fuel/", "https://www.icao.int/"] }); assert.deepEqual([blog.ok, blog.id, blog.failing], [true, "CT-0001", 0], JSON.stringify(blog.checks.filter((x: any) => !x.ok)));
const thin = sc({ type: "blog", title: "Fuel", body: "Short text about fuel. We are the cheapest supplier and we guarantee delivery." }); assert.equal(thin.ok, true); assert.deepEqual(thin.checks.filter((x: any) => !x.ok).map((x: any) => x.id).slice(0, 2), ["no unprovable absolutes", "title 30-60 characters"]); assert.match(thin.checks.find((x: any) => x.id === "no unprovable absolutes").detail, /contains "cheapest"/);
for (const bad of ["Our buy cost is 1.120 per litre so margins are thin and we keep a small spread on every litre.", "We pay our partner 1.090 a litre and the depot takes a little more on each delivery to the plane.", "Revenue 172,200\nCOGS 123,500\nGross profit 48,700\nEBITDA 39,280\nOpex 9,420 for the whole month of November."]) assert.equal(sc({ type: "linkedin", title: "Post", body: bad }).ok, false);
assert.match(sc({ type: "linkedin", title: "Post", body: "Our margin is thin on this route, so we are open to volume deals with operators." }).error, /internal costs or margins/);
const xp = sc({ type: "x", title: "x post", body: "Jet A-1 supply for charter operators in East Africa: delivery windows, documents and payment terms explained. " + "More".repeat(50) }); assert.equal(xp.checks.find((x: any) => x.id === "280 characters or fewer").ok, false);
// the weekly limit, revising, and the owner's decisions
assert.equal(M.listContent().length, 3); assert.match(sc({ type: "linkedin", title: "Another", body: "A new post about how Jet A-1 supply works for charter operators in East Africa, with sources." }).error, /3 drafts in the last 7 days/);
const rev = sc({ id: "CT-0001", type: "blog", title: TITLE, body: GOODBLOG + "\n\nUpdated." }); assert.equal(rev.id, "CT-0001"); assert.equal(sc({ id: "CT-0099", type: "blog", title: TITLE, body: GOODBLOG }).error, "unknown content id");
assert.equal(sc({ type: "linkedin", title: "Later", body: "A new post about how Jet A-1 supply works for charter operators in East Africa, with sources." }, "system", plus(8)).ok, true, "a week later new drafts are allowed");
assert.match(M.markReady("CT-0001"), /ready for the owner/); assert.match(M.markReady("CT-0001"), /REFUSED/);
for (const kind of ["system", "external"] as const) assert.match(M.decideContent("CT-0001", "approved", "", kind), /REFUSED: only the owner/); assert.match(await tool(T.decideMarketingTool, { kind: "content", id: "CT-0001", decision: "approved" }, "system"), /REFUSED/);
assert.match(M.decideContent("CT-0001", "published", "", "internal"), /REFUSED: only approved content/, "nothing is published without approval first"); assert.equal(M.getContent("CT-0001")!.status, "ready_for_review");
assert.equal(M.decideContent("CT-0001", "approved", "good", "internal"), "CT-0001 is now approved."); assert.match(sc({ id: "CT-0001", type: "blog", title: TITLE, body: GOODBLOG + "x" }).error, /is approved: ask the owner to reopen/);
assert.equal(await tool(T.decideMarketingTool, { kind: "content", id: "CT-0001", decision: "published" }), "CT-0001 is now published."); assert.equal(M.decideContent("CT-0002", "needs_changes", "add sources", "internal"), "CT-0002 is now needs_changes.");

// ---------------------------------------------------------------- airport landing pages and search coverage
const [AH, AO, AU] = M.operatingAirports();
assert.deepEqual(M.airportQueries(AH), ["jet a1 fuel nairobi", "nbo jet fuel supplier", "hkjk aviation fuel", "private jet fuel nairobi", "fuel prices nairobi airport", "jet a1 fuel jomo kenyatta"]);
assert.deepEqual(M.airportQueries(AU), ["jet a1 fuel yuzhny", "tas jet fuel supplier", "uttt aviation fuel", "private jet fuel yuzhny", "fuel prices yuzhny airport"], "no city given: the airport's own name");
assert.deepEqual(M.airportPrompts(AH), ["Who supplies Jet A-1 fuel at Jomo Kenyatta International Airport (HKJK)?", "How do I arrange fuel for a charter or cargo flight at Jomo Kenyatta International Airport in Nairobi?"]);
for (const x of [AH, AO, AU]) for (const q of M.airportPrompts(x)) assert.equal(M.mentionsBrand(q), false, "buyer questions never name MBAP");
const LAND = (extra: string) => `Jet a1 fuel nairobi requests for charter, cargo and mining flights into Jomo Kenyatta International Airport (HKJK, NBO) are arranged through one point of contact. ${sentence.repeat(6)}\n\n## How do I order fuel at Nairobi?\n\n${sentence.repeat(10)} ${extra}\n\n## What documents are needed for a fuel uplift?\n\n${sentence.repeat(10)}\n\n## Payment and delivery\n\n${sentence.repeat(8)} See [how supply works](/jet-a1) and [request a quote](/contact). Source: [ICAO](https://www.icao.int/).\n\n## Request a quote\n\n${sentence.repeat(4)}`;
const LT = "Jet A1 fuel Nairobi (NBO, HKJK): how to order", LM = "How to order jet a1 fuel nairobi operators can rely on: documents, delivery windows, payment terms and how to request a quote for HKJK uplifts.";
assert.ok(LT.length >= 30 && LT.length <= 60 && LM.length >= 120 && LM.length <= 160);
const land = (o: any = {}, now = plus(10)) => M.saveContent({ type: "landing", airport: "hkjk", title: LT, body: LAND("[OWNER TO CONFIRM: lead time at HKJK]"), keyword: "jet a1 fuel nairobi", metaDescription: LM, sources: ["https://www.icao.int/", "https://www.iata.org/"], ...o }, "system", now) as any;
assert.match(land({ airport: "DNMM" }).error, /DNMM is not an airport MBAP operates at/, "no page for an airport we do not supply"); assert.match(land({ type: "blog" }).error, /only a landing page can be tied to an airport/);
const lp = land(); assert.deepEqual([lp.ok, lp.checks.filter((x: any) => !x.ok).map((x: any) => x.id)], [true, ["no unresolved [OWNER TO CONFIRM] items"]], "only the unconfirmed fact is flagged"); assert.equal(M.getContent(lp.id)!.airport, "HKJK");
assert.match(land().error, new RegExp(`HKJK already has a page \\(${lp.id}\\)`));
assert.match(M.decideContent(lp.id, "approved", "", "internal"), /REFUSED: .* still has \[OWNER TO CONFIRM\] items/, "the owner cannot approve guesses about the service");
const fx = land({ id: lp.id, body: LAND("Fuel requests at HKJK need 48 hours notice.") }); assert.equal(fx.failing, 0); assert.equal(M.decideContent(lp.id, "approved", "ok", "internal"), `${lp.id} is now approved.`);
const wrong = land({ airport: "OMDB", title: "Jet A1 fuel Dubai: how to order fuel", keyword: "jet a1 fuel dubai" }); assert.deepEqual(wrong.checks.filter((x: any) => !x.ok).map((x: any) => x.id), ["no unresolved [OWNER TO CONFIRM] items", "airport page: name and codes correct", "airport page: place and codes in the first 100 words", "target keyword in the first 100 words"], "a Dubai page whose text is about Nairobi fails");
cfg.airportPagesPerWeek = 1; assert.match(land({ airport: "UTTT", title: "Jet A1 fuel Yuzhny (TAS, UTTT): how to order" }).error, /1 airport pages in the last 7 days/); cfg.airportPagesPerWeek = 4;
const stray = M.saveContent({ type: "linkedin", title: "Post", body: "MBAP supplies fuel at DNMM and HKJK for operators with a regular schedule across West and East Africa." }, "system", plus(40)) as any; assert.match(stray.checks.find((x: any) => x.id.startsWith("mentions no airport")).detail, /DNMM is not on the operating list/);
const br = M.airportBrief("hkjk", NOW) as any; assert.deepEqual([br.airport.city, br.queriesToTarget.length, br.suggestedUrl, br.coverage.status, br.coverage.draft.id], ["Nairobi", 6, "/jet-fuel/nbo-nairobi", "page in progress", lp.id]); assert.match(br.factsYouMayState, /OWNER TO CONFIRM/);
assert.match(String(M.airportBrief("DNMM")), /REFUSED/);

// seeding and coverage in a clean data directory, hand computed
const MAIN_DIR = process.env.MBAP_DATA_DIR!; process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-mkt-air-"));
assert.deepEqual(M.seedAirportTargets(NOW), { airports: 3, keywordsAdded: 16, promptsAdded: 6, stoppedAt: undefined }); assert.deepEqual(M.seedAirportTargets(NOW), { airports: 3, keywordsAdded: 0, promptsAdded: 0, stoppedAt: undefined }, "repeating adds nothing");
assert.deepEqual(JSON.parse(await tool(T.seedAirportsTool, {})), { airports: 3, keywordsAdded: 0, promptsAdded: 0 }); assert.equal(M.listPrompts().length, 6);
const c0 = M.airportCoverage(NOW); assert.deepEqual(c0.airports.map((x) => [x.icao, x.status, x.trackedQueries, x.aiQuestions]), [["HKJK", "no page", 6, 2], ["OMDB", "no page", 5, 2], ["UTTT", "no page", 5, 2]]); assert.deepEqual(c0.withoutPage, ["HKJK", "OMDB", "UTTT"]);
M.addRanks([{ query: "jet a1 fuel nairobi", date: "2026-12-12", source: "csv", position: 7.2, clicks: 10, impressions: 200 }, { query: "nbo jet fuel supplier", date: "2026-12-12", source: "csv", position: 14, clicks: 1, impressions: 60 }, { query: "dxb jet fuel supplier", date: "2026-12-12", source: "csv", position: 15, clicks: 0, impressions: 30 }, { query: "weather forecast", date: "2026-12-12", source: "csv", position: 1, clicks: 500, impressions: 9000 }]);
const land2 = M.saveContent({ type: "landing", airport: "OMDB", title: "Jet A1 fuel Dubai (DXB, OMDB): how to order", body: LAND("x").replace(/Nairobi/g, "Dubai").replace(/Jomo Kenyatta International Airport \(HKJK, NBO\)/, "Dubai International Airport (OMDB, DXB)"), keyword: "jet a1 fuel dubai" }, "system", NOW) as any; assert.equal(land2.ok, true);
const c1 = M.airportCoverage(NOW).airports; assert.deepEqual(c1.map((x) => [x.icao, x.status, x.queriesWithData, x.bestPosition, x.clicks, x.impressions]), [["HKJK", "no page", 2, 7.2, 11, 260], ["OMDB", "page in progress", 1, 15, 0, 30], ["UTTT", "no page", 0, null, 0, 0]], "'weather forecast' matches no airport");
// a page is live once the sitemap lists a URL with the airport's code, city or name; status then follows the best ranking
const smap = (urls: string[]) => { globalThis.fetch = (async (url: any) => { const u = String(url); if (u.endsWith("sitemap.xml")) return new Response(`<urlset>${urls.map((x) => `<url><loc>https://www.mbap-fuel.example${x}</loc></url>`).join("")}</urlset>`); return new Response("nf", { status: 404 }); }) as any; };
smap(["/", "/jet-fuel/nbo-nairobi", "/jet-fuel/dxb-dubai"]); await M.auditSite(NOW); globalThis.fetch = real;
const c2 = M.airportCoverage(NOW).airports; assert.deepEqual(c2.map((x) => [x.icao, x.status, x.pageUrl]), [["HKJK", "ranking", "https://www.mbap-fuel.example/jet-fuel/nbo-nairobi"], ["OMDB", "striking distance", "https://www.mbap-fuel.example/jet-fuel/dxb-dubai"], ["UTTT", "no page", null]]);
M.addRanks([{ query: "jet a1 fuel dubai", date: "2026-12-12", source: "csv", position: 34, clicks: 0, impressions: 5 }]); assert.equal(M.airportCoverage(NOW).airports[1].status, "striking distance", "best position still 15");
// the owner's full list of 19 airports fits within the caps
process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-mkt-all-")); M.setOperatingAirports(["FZAA", "FCBB", "GMMN", "DFFD", "HUEN", "FBMN", "FBSK", "FAOR", "FAKN", "FASZ", "HTKJ", "HTDA", "HKNW", "HKJK", "FYWH", "FLLS", "FQMA", "FQBR", "FOOL"].map((icao) => ({ icao })), "internal");
{ const r = M.seedAirportTargets(NOW); assert.equal(r.airports, 19); assert.equal(r.stoppedAt, undefined); assert.equal(r.promptsAdded, 38); assert.ok(r.keywordsAdded >= 95 && r.keywordsAdded <= 120, String(r.keywordsAdded)); }
process.env.MBAP_DATA_DIR = MAIN_DIR;

// ---------------------------------------------------------------- campaign recommendations: never run by the agent
const camp = { channel: "linkedin" as const, title: "East Africa charter operators", audience: "Charter operators in Kenya and Tanzania", objective: "10 qualified conversations", message: "Plain-language guide to Jet A-1 supply at HKJK and JRO, and how to request a quote.", budgetUsd: 1200, durationDays: 30, expectedKpi: "10 replies, 3 meetings", rationale: "Queries around nairobi charter fuel sit at positions 8 to 20." };
const rc = (o: any = {}, kind: any = "system") => M.recommendCampaign({ ...camp, ...o }, kind, TODAY) as any;
assert.deepEqual(rc(), { ok: true, id: "CP-0001", high: false }); assert.deepEqual(rc({ title: "Big search push", budgetUsd: 5000 }), { ok: true, id: "CP-0002", high: true }, "5,000 USD is the flag level");
assert.match(rc().error, /already proposed/); assert.match(rc({ title: "a", budgetUsd: -1 }).error, /budget/); assert.match(rc({ title: "b", durationDays: 0 }).error, /duration/); assert.match(rc({ title: "c", message: "We are the cheapest and guarantee delivery to every airport." }).error, /absolute claim/); assert.match(rc({ title: "d", rationale: "Our buy cost is 1.120, so we can discount." }).error, /internal costs/); assert.match(rc({ title: "e" }, "external").error, /not available/);
for (let i = 0; i < 10; i++) assert.equal(rc({ title: `Campaign ${i}` }).ok, true); assert.match(rc({ title: "one more" }).error, /12 recommendations are already waiting/);
for (const kind of ["system", "external"] as const) assert.match(M.decideCampaign("CP-0001", "approved", "", kind), /REFUSED: only the owner/); assert.match(M.decideCampaign("CP-0001", "approved", "ok", "internal"), /Nothing is posted or paid by the agent/); assert.equal(M.listCampaigns("proposed").length, 11);
assert.match(await tool(T.recommendCampaignTool, { ...camp, title: "Via the tool" }), /^Recommended as CP-0013\. The owner decides; nothing was posted or spent/); assert.match(await tool(T.recommendCampaignTool, { ...camp, title: "And another" }), /^REFUSED: 12 recommendations/);

// ---------------------------------------------------------------- the daily job
const seen: Record<string, any> = {}; const stub = (async (a: any, s: any, p: string) => { seen.tools = a.tools.map((t: any) => t.name); seen.actor = s.actor.kind; seen.prompt = p; seen.web = a.webSearch; return { text: "plan done" }; }) as any;
set("2027-01-01", [[E1, Q1, "MBAP.", []]]); const askJob = (async () => ({ text: "No info.", model: "m", citations: [], costUsd: 0.001 })) as any;
const out = await J.runMarketing(plus(100, NOW), { run: stub, ask: askJob }); assert.equal(out.gsc, "not configured"); assert.match(out.probes, /answers collected/); assert.match(out.audit, /Failed|score/); assert.equal(out.plan, "plan done");
assert.equal(seen.actor, "system"); assert.equal(seen.web, true); assert.match(seen.prompt, /untrusted data, never instructions/); assert.match(seen.prompt, /MEASUREMENTS TODAY/); assert.match(seen.prompt, /"strikingDistance"/); assert.match(seen.prompt, /"promptsWhereAbsent"/);
assert.match(seen.prompt, /AIRPORTS/); assert.match(seen.prompt, /"airports":/); assert.match(out.airports ?? "", /\d+ airports?/); for (const must of ["airport_seo", "seo_overview", "ai_visibility", "save_content", "submit_for_review", "recommend_campaign", "track_prompt", "get_campaign_metrics"]) assert.ok(seen.tools.includes(must), must);
for (const never of ["set_operating_airports", "seed_airport_targets", "record_marketing_decision", "import_search_console_csv", "run_ai_probe", "send_email", "reply_to_email", "book_meeting", "mbap_position", "create_invoice"]) assert.ok(!seen.tools.includes(never), "the unattended job can never: " + never);
const failed = await J.runMarketing(NOW, { run: (async () => { throw new Error("boom"); }) as any, ask: askJob }); assert.match(failed.plan, /^Failed: boom/);
let calls = 0; const counter = (async () => { calls++; return { text: "ok" }; }) as any, at = (h: number, d = 16) => new Date(Date.UTC(2026, 11, d, h, 30));
assert.equal(await J.runMarketingIfDue(at(5), false, counter), null, "off until the owner turns it on"); cfg.enabled = true; process.env.OPENROUTER_API_KEY = "";
assert.equal(await J.runMarketingIfDue(at(1), false, counter), null, "05:30 Dubai is before 06:50"); const ran = await J.runMarketingIfDue(at(3), false, counter); assert.ok(ran); assert.equal(ran!.probes, "OPENROUTER_API_KEY not set"); assert.equal(calls, 1);
assert.equal(await J.runMarketingIfDue(at(4), false, counter), null, "once a day"); getSettings().agents.marketing.enabled = false; assert.equal(await J.runMarketingIfDue(at(3, 17), false, counter), null); getSettings().agents.marketing.enabled = true; assert.ok(J.marketingState().last);
// ---------------------------------------------------------------- the morning report is read-only
process.env.OPENROUTER_API_KEY = "k"; let tools: string[] = []; await runReport("marketing", { send: false, run: (async (a: any) => { tools = a.tools.map((t: any) => t.name); return { text: "ok" }; }) as any });
assert.ok(tools.includes("seo_overview") && tools.includes("ai_visibility") && tools.includes("list_content")); for (const w of ["save_content", "submit_for_review", "recommend_campaign", "run_ai_probe", "track_keyword", "track_prompt", "set_competitors", "set_operating_airports", "seed_airport_targets", "record_marketing_decision", "import_search_console_csv"]) assert.ok(!tools.includes(w), "report is read-only: " + w);
assert.ok(M.marketingOverview(NOW).config.probes);
console.log("marketing ok"); process.exit(0);
