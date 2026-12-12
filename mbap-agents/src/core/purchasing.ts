/**
 * Purchasing: the agent looks for new jet fuel suppliers in the countries we serve (Africa and Central Asia), checks each company
 * BEFORE anyone is contacted, finds the right people's emails through FullEnrich, and writes to them.
 *
 * Steps (each run, from the scheduler, every few hours while switched on in tellus, Purchasing):
 *  1. Search: one country per run, in turn. An AI with web search lists companies that supply Jet A-1, run depots or refuel into-plane
 *     there, with their official website and named commercial people. Nothing it says is trusted: code keeps only companies with a
 *     website, drops ones already known (same domain or name), and keeps only airports that really are in that country.
 *  2. Due diligence (all must pass; a "review" waits for the owner, a "fail" is never contacted):
 *       code: country in scope; not a high-risk country (owner decides); company and people not on the US (OFAC SDN) or UN sanctions lists;
 *             a real company domain (no Gmail-type address, not ours, not a lookalike of a known domain); the domain is at least a year old
 *             (RDAP); the domain can receive mail (MX records); no fuel-broker scam wording (ICPO, LOI, SGS, "Colonial Grade 54"...).
 *       AI:   a web search for sanctions, fraud, court cases or scam reports and whether it is a real operating company. The AI can only
 *             make things stricter: "concerns" sends it to the owner, and a "clear" counts only when every code check passed.
 *  3. Contacts: FullEnrich finds the work emails of the named people (only DELIVERABLE emails at the company's own domain are kept),
 *     with a daily credit limit. Without a FullEnrich key, only a general address written on the company's own website is used.
 *  4. Outreach: one fixed email written by code (who we are, what we buy, a request for their supply terms and company documents). No
 *     prices, no clients. At most PURCHASING_DAILY_SENDS a day, never twice to the same company, never to a suppressed address, the owner
 *     copied. In test mode (PRELAUNCH=1) NOTHING is sent: the email is recorded as "would have been sent". The company is added to the
 *     supplier list as a prospect, so its reply reaches the owner.
 */
import { promises as dns } from "node:dns";
import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { askModel } from "./openrouter.js";
import { AUTO_MODEL, llmConfigured } from "./models.js";
import { africaAndCentralAsia, icaoPrefixesOf } from "../data/countries.js";
import { getAirport } from "../data/airports.js";
import { lookalikeOf, isOurDomain, brokerSigns } from "./fraudGuard.js";
import { listSuppliers, saveSupplier } from "./procurement.js";
import { isSuppressed, ownerMailbox } from "./outreach.js";
import { prelaunch } from "./prelaunch.js";
import { sendMail } from "./mail.js";
import { mailboxOf } from "./mailboxes.js";
import { tellOwner } from "./ownerNotify.js";
import { recordUsage } from "./usage.js";

// ------------------------------------------------------------------ types and store
export type DdVerdict = "pass" | "review" | "fail";
export interface DdCheck { name: string; result: DdVerdict; detail: string }
export interface Person { name: string; title?: string; email?: string; emailStatus?: string; via?: "fullenrich" | "website" }
export interface Candidate {
  id: string; name: string; website: string; domain: string; country: string; airports: string[]; kind: string; summary?: string;
  sources: string[]; foundAt: string; foundBy: "agent" | "owner"; people: Person[]; genericEmail?: string;
  dd?: { at: string; verdict: DdVerdict; checks: DdCheck[]; ownerCleared?: boolean };
  enrich?: { id: string; at: string; done?: boolean; error?: string };
  outreach?: { at: string; to: string[]; subject: string; sent: boolean; testOnly?: boolean; why?: string };
  status: "new" | "checking" | "failed" | "review" | "cleared" | "no_contacts" | "ready" | "contacted" | "replied" | "rejected";
  supplierId?: string; reply?: { at: string };
}
export interface PurchasingCfg { enabled: boolean; everyHours: number; autoSend: boolean; countries: string[]; perRun: number }
interface Store { n: number; candidates: Candidate[]; cfg: PurchasingCfg; next: number; lastRun?: string; runs: { at: string; country: string; found: number; added: number; error?: string }[]; credits: { day: string; used: number }; sent: { day: string; n: number } }

