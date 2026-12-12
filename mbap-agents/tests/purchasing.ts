// Purchasing: supplier search, due diligence before any contact, FullEnrich contacts, outreach (never in test mode). All mocked: no network.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-buy-"));
Object.assign(process.env, { REPORT_TO: "owner@mbap.example", OWNER_MAILBOX: "owner@mbap.example", AGENT_MAILBOXES: "procurement=procurement@mbap.example", FULLENRICH_API_KEY: "fe-test", PURCHASING_DAILY_SENDS: "2", FULLENRICH_DAILY_CREDITS: "5" });
for (const k of ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MAIL_SENDER", "PRELAUNCH", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY"]) delete process.env[k];
const PU = await import("../src/core/purchasing.js");
const P = await import("../src/core/procurement.js");
const D = process.env.MBAP_DATA_DIR!;
const outbox = () => { try { return readFileSync(join(D, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
const T0 = new Date("2026-12-14T06:00:00Z");

// ---------------------------------------------------------------- sanctions lists
const OFAC = `36,"AEROCARIBBEAN AIRLINES",-0- ,"CUBA",-0- \n2674,"SHADOW FUELS TRADING LLC",-0- ,"SDGT"\n` + Array.from({ length: 1100 }, (_, i) => `${9000 + i},"FILLER ENTITY ${i}",-0- ,"X"`).join("\n");
const UN = `<CONSOLIDATED_LIST><ENTITIES>${Array.from({ length: 310 }, (_, i) => `<ENTITY><FIRST_NAME>UN FILLER ${i}</FIRST_NAME></ENTITY>`).join("")}<ENTITY><FIRST_NAME>DARK PETROLEUM</FIRST_NAME><ALIAS_NAME>DARK PETRO AVIATION</ALIAS_NAME></ENTITY></ENTITIES><INDIVIDUALS><INDIVIDUAL><FIRST_NAME>IVAN</FIRST_NAME><SECOND_NAME>BADGUY</SECOND_NAME></INDIVIDUAL></INDIVIDUALS></CONSOLIDATED_LIST>`;
const rdapAge: Record<string, string> = { "savannafuel.example": "2009-03-01T00:00:00Z", "brandnew.example": "2026-10-01T00:00:00Z", "dark-petro.example": "2010-01-01T00:00:00Z", "kaz-avia.example": "2012-01-01T00:00:00Z", "sudan-avfuel.example": "2011-01-01T00:00:00Z", "tashjet.example": "2008-05-01T00:00:00Z" };
let feCalls: any[] = [];
const net = (async (url: any, init?: any) => {
  const u = String(url);
  if (u.includes("ofac")) return new Response(OFAC); if (u.includes("un.org")) return new Response(UN);
  if (u.startsWith("https://rdap.org/domain/")) { const d = decodeURIComponent(u.split("/").pop()!); return rdapAge[d] ? new Response(JSON.stringify({ events: [{ eventAction: "registration", eventDate: rdapAge[d] }] })) : new Response("{}", { status: 404 }); }
  if (u.endsWith("/contact/enrich/bulk")) { feCalls.push(JSON.parse(init.body)); assert.equal(init.headers.authorization, "Bearer fe-test"); return new Response(JSON.stringify({ enrichment_id: "enr-" + feCalls.length })); }
  if (u.includes("/contact/enrich/bulk/")) return new Response(JSON.stringify({ status: "FINISHED", data: [
    { input: { first_name: "Amina", last_name: "Otieno" }, contact_info: { most_probable_work_email: { email: "amina.otieno@savannafuel.example", status: "DELIVERABLE" }, work_emails: [{ email: "amina.otieno@savannafuel.example", status: "DELIVERABLE" }] } },
    { input: { first_name: "John", last_name: "Kamau" }, contact_info: { work_emails: [{ email: "john@gmail.com", status: "DELIVERABLE" }, { email: "j.kamau@savannafuel.example", status: "HIGH_PROBABILITY" }] } }] }));
  throw new Error("unexpected fetch " + u);
}) as typeof fetch;
const mx = async (d: string) => (d === "nomail.example" ? [] : [{ exchange: "mx." + d, priority: 10 }]);
assert.match(await PU.refreshSanctions(T0, net), /OFAC SDN, UN consolidated/);
assert.equal(await PU.refreshSanctions(new Date(T0.getTime() + 3600e3), net), "fresh", "once a day");
assert.equal(PU.sanctionsHit("Shadow Fuels Trading").result, "fail", "legal suffixes do not hide a listed name");
assert.equal(PU.sanctionsHit("Dark Petro Aviation Ltd").result, "fail", "UN aliases count");
assert.equal(PU.sanctionsHit("Dark Petroleum Services Kenya").result, "review", "a listed name inside another name: the owner decides");
assert.equal(PU.sanctionsHit("Ivan Badguy").result, "fail", "people too");
assert.equal(PU.sanctionsHit("Savanna Aviation Fuel").result, "pass");

// ---------------------------------------------------------------- search: the AI's list is data, code keeps only what checks out
const companies = { companies: [
  { name: "Savanna Aviation Fuel Ltd", website: "https://www.savannafuel.example/about", airports: ["HKJK", "FAOR", "ZZZZ"], kind: "depot_into_plane", summary: "Into-plane at Nairobi.", sourceUrl: "https://news.example/savanna", generalEmail: "info@savannafuel.example", people: [{ name: "Amina Otieno", title: "Commercial Manager" }, { name: "John Kamau", title: "Sales" }, { name: "Mononym" }] },
  { name: "No Website Fuels", website: null, airports: ["HKJK"] },
  { name: "Brand New Jet Fuel", website: "brandnew.example", airports: ["HKMO"], generalEmail: "sales@other.example" },
  { name: "Dark Petro Aviation", website: "https://dark-petro.example", airports: ["HKJK"] },
  { name: "Gmail Jet", website: "https://gmail.com", airports: ["HKJK"] },
  { name: "Mail-less Fuel", website: "https://nomail.example", airports: ["HKJK"] },
] };
const asks: string[] = [];
const ask = async (prompt: string, o: any) => { asks.push(o.agent); assert.ok(o.webSearch > 0, "the search and the web check use web search");
  if (o.agent === "Purchasing search") return { text: "Here you go: " + JSON.stringify(prompt.includes("Kenya") ? companies : prompt.includes("Uzbekistan") ? { companies: [{ name: "Tashkent Jet Services", website: "https://tashjet.example", airports: ["UTTT"], generalEmail: "info@tashjet.example", people: [{ name: "Dilshod Karimov", title: "Commercial Director" }] }] } : { companies: [{ name: "Kaz Avia Fuel", website: "https://kaz-avia.example", airports: ["UAAA", "HKJK"], people: [] }] }), citations: [{ url: "https://cite.example/1" }] };
  if (prompt.includes("Dark Petro") || prompt.includes("Mail-less") || prompt.includes("Tashkent")) return { text: JSON.stringify({ realCompany: true, concerns: [], verdict: "clear" }), citations: [] };
  if (prompt.includes("Savanna")) return { text: JSON.stringify({ realCompany: true, concerns: [], verdict: "clear", note: "JIG member, airport listing found" }), citations: [] };
  return { text: JSON.stringify({ realCompany: null, concerns: [{ summary: "a 2025 fake fuel offer report", url: "https://scam.example" }], verdict: "concerns" }), citations: [] }; };
P.saveSupplier({ name: "Known Kenya Fuels", category: "fuel_supply", country: "Kenya", airports: ["HKJK"], email: "desk@gmail-not.example" }, "internal", T0);
PU.setPurchasing({ perRun: 6 }); const r = await PU.searchCountry("Kenya", ask, T0);
assert.deepEqual(r.added.map((c) => c.name), ["Savanna Aviation Fuel Ltd", "Brand New Jet Fuel", "Dark Petro Aviation", "Gmail Jet", "Mail-less Fuel"], "no website: dropped");
const sav = r.added[0];
assert.deepEqual([sav.domain, sav.website, sav.airports, sav.genericEmail, sav.people.map((p) => p.name)], ["savannafuel.example", "https://savannafuel.example", ["HKJK"], "info@savannafuel.example", ["Amina Otieno", "John Kamau"]], "only Kenyan airports; only full names");
assert.ok(sav.sources.includes("https://news.example/savanna") && sav.sources.includes("https://cite.example/1"));
assert.equal(r.added[1].genericEmail, undefined, "an address at another domain is not the company's");
assert.equal((await PU.searchCountry("Kenya", ask, T0)).added.length, 0, "the same companies are not added twice");
const kz = await PU.searchCountry("Kazakhstan", ask, T0); assert.deepEqual(kz.added[0].airports, ["UAAA"], "Kazakh airports only");

// ---------------------------------------------------------------- due diligence before anyone is contacted
const dd = (id: string) => PU.dueDiligence(id, { ask, fetch: net, mx, now: T0 });
const ok = (await dd(sav.id))!; assert.equal(ok.dd!.verdict, "pass", JSON.stringify(ok.dd!.checks)); assert.equal(ok.status, "cleared");
const byName = (n: string) => PU.purchasingView().candidates.find((c) => c.name === n)!;
const nw = (await dd(byName("Brand New Jet Fuel").id))!; assert.equal(nw.dd!.verdict, "fail"); assert.ok(nw.dd!.checks.some((c) => c.name === "Domain age" && c.result === "fail"), "a domain under a year old fails");
const dk = (await dd(byName("Dark Petro Aviation").id))!; assert.equal(dk.status, "failed"); assert.ok(dk.dd!.checks.some((c) => /Sanctions/.test(c.name) && c.result === "fail"), "sanctioned: failed even when the AI says clear");
const gm = (await dd(byName("Gmail Jet").id))!; assert.ok(gm.dd!.checks.some((c) => c.name === "Company domain" && c.result === "fail"));
const nm = (await dd(byName("Mail-less Fuel").id))!; assert.ok(nm.dd!.checks.some((c) => c.name === "Can receive email" && c.result === "fail"));
const kc = (await dd(kz.added[0].id))!; assert.equal(kc.dd!.verdict, "review", "AI concerns: waits for the owner"); assert.match(kc.dd!.checks.find((c) => c.name === "Web check (AI)")!.detail, /fake fuel offer/);
assert.match(await PU.decideCandidate(dk.id, "clear"), /REFUSED/, "a failed check cannot be cleared");
assert.match(await PU.sendOutreach(kc.id, T0), /REFUSED/, "nothing is sent before the checks pass");
// a high-risk country always waits
const hr = await PU.searchCountry("Sudan", async (p, o) => o.agent === "Purchasing search" ? { text: JSON.stringify({ companies: [{ name: "Sudan Avfuel", website: "https://sudan-avfuel.example", airports: ["HSSK"] }] }), citations: [] } : { text: JSON.stringify({ realCompany: true, concerns: [], verdict: "clear" }), citations: [] }, T0);
const hc = (await PU.dueDiligence(hr.added[0].id, { ask: async () => ({ text: JSON.stringify({ realCompany: true, concerns: [], verdict: "clear" }), citations: [] }), fetch: net, mx, now: T0 }))!;
assert.equal(hc.dd!.verdict, "review"); assert.ok(hc.dd!.checks.some((c) => c.name === "High-risk country"));

// ---------------------------------------------------------------- FullEnrich: only DELIVERABLE work emails at the company's own domain
assert.match(await PU.startEnrich(sav.id, net, T0), /looking up 2 people/);
assert.deepEqual(feCalls[0].data.map((x: any) => [x.first_name, x.last_name, x.domain, x.enrich_fields.join()]), [["Amina", "Otieno", "savannafuel.example", "contact.work_emails"], ["John", "Kamau", "savannafuel.example", "contact.work_emails"]]);
assert.match(await PU.startEnrich(kc.id, net, T0), /REFUSED/, "no lookup before due diligence passes");
assert.match(await PU.collectEnrich(sav.id, net), /1 email/);
const s1 = byName("Savanna Aviation Fuel Ltd"); assert.equal(s1.status, "ready"); assert.deepEqual(s1.people.map((p) => p.email ?? null), ["amina.otieno@savannafuel.example", null], "gmail and 'high probability' are not used");
assert.equal(PU.purchasingView().credits.used, 2);

// ---------------------------------------------------------------- outreach: never in test mode; then code-written, owner copied, capped
process.env.PRELAUNCH = "1"; const n0 = outbox().length;
assert.match(await PU.sendOutreach(sav.id, T0), /^TEST: .* NOT sent/); assert.equal(outbox().length, n0, "test mode: nothing leaves"); assert.equal(byName("Savanna Aviation Fuel Ltd").outreach!.testOnly, true);
assert.equal(P.listSuppliers().some((x) => x.name === "Savanna Aviation Fuel Ltd"), false, "test mode: not even added as a prospect");
delete process.env.PRELAUNCH;
{ const { loadJson, saveJson } = await import("../src/core/persist.js"); const st = loadJson<any>("purchasing", {}); delete st.candidates.find((c: any) => c.id === sav.id).outreach; saveJson("purchasing", st); }
const sent = await PU.sendOutreach(sav.id, T0); assert.match(sent, /email sent to amina\.otieno@savannafuel\.example, info@savannafuel\.example \(you are copied\)/);
const ob = outbox().slice(n0); assert.equal(ob.length, 2); assert.deepEqual(ob[0].bcc, ["owner@mbap.example"]); assert.match(ob[0].body, /^Dear Amina,/); assert.match(ob[1].body, /^Dear Sir or Madam,/);
for (const m of ob) { assert.doesNotMatch(m.body, /USD|\$|price of|per litre|Q-\d/i, "no prices, no clients"); assert.match(m.body, /never ask you to change bank details/); assert.match(m.subject, /Nairobi|Jomo|HKJK|Kenya/); }
assert.match(await PU.sendOutreach(sav.id, T0), /REFUSED|already/, "never twice");
const sup = P.listSuppliers().find((x) => x.name === "Savanna Aviation Fuel Ltd")!; assert.equal(sup.status, "prospect"); assert.equal(sup.email, "amina.otieno@savannafuel.example");
assert.equal(PU.noteReply("amina.otieno@savannafuel.example", T0), sav.id); assert.equal(byName("Savanna Aviation Fuel Ltd").status, "replied");
// the owner's decisions
assert.match(await PU.decideCandidate(kc.id, "clear"), /cleared by you/); assert.equal(byName("Kaz Avia Fuel").status, "cleared");
assert.match(await PU.decideCandidate(nm.id, "reject"), /rejected/);
// settings
assert.match(PU.setPurchasing({ countries: ["Atlantis"] }), /REFUSED/); assert.match(PU.setPurchasing({ everyHours: 0 }), /REFUSED/); assert.match(PU.setPurchasing({ everyHours: 12, countries: ["Kenya", "Uzbekistan"] }), /saved/);
assert.deepEqual(PU.purchasingView().cfg.countries, ["Kenya", "Uzbekistan"]);

// ---------------------------------------------------------------- the scheduled run, end to end, with the daily email limit
{ const { loadJson, saveJson } = await import("../src/core/persist.js"); const st = loadJson<any>("purchasing", {}); st.candidates = []; st.next = 1; delete st.lastRun; st.sent = { day: "", n: 0 }; saveJson("purchasing", st); }
feCalls = []; const T1 = new Date("2026-12-15T06:00:00Z"); const before = outbox().length;
const run = await PU.purchasingIfDue(T1, { ask, fetch: net, mx }); assert.ok(run.some((l) => /Uzbekistan: 1 new/.test(l)), run.join("\n"));
assert.ok(run.some((l) => /due diligence: pass/.test(l)) && run.some((l) => /looking up/.test(l)));
assert.equal((await PU.purchasingIfDue(new Date(T1.getTime() + 3600e3), { ask, fetch: net, mx })).length, 0, "not again for 12 hours");
const run2 = await PU.purchasingIfDue(new Date(T1.getTime() + 13 * 3600e3), { ask, fetch: net, mx }); assert.ok(run2.some((l) => /email sent/.test(l)), run2.join("\n"));
assert.ok(outbox().length > before);
PU.setPurchasing({ enabled: false }); PU.forceNextRun(); assert.equal((await PU.purchasingIfDue(T1, { ask, fetch: net, mx })).length, 0, "off: nothing runs");
assert.ok(asks.includes("Purchasing due diligence"));
console.log("purchasing ok");