/** High-risk places: anything there waits for the owner even when every check passes. */
export const HIGH_RISK = ["Sudan", "South Sudan", "Libya", "Somalia", "Central African Republic", "Eritrea", "Mali"];
const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|aol|icloud|me|mail|gmx|proton|protonmail|yandex|zoho|rediffmail|qq|163|126)\./i;
const defaults = (): PurchasingCfg => ({ enabled: true, everyHours: 6, autoSend: true, countries: africaAndCentralAsia(), perRun: 5 });
const st = (): Store => { const s = loadJson<Store>("purchasing", { n: 0, candidates: [], cfg: defaults(), next: 0, runs: [], credits: { day: "", used: 0 }, sent: { day: "", n: 0 } }); s.cfg = { ...defaults(), ...s.cfg }; return s; };
const save = (s: Store) => saveJson("purchasing", s);
const day = (d: Date) => d.toISOString().slice(0, 10);
export const DAILY_SENDS = () => Number(process.env.PURCHASING_DAILY_SENDS ?? 10);
export const DAILY_CREDITS = () => Number(process.env.FULLENRICH_DAILY_CREDITS ?? 20);
export const fullEnrichKey = () => process.env.FULLENRICH_API_KEY || "";
const FE_BASE = () => process.env.FULLENRICH_BASE_URL ?? "https://app.fullenrich.com/api/v2";

export function domainOf(url: string): string | null {
  try { const u = new URL(/^https?:\/\//i.test(url) ? url : "https://" + url); if (!/^https?:$/.test(u.protocol)) return null; const h = u.hostname.toLowerCase().replace(/^www\./, ""); return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) ? h : null; } catch { return null; }
}
const emailDomain = (e: string) => e.split("@")[1]?.toLowerCase() ?? "";
const sameOrg = (email: string, domain: string) => { const d = emailDomain(email); return d === domain || d.endsWith("." + domain); };
const EMAIL = /^[^\s@<>"]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const short = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : undefined);

// ------------------------------------------------------------------ sanctions lists (downloaded once a day, kept on disk)
const LEGAL = /\b(ltd|limited|llc|l\.l\.c|sarl|s\.a\.r\.l|sa|s\.a|plc|inc|corp|corporation|co|company|group|holding|holdings|gmbh|bv|fze|fzco|fzc|jsc|ojsc|pjsc|too|llp|pty|ag|nv|spa|srl)\b/g;
export const normName = (n: string) => n.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(LEGAL, " ").replace(/\s+/g, " ").trim();
interface Sanctions { fetched: string; names: string[]; sources: string[] }
export const loadSanctions = () => loadJson<Sanctions>("sanctions-names", { fetched: "", names: [], sources: [] });
const OFAC_URL = "https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.CSV", UN_URL = "https://scsanctions.un.org/resources/xml/en/consolidated.xml";
/** Downloads the OFAC SDN list and the UN consolidated list (names and aliases), at most once a day. */
export async function refreshSanctions(now = new Date(), f: typeof fetch = fetch): Promise<string> {
  const cur = loadSanctions(); if (cur.fetched && now.getTime() - Date.parse(cur.fetched) < 20 * 3600e3 && cur.names.length) return "fresh";
  const names = new Set<string>(), sources: string[] = [];
  try { const t = await (await f(OFAC_URL, { signal: AbortSignal.timeout(60_000) })).text(); for (const line of t.split(/\r?\n/)) { const m = line.match(/^\d+,"([^"]+)"/); if (m) names.add(normName(m[1].replace(/,/g, " "))); } if (names.size > 1000) sources.push("OFAC SDN"); } catch (e) { audit({ type: "sanctions_download_failed", list: "OFAC", error: String(e).slice(0, 100) }); }
  const n0 = names.size;
  try { const x = await (await f(UN_URL, { signal: AbortSignal.timeout(60_000) })).text(); for (const m of x.matchAll(/<(FIRST_NAME|ALIAS_NAME)>([^<]{3,200})<\/\1>/g)) names.add(normName(m[2])); for (const m of x.matchAll(/<INDIVIDUAL>[\s\S]*?<FIRST_NAME>([^<]*)<\/FIRST_NAME>(?:\s*<SECOND_NAME>([^<]*)<\/SECOND_NAME>)?(?:\s*<THIRD_NAME>([^<]*)<\/THIRD_NAME>)?/g)) names.add(normName([m[1], m[2], m[3]].filter(Boolean).join(" "))); if (names.size - n0 > 300) sources.push("UN consolidated"); } catch (e) { audit({ type: "sanctions_download_failed", list: "UN", error: String(e).slice(0, 100) }); }
  names.delete(""); if (!sources.length) return "failed: keeping the old lists";
  saveJson("sanctions-names", { fetched: now.toISOString(), names: [...names].filter((n) => n.length >= 4), sources }); return `${names.size} names (${sources.join(", ")})`;
}
/** "fail": the name is on a list; "review": a list name is part of it (or the other way round); "pass": no match. Two-word minimum for partial matches. */
export function sanctionsHit(name: string, s = loadSanctions()): { result: DdVerdict; match?: string } {
  const n = normName(name); if (!n) return { result: "pass" }; const set = new Set(s.names); if (set.has(n)) return { result: "fail", match: n };
  const pad = ` ${n} `; for (const x of s.names) { if (x.split(" ").length < 2 || n.split(" ").length < 2) continue; if (pad.includes(` ${x} `) || ` ${x} `.includes(pad)) return { result: "review", match: x }; }
  return { result: "pass" };
}

// ------------------------------------------------------------------ domain checks
export async function domainAgeDays(domain: string, now = new Date(), f: typeof fetch = fetch): Promise<number | null> {
  try { const r = await f(`https://rdap.org/domain/${encodeURIComponent(domain)}`, { headers: { accept: "application/rdap+json" }, signal: AbortSignal.timeout(20_000) }); if (!r.ok) return null; const j = await r.json() as any;
    const ev = (j.events ?? []).find((e: any) => e?.eventAction === "registration"); const t = ev ? Date.parse(ev.eventDate) : NaN; return Number.isFinite(t) ? Math.floor((now.getTime() - t) / 864e5) : null; } catch { return null; }
}
export async function hasMx(domain: string, resolve: (d: string) => Promise<unknown[]> = (d) => dns.resolveMx(d)): Promise<boolean | null> {
  try { return (await resolve(domain)).length > 0; } catch (e: any) { return e?.code === "ENOTFOUND" || e?.code === "ENODATA" ? false : null; }
}

// ------------------------------------------------------------------ AI steps (web search; answers are data, checked by code)
type Ask = (prompt: string, o: { agent: string; maxTokens?: number; webSearch?: number }) => Promise<{ text: string; citations: { url: string }[] }>;
const defaultAsk: Ask = (p, o) => askModel(AUTO_MODEL, p, o);
const jsonIn = (t: string): any => { const a = t.indexOf("{"), b = t.lastIndexOf("}"); if (a < 0 || b <= a) return null; try { return JSON.parse(t.slice(a, b + 1)); } catch { return null; } };

export async function searchCountry(country: string, ask: Ask = defaultAsk, now = new Date()): Promise<{ found: number; added: Candidate[] }> {
  const s = st(), prompt = `Search the web for companies that sell Jet A-1 aviation fuel, operate aviation fuel depots, or provide into-plane refuelling at airports in ${country}. Prefer local and regional operators, national oil companies' aviation arms and independent into-plane agents. Up to ${s.cfg.perRun} companies that are not brokers or traders without their own operations.
For each, give its OFFICIAL website, the airports it serves (ICAO codes), and people in commercial roles (aviation fuel sales, commercial manager, business development, supply) named on its own site, in news, or on LinkedIn.
Answer ONLY with JSON: {"companies":[{"name":"...","website":"https://...","airports":["ICAO"],"kind":"fuel_supply|depot_into_plane|logistics","summary":"one sentence","sourceUrl":"https://...","generalEmail":"an address written on its own website, or null","people":[{"name":"First Last","title":"..."}]}]}`;
  const r = await ask(prompt, { agent: "Purchasing search", maxTokens: 3000, webSearch: 6 }), j = jsonIn(r.text), added: Candidate[] = [];
  const prefixes = icaoPrefixesOf(country), known = new Set([...s.candidates.map((c) => c.domain), ...listSuppliers().map((x) => x.email ? emailDomain(x.email) : "").filter(Boolean)]), knownNames = new Set([...s.candidates.map((c) => normName(c.name)), ...listSuppliers().map((x) => normName(x.name))]);
  const list = Array.isArray(j?.companies) ? j.companies.slice(0, s.cfg.perRun) : [];
  for (const c of list) {
    const name = short(c?.name, 100), website = short(c?.website, 200), domain = website ? domainOf(website) : null; if (!name || !domain) continue;
    if (known.has(domain) || knownNames.has(normName(name)) || isOurDomain(domain)) continue;
    const airports = (Array.isArray(c?.airports) ? c.airports : []).map((x: unknown) => String(x).toUpperCase().trim()).filter((x: string) => /^[A-Z]{4}$/.test(x) && getAirport(x) && prefixes.some((p) => x.startsWith(p))).slice(0, 12);
    const people: Person[] = (Array.isArray(c?.people) ? c.people : []).slice(0, 6).map((p: any) => ({ name: short(p?.name, 80) ?? "", title: short(p?.title, 80) })).filter((p: Person) => /\S+\s+\S+/.test(p.name));
    const ge = short(c?.generalEmail, 120)?.toLowerCase(), genericEmail = ge && EMAIL.test(ge) && sameOrg(ge, domain) ? ge : undefined;
    const sources = [short(c?.sourceUrl, 300), ...r.citations.map((x) => x.url)].filter((u): u is string => !!u && /^https?:\/\//.test(u)).slice(0, 6);
    const cand: Candidate = { id: `P-${String(++s.n).padStart(4, "0")}`, name, website: `https://${domain}`, domain, country, airports, kind: ["fuel_supply", "depot_into_plane", "logistics"].includes(c?.kind) ? c.kind : "fuel_supply", summary: short(c?.summary, 300), sources, foundAt: now.toISOString(), foundBy: "agent", people, genericEmail, status: "new" };
    s.candidates.push(cand); known.add(domain); knownNames.add(normName(name)); added.push(cand);
  }
  s.runs.push({ at: now.toISOString(), country, found: list.length, added: added.length }); s.runs = s.runs.slice(-60); save(s);
  audit({ type: "purchasing_search", country, found: list.length, added: added.length }); return { found: list.length, added };
}

/** Due diligence on one candidate. Code checks first; the AI web check can only make the verdict stricter. */
export async function dueDiligence(id: string, o: { ask?: Ask; fetch?: typeof fetch; mx?: (d: string) => Promise<unknown[]>; now?: Date } = {}): Promise<Candidate | null> {
  const now = o.now ?? new Date(); let s = st(); const c0 = s.candidates.find((x) => x.id === id); if (!c0) return null; c0.status = "checking"; save(s);
  const c = { ...c0 }, checks: DdCheck[] = [], add = (name: string, result: DdVerdict, detail: string) => checks.push({ name, result, detail });
  add("Country in scope", s.cfg.countries.includes(c.country) ? "pass" : "fail", c.country);
  if (HIGH_RISK.includes(c.country)) add("High-risk country", "review", `${c.country}: you decide before any contact`);
  const sanc = loadSanctions();
  if (!sanc.names.length) add("Sanctions lists", "review", "the OFAC and UN lists are not downloaded yet, so this could not be checked");
  else { const h = sanctionsHit(c.name, sanc); add("Sanctions lists (company)", h.result, h.match ? `close to a listed name: "${h.match}" (${sanc.sources.join(", ")})` : `not on ${sanc.sources.join(", ")}`);
    for (const p of c.people) { const hp = sanctionsHit(p.name, sanc); if (hp.result !== "pass") add(`Sanctions lists (${p.name})`, hp.result, `close to a listed name: "${hp.match}"`); } }
  if (FREE_MAIL.test(c.domain + ".")) add("Company domain", "fail", `${c.domain} is a free mail service, not a company`);
  else if (isOurDomain(c.domain)) add("Company domain", "fail", "that is our own domain");
  else { const fake = lookalikeOf("x@" + c.domain); add("Company domain", fake ? "fail" : "pass", fake ? `${c.domain} imitates ${fake}` : c.domain); }
  const age = await domainAgeDays(c.domain, now, o.fetch);
  add("Domain age", age === null ? "review" : age < 365 ? "fail" : "pass", age === null ? "the registration date could not be read" : `registered ${Math.floor(age / 365)} years ${Math.floor((age % 365) / 30)} months ago${age < 365 ? ": less than a year, typical of fake companies" : ""}`);
  const mx = await hasMx(c.domain, o.mx); add("Can receive email", mx === null ? "review" : mx ? "pass" : "fail", mx === null ? "the mail records could not be checked" : mx ? "mail records found" : "no mail records for the domain");
  const scam = brokerSigns(`${c.name} ${c.summary ?? ""}`); if (scam.length) add("Broker scam signs", "fail", scam.join(", "));
  // the AI web check
  if (llmConfigured() || o.ask) try {
    const r = await (o.ask ?? defaultAsk)(`Due diligence on a possible jet fuel supplier for a fuel marketer. Company: "${c.name}", website ${c.website}, country ${c.country}${c.people.length ? `, people: ${c.people.map((p) => p.name).join(", ")}` : ""}.
Search the web for: sanctions or links to sanctioned people or companies; fraud, scam or fake-fuel-offer reports; court cases or regulator actions; whether it is a real company with real operations at airports (licences, airport authority listings, news).
Answer ONLY with JSON: {"realCompany":true|false|null,"concerns":[{"summary":"...","url":"https://..."}],"verdict":"clear|concerns|unknown","note":"one sentence"}`, { agent: "Purchasing due diligence", maxTokens: 1500, webSearch: 5 });
    const j = jsonIn(r.text), concerns = (Array.isArray(j?.concerns) ? j.concerns : []).slice(0, 5).map((x: any) => `${short(x?.summary, 200) ?? "?"}${short(x?.url, 200) ? ` (${x.url})` : ""}`);
    if (j?.verdict === "clear" && j?.realCompany === true && !concerns.length) add("Web check (AI)", "pass", short(j?.note, 300) ?? "nothing adverse found");
    else add("Web check (AI)", "review", concerns.length ? concerns.join("; ") : j?.realCompany === false ? "could not confirm it is a real operating company" : short(j?.note, 300) ?? "no clear answer");
  } catch (e) { add("Web check (AI)", "review", "the web check failed: " + String(e).slice(0, 80)); }
  else add("Web check (AI)", "review", "no AI is set up");
  const verdict: DdVerdict = checks.some((x) => x.result === "fail") ? "fail" : checks.some((x) => x.result === "review") ? "review" : "pass";
  s = st(); const c1 = s.candidates.find((x) => x.id === id)!; c1.dd = { at: now.toISOString(), verdict, checks }; c1.status = verdict === "fail" ? "failed" : verdict === "review" ? "review" : "cleared"; save(s);
  audit({ type: "purchasing_due_diligence", id, verdict }); return c1;
}

// ------------------------------------------------------------------ FullEnrich (contacts)
/** Starts one FullEnrich job for a cleared candidate's named people (work emails only). Respects the daily credit limit. */
export async function startEnrich(id: string, f: typeof fetch = fetch, now = new Date()): Promise<string> {
  const s = st(), c = s.candidates.find((x) => x.id === id); if (!c) return "REFUSED: unknown candidate"; if (c.status !== "cleared") return `REFUSED: ${c.id} has not passed due diligence`;
  if (!fullEnrichKey()) { if (c.genericEmail) { c.status = "ready"; save(s); return `${c.id}: no FullEnrich key, using ${c.genericEmail} from its website`; } c.status = "no_contacts"; save(s); return `${c.id}: no FullEnrich key and no address on its website`; }
  if (s.credits.day !== day(now)) s.credits = { day: day(now), used: 0 };
  const people = c.people.filter((p) => !p.email).slice(0, 4); if (!people.length) { c.status = c.genericEmail ? "ready" : "no_contacts"; save(s); return `${c.id}: no named people to look up`; }
  if (s.credits.used + people.length > DAILY_CREDITS()) return `${c.id}: waits for tomorrow (FullEnrich daily limit of ${DAILY_CREDITS()} contacts)`;
  const body = { name: `m.b.a.p. purchasing ${c.id}`, data: people.map((p) => { const [first, ...rest] = p.name.split(/\s+/); return { first_name: first, last_name: rest.join(" "), company_name: c.name, domain: c.domain, enrich_fields: ["contact.work_emails"] }; }) };
  try { const r = await f(`${FE_BASE()}/contact/enrich/bulk`, { method: "POST", headers: { authorization: `Bearer ${fullEnrichKey()}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    const j = await r.json().catch(() => ({})) as any; if (!r.ok || !j?.enrichment_id) { c.enrich = { id: "", at: now.toISOString(), error: `FullEnrich ${r.status}: ${String(j?.message ?? j?.error ?? "").slice(0, 80)}` }; save(s); return `${c.id}: ${c.enrich.error}`; }
    c.enrich = { id: String(j.enrichment_id), at: now.toISOString() }; s.credits.used += people.length; save(s);
    recordUsage({ type: "fullenrich_contacts", agent: "Purchasing contacts", model: "fullenrich", qty: people.length }); return `${c.id}: looking up ${people.length} people`;
  } catch (e) { return `${c.id}: FullEnrich could not be reached (${String(e).slice(0, 60)})`; }
}
/** Reads a finished FullEnrich job. Keeps only DELIVERABLE work emails at the company's own domain. */
export async function collectEnrich(id: string, f: typeof fetch = fetch): Promise<string> {
  const s = st(), c = s.candidates.find((x) => x.id === id); if (!c?.enrich?.id || c.enrich.done) return "nothing to collect";
  try { const r = await f(`${FE_BASE()}/contact/enrich/bulk/${encodeURIComponent(c.enrich.id)}`, { headers: { authorization: `Bearer ${fullEnrichKey()}` }, signal: AbortSignal.timeout(30_000) }); const j = await r.json().catch(() => ({})) as any;
    const status = String(j?.status ?? ""); if (!r.ok) return `${c.id}: FullEnrich ${r.status}`; if (/progress|running|created|pending/i.test(status)) return `${c.id}: still running`;
    const rows: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.datas) ? j.datas : [];
    for (const row of rows) {
      const first = String(row?.input?.first_name ?? row?.contact?.firstname ?? "").toLowerCase(), last = String(row?.input?.last_name ?? row?.contact?.lastname ?? "").toLowerCase();
      const p = c.people.find((x) => { const [a, ...b] = x.name.toLowerCase().split(/\s+/); return a === first && b.join(" ") === last; }); if (!p) continue;
      const emails: { email?: string; status?: string }[] = [...(row?.contact_info?.work_emails ?? []), row?.contact_info?.most_probable_work_email, ...(row?.contact?.emails ?? []), row?.contact?.most_probable_email ? { email: row.contact.most_probable_email, status: row.contact.most_probable_email_status } : null].filter(Boolean);
      const good = emails.find((e) => e?.email && EMAIL.test(e.email) && String(e.status).toUpperCase() === "DELIVERABLE" && sameOrg(e.email, c.domain));
      if (good) { p.email = good.email!.toLowerCase(); p.emailStatus = "DELIVERABLE"; p.via = "fullenrich"; }
    }
    c.enrich.done = true; c.status = c.people.some((p) => p.email) || c.genericEmail ? "ready" : "no_contacts"; save(s);
    return `${c.id}: ${c.people.filter((p) => p.email).length} email(s) found`;
  } catch (e) { return `${c.id}: FullEnrich could not be reached (${String(e).slice(0, 60)})`; }
}

// ------------------------------------------------------------------ outreach (fixed text, code only)
export function outreachText(c: Candidate, to: Person | null): { subject: string; body: string } {
  const hello = to?.name ? `Dear ${to.name.split(/\s+/)[0]},` : "Dear Sir or Madam,", where = c.airports.length ? c.airports.map((a) => `${getAirport(a)?.name ?? a} (${a})`).join(", ") : c.country;
  return { subject: `Jet A-1 supply at ${c.airports.length === 1 ? where : c.country}: m.b.a.p.`,
    body: `${hello}\n\nm.b.a.p. is a Dubai-based aviation fuel marketer serving charter, cargo, humanitarian and mining flights across Africa and Central Asia. We are building our supplier network in ${c.country} and would like to work with ${c.name}${c.airports.length ? ` at ${where}` : ""}.\n\nCould you share:\n- whether you can supply Jet A-1 into-plane (or from your depot) for business and cargo aircraft, and at which airports;\n- your usual payment and supply terms, and how you send price updates;\n- your company registration and, if you have them, your JIG/IATA or airport operating approvals, so we can open a supplier account.\n\nWe will never ask you to change bank details by email.\n\nKind regards,\nMatteo Bevilacqua\nGeneral Manager, m.b.a.p.` };
}
/** Sends (or, in test mode, records) the first email to a ready candidate. Code decides everything here. */
export async function sendOutreach(id: string, now = new Date(), opts: { byOwner?: boolean } = {}): Promise<string> {
  const s = st(), c = s.candidates.find((x) => x.id === id); if (!c) return "REFUSED: unknown candidate";
  if (c.status !== "ready") return `REFUSED: ${c.id} is ${c.status}, not ready to contact`;
  if (!c.dd || (c.dd.verdict !== "pass" && !c.dd.ownerCleared)) return `REFUSED: ${c.id} has not passed due diligence`;
  if (c.outreach?.sent) return `${c.id} was already contacted`;
  const to = [...new Set([...c.people.filter((p) => p.email && sameOrg(p.email, c.domain)).map((p) => p.email!), ...(c.genericEmail ? [c.genericEmail] : [])])].filter((e) => !isSuppressed(e) && !lookalikeOf(e) && sameOrg(e, c.domain)).slice(0, 3);
  if (!to.length) return `REFUSED: ${c.id} has no usable address`;
  if (s.sent.day !== day(now)) s.sent = { day: day(now), n: 0 };
  if (s.sent.n >= DAILY_SENDS()) return `${c.id}: waits for tomorrow (daily limit of ${DAILY_SENDS()} supplier emails)`;
  const first = c.people.find((p) => p.email === to[0]) ?? null, t = outreachText(c, first);
  if (prelaunch()) { c.outreach = { at: now.toISOString(), to, subject: t.subject, sent: false, testOnly: true, why: "test mode (before launch): nothing is sent to suppliers" }; save(s); audit({ type: "purchasing_outreach_test_only", id: c.id, to: to.join(",") }); return `TEST: ${c.id} email to ${to.join(", ")} recorded but NOT sent (test mode).`; }
  const sup = saveSupplier({ name: c.name, category: c.kind as "fuel_supply", country: c.country, airports: c.airports, email: to[0], contactName: first?.name, sourceUrl: c.sources[0], notes: `found by Purchasing ${c.id}; due diligence ${c.dd.verdict}${c.dd.ownerCleared ? " (cleared by the owner)" : ""}` }, "system", now);
  const own = ownerMailbox();
  for (const addr of to) await sendMail({ to: addr, subject: t.subject, body: addr === to[0] ? t.body : outreachText(c, c.people.find((p) => p.email === addr) ?? null).body, kind: "procurement", ref: c.id, from: mailboxOf("procurement"), ...(own ? { bcc: [own] } : {}), gate: { audience: "supplier" } } as any);
  c.outreach = { at: now.toISOString(), to, subject: t.subject, sent: true }; c.status = "contacted"; c.supplierId = sup.ok ? (sup as any).id : undefined; s.sent.n++; save(s);
  audit({ type: "purchasing_outreach", id: c.id, to: to.join(","), byOwner: !!opts.byOwner }); return `${c.id}: email sent to ${to.join(", ")}${own ? " (you are copied)" : ""}.`;
}
/** A reply from a contacted company (called from the supplier mail reader). */
export function noteReply(email: string, now = new Date()): string | null {
  const s = st(), d = emailDomain(email), c = s.candidates.find((x) => x.status === "contacted" && (x.outreach?.to.includes(email.toLowerCase()) || x.domain === d)); if (!c) return null;
  c.status = "replied"; c.reply = { at: now.toISOString() }; save(s); return c.id;
}

// ------------------------------------------------------------------ the owner's controls
export function purchasingView() { const s = st(); return { cfg: s.cfg, lastRun: s.lastRun ?? null, runs: s.runs.slice(-10).reverse(), candidates: [...s.candidates].reverse().slice(0, 300), credits: s.credits, sent: s.sent, limits: { dailySends: DAILY_SENDS(), dailyCredits: DAILY_CREDITS() }, fullEnrich: !!fullEnrichKey(), testMode: prelaunch(), sanctions: (() => { const x = loadSanctions(); return { fetched: x.fetched || null, names: x.names.length, sources: x.sources }; })(), allCountries: africaAndCentralAsia(), highRisk: HIGH_RISK }; }
export function setPurchasing(p: Partial<PurchasingCfg>): string {
  const s = st(), all = africaAndCentralAsia();
  if (p.everyHours !== undefined && !(Number.isInteger(p.everyHours) && p.everyHours >= 1 && p.everyHours <= 168)) return "REFUSED: every 1 to 168 hours";
  if (p.perRun !== undefined && !(Number.isInteger(p.perRun) && p.perRun >= 1 && p.perRun <= 10)) return "REFUSED: 1 to 10 companies per search";
  if (p.countries !== undefined && (!Array.isArray(p.countries) || !p.countries.length || p.countries.some((c) => !all.includes(c)))) return "REFUSED: choose countries from the list";
  s.cfg = { ...s.cfg, ...(p.enabled !== undefined ? { enabled: !!p.enabled } : {}), ...(p.autoSend !== undefined ? { autoSend: !!p.autoSend } : {}), ...(p.everyHours !== undefined ? { everyHours: p.everyHours } : {}), ...(p.perRun !== undefined ? { perRun: p.perRun } : {}), ...(p.countries ? { countries: p.countries } : {}) };
  save(s); return "Purchasing settings saved.";
}
/** The owner decides on a candidate: clear one that is waiting for review, reject one, or send now. */
export async function decideCandidate(id: string, action: "clear" | "reject" | "send" | "recheck", now = new Date()): Promise<string> {
  const s = st(), c = s.candidates.find((x) => x.id === id); if (!c) return "REFUSED: unknown candidate";
  if (action === "reject") { c.status = "rejected"; save(s); return `${c.id} rejected: it will not be contacted.`; }
  if (action === "clear") { if (c.status !== "review" || !c.dd) return `REFUSED: ${c.id} is not waiting for your review`; if (c.dd.checks.some((x) => x.result === "fail")) return "REFUSED: a failed check cannot be cleared"; c.dd.ownerCleared = true; c.status = "cleared"; save(s); return `${c.id} cleared by you. Its contacts are looked up next.`; }
  if (action === "recheck") { if (["contacted", "replied"].includes(c.status)) return `REFUSED: ${c.id} was already contacted`; c.status = "new"; delete c.dd; save(s); const r = await dueDiligence(id, { now }); return `${c.id}: due diligence ${r?.dd?.verdict ?? "?"}.`; }
  return sendOutreach(id, now, { byOwner: true });
}

// ------------------------------------------------------------------ scheduler
/** The owner pressed "Search now": the next scheduler pass runs at once. */
export function forceNextRun() { const s = st(); delete s.lastRun; save(s); }
let running = false;
export async function purchasingIfDue(now = new Date(), o: { ask?: Ask; fetch?: typeof fetch; mx?: (d: string) => Promise<unknown[]> } = {}): Promise<string[]> {
  const s0 = st(); if (!s0.cfg.enabled || running) return []; if (s0.lastRun && now.getTime() - Date.parse(s0.lastRun) < s0.cfg.everyHours * 3600e3) return [];
  if (!llmConfigured() && !o.ask) return []; running = true; const out: string[] = [];
  try {
    { const s = st(); s.lastRun = now.toISOString(); save(s); }
    out.push("sanctions: " + await refreshSanctions(now, o.fetch));
    const s = st(), countries = s.cfg.countries.length ? s.cfg.countries : africaAndCentralAsia(), country = countries[s.next % countries.length]; s.next = (s.next + 1) % countries.length; save(s);
    try { const r = await searchCountry(country, o.ask, now); out.push(`${country}: ${r.added.length} new of ${r.found}`); } catch (e) { out.push(`${country}: search failed`); audit({ type: "purchasing_search_failed", country, error: String(e).slice(0, 120) }); }
    for (const c of st().candidates.filter((x) => x.status === "new").slice(0, 6)) out.push(`${c.id} due diligence: ${(await dueDiligence(c.id, { ...o, now }))?.dd?.verdict}`);
    for (const c of st().candidates.filter((x) => x.enrich?.id && !x.enrich.done)) out.push(await collectEnrich(c.id, o.fetch));
    for (const c of st().candidates.filter((x) => x.status === "cleared" && !x.enrich)) out.push(await startEnrich(c.id, o.fetch, now));
    if (st().cfg.autoSend) for (const c of st().candidates.filter((x) => x.status === "ready" && !x.outreach)) { const r = await sendOutreach(c.id, now); out.push(r); if (/daily limit/.test(r)) break; }
    const review = st().candidates.filter((x) => x.status === "review" && x.dd && Date.parse(x.dd.at) >= now.getTime() - 60_000);
    if (review.length) await tellOwner(`Purchasing: ${review.length} supplier${review.length === 1 ? "" : "s"} wait for your check`, review.map((c) => `${c.id} ${c.name} (${c.country}, ${c.website}):\n${c.dd!.checks.filter((x) => x.result !== "pass").map((x) => `  - ${x.name}: ${x.detail}`).join("\n")}`).join("\n\n") + "\n\nClear or reject them in tellus, Purchasing. Nothing is sent to them until you do.", "purchasing");
  } finally { running = false; }
  audit({ type: "purchasing_run", lines: out.length }); return out;
}
