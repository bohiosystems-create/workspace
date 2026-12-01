// Daily SDR job: market intel, cadence, caps, draft-vs-send, reply handling, phase isolation, and customer-conversation scoping.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-sdr-"));
process.env.REPORT_TO = "owner@mbap.example"; process.env.OWNER_NAME = "Alex";
const D = process.env.MBAP_DATA_DIR!;
const { getSettings } = await import("../src/core/settings.js");
const { saveIntel, listIntel } = await import("../src/core/intel.js");
const { queueProspectOutreach, resolveDraft, listDrafts, isSuppressed } = await import("../src/core/outreach.js");
const ps = await import("../src/core/prospectStore.js");
const { saveProspect, listProspects, prospectsDue, updateProspect } = await import("../src/tools/prospects.js");
const { runCtx } = await import("../src/core/context.js");
const { findLead } = await import("../src/tools/sales.js");
const { orderStatus, createFuelRequest, checkAvailability } = await import("../src/tools/fuel.js");
const { priceCheckTool } = await import("../src/tools/finance.js");
const { reportFormatTools } = await import("../src/tools/reportFormat.js");
const { getPartner } = await import("../src/tools/partners.js");
const { unsubscribeTool } = await import("../src/tools/email.js");
const { phaseAgent, runSdrDaily, runSdrIfDue } = await import("../src/core/sdrJobs.js");
const { fullenrichStatus } = await import("../src/core/fullenrich.js");
const { handleWhatsApp } = await import("../src/core/inbound.js");

const day = (n: number) => new Date(Date.parse("2026-12-01T08:00:00Z") + n * 864e5);
const as = (kind: "internal" | "external" | "system", fn: () => Promise<any>, contactId?: string) => runCtx.run({ session: { id: "t", actor: { kind, contactId }, history: [] }, agentId: "sdr-ae" }, fn);
const run = (t: any, i: any) => t.run(i);
const outbox = () => readFileSync(join(D, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const sdr = getSettings().sdr; Object.assign(sdr, { newPerDay: 2, followupsPerDay: 1, autoSend: false });

// ---- market intel: dedupe by URL, window
const a = saveIntel({ kind: "new_airport", title: "New terminal at Atyrau", summary: "Atyrau opens a new cargo terminal.", url: "https://www.example.com/news/atyrau?utm=1", region: "Kazakhstan", entities: ["Atyrau"] }, "2026-12-01");
assert.equal(saveIntel({ kind: "new_airport", title: "dup", summary: "dup", url: "http://example.com/news/atyrau/", region: "Kazakhstan", entities: [] }, "2026-12-01").duplicate, true);
assert.equal(a.duplicate, false);
saveIntel({ kind: "market_news", title: "Jet fuel shortage in Lagos", summary: "Shortage reported.", url: "https://example.com/lagos", region: "Nigeria", entities: [] }, "2026-10-01");
assert.equal(listIntel(14, undefined, day(0)).length, 1);

// ---- prospects with contacts
const base = { segment: "cargo", whyFit: "Runs charter flights", source: "fullenrich" };
const withContacts = (company: string, n: number) => run(saveProspect, { ...base, company, country: "Kazakhstan", contacts: [{ name: "Dana " + n, email: `dana${n}@${company.toLowerCase()}.example`, phone: `+7701000000${n}`, source: "fullenrich" }] });
await withContacts("Alpha", 1); await withContacts("Beta", 2); await withContacts("Gamma", 3);
const pr = (c: string) => ps.loadProspects().find((p) => p.company === c)!;
const body = "Hi Dana, I saw Alpha added a cargo route via Atyrau. MBAP supplies Jet A-1 into-plane across the region. Would a 15-minute call make sense?";
const q = (company: string, over: any = {}, now = day(0)) => queueProspectOutreach({ prospectId: pr(company).id, channel: "email", contact: pr(company).contacts[0].email!, subject: "Jet A-1 for your Atyrau flights", body, kind: "first", ...over }, now);

// draft mode: nothing is sent
assert.match(await q("Alpha"), /Draft DR-.* queued/);
assert.equal(listDrafts().pending.length, 1);
await assert.rejects(async () => outbox(), /ENOENT/);                                              // no email was sent
assert.match(await q("Alpha"), /already waiting for approval/);
assert.match(await q("Beta", { contact: "stranger@evil.example" }), /not saved on this prospect/);   // recipient must be a saved contact
assert.match(await q("Beta", { body: "Our buy cost is 1.120 so we can give you a deal today." }), /internal cost/);
assert.match(await q("Beta", { prospectId: "PR-nope" }), /unknown prospect/);
// WhatsApp: always a draft with a click-to-chat link, even if auto-send is on
sdr.autoSend = true;
const wa = await q("Beta", { channel: "whatsapp", contact: pr("Beta").contacts[0].phone, body: "Hi Dana, MBAP supplies Jet A-1 across Central Asia. Open to a quick chat?" });
assert.match(wa, /Draft DR-.*whatsapp/);
const waDraft = listDrafts().pending.find((d) => d.channel === "whatsapp")!;
assert.ok(waDraft.waLink!.startsWith("https://wa.me/77010000002?text=") && decodeURIComponent(waDraft.waLink!).includes("Reply STOP"));
sdr.autoSend = false;
// cap: newPerDay = 2 (Alpha draft + Beta WA draft used it)
assert.match(await q("Gamma"), /cap \(2\) is reached/);
assert.match(await q("Gamma", {}, day(1)), /Draft DR-/);                                           // next day resets
// approving an email draft sends it, from the owner, with footer, and records the touch
const alphaDraft = listDrafts().pending.find((d) => d.prospectId === pr("Alpha").id)!;
assert.equal(await resolveDraft(alphaDraft.id, true), "sent");
const m = outbox().at(-1); assert.equal(m.to, "dana1@alpha.example"); assert.equal(m.from, "owner@mbap.example"); assert.ok(m.body.includes("on behalf of Alex") && m.body.includes("unsubscribe"));
assert.equal(pr("Alpha").status, "contacted"); assert.equal(pr("Alpha").touches.length, 1);
assert.equal(await resolveDraft(waDraft.id, true), "sent");                                         // WhatsApp: owner marks it sent after sending by hand
assert.equal(outbox().length, 1, "WhatsApp is never sent through the mail path");
assert.equal(pr("Beta").touches[0].channel, "whatsapp");
// cadence: follow-up 1 after 4 days, follow-up 2 nine days later, then stop
const t0 = Date.parse(pr("Alpha").touches[0].date), at = (n: number) => new Date(t0 + n * 864e5);
assert.equal(ps.dueForFollowup(at(3)).some((p) => p.company === "Alpha"), false);
assert.equal(ps.dueForFollowup(at(4)).some((p) => p.company === "Alpha"), true);
assert.match(await q("Alpha", { kind: "followup" }, at(3)), /not due until 4 days/);
assert.match(await q("Alpha", { kind: "first" }, at(5)), /already contacted/);
sdr.followupsPerDay = 5;
assert.match(await q("Alpha", { kind: "followup", body: "Hi Dana, one more idea: our Atyrau supply covers night arrivals. Worth 15 minutes?" }, at(5)), /Draft DR-/);
const fu = listDrafts().pending.find((d) => d.kind === "followup")!;
await resolveDraft(fu.id, true);
assert.equal(pr("Alpha").touches.length, 2);
const t1 = Date.parse(pr("Alpha").touches[1].date);
assert.equal(ps.dueForFollowup(new Date(t1 + 8 * 864e5)).some((p) => p.company === "Alpha"), false);
assert.equal(ps.dueForFollowup(new Date(t1 + 9 * 864e5)).some((p) => p.company === "Alpha"), true);
// auto-send on: emails go straight out (and still obey every rule)
sdr.autoSend = true; sdr.newPerDay = 5;
const before = outbox().length;
assert.match(await q("Gamma", {}, day(2)), /already waiting for approval/);
for (const d of listDrafts().pending.filter((x) => x.prospectId === pr("Gamma").id)) await resolveDraft(d.id, false);
assert.match(await q("Gamma", {}, day(3)), /^Sent first email to Dana 3/);
assert.equal(outbox().length, before + 1); assert.equal(pr("Gamma").touches.length, 1);
sdr.autoSend = false;

// ---- replies and opt-outs stop everything
ps.markReplied({ email: "dana3@gamma.example" }, "replied");
assert.equal(pr("Gamma").status, "replied");
assert.equal(ps.dueForFollowup(day(60)).some((p) => p.company === "Gamma"), false);
assert.match(await q("Gamma", { kind: "followup" }, day(60)), /prospect is replied/);
await handleWhatsApp("+77010000002", "STOP", "wamid.x1");                                             // Beta opts out on WhatsApp
assert.equal(pr("Beta").status, "do_not_contact"); assert.equal(isSuppressed("wa:77010000002"), true);
// no response after 3 touches
const all = ps.loadProspects(); const al = all.find((p) => p.company === "Alpha")!; al.touches.push({ ...al.touches[0], kind: "followup" }); ps.saveProspects(all);
assert.equal(ps.sweepNoResponse(new Date(Date.parse(al.touches[2].date) + 10 * 864e5)), 1);
assert.equal(pr("Alpha").status, "no_response");

// ---- phase isolation: what each phase of the daily job may touch
const names = (ph: any) => phaseAgent(ph).tools.map((t) => t.name);
assert.ok(names("research").includes("save_market_item") && !names("research").includes("queue_outreach") && !names("research").includes("save_prospect") && phaseAgent("research").webSearch);
assert.ok(names("discovery").includes("save_prospect") && !names("discovery").includes("queue_outreach") && !names("discovery").includes("save_market_item"));
assert.ok(names("outreach").includes("queue_outreach") && !names("outreach").includes("save_market_item") && !names("outreach").includes("send_email") && phaseAgent("outreach").webSearch !== true);
for (const ph of ["research", "discovery", "outreach"] as const) assert.ok(!names(ph).includes("send_email") && !names(ph).includes("crm_upsert_lead"), ph);
// the job: three phases, FullEnrich missing => discovery skipped, failures isolated
const seen: string[] = [];
fullenrichStatus.connected = false;
let r = await runSdrDaily(day(5), (async (agent: any, _s: any, prompt: string) => { seen.push(prompt.slice(0, 30)); return { text: "ok" }; }) as any);
assert.equal(seen.length, 2); assert.match(r.phases.discovery, /Skipped/);
fullenrichStatus.connected = true;
r = await runSdrDaily(day(5), (async (agent: any) => { if (agent.webSearch && agent.webSearchUses === 25) throw new Error("search down"); return { text: "fine" }; }) as any);
assert.match(r.phases.research, /Failed: search down/); assert.equal(r.phases.discovery, "fine"); assert.equal(r.phases.outreach, "fine");
// scheduling: off by default, respects time and once-a-day
sdr.enabled = false; assert.equal(await runSdrIfDue(day(5), false, (async () => ({ text: "x" })) as any), null);
sdr.enabled = true; sdr.time = "23:59"; assert.equal(await runSdrIfDue(new Date("2026-12-05T08:00:00Z"), false, (async () => ({ text: "x" })) as any), null);
sdr.time = "06:00"; assert.ok(await runSdrIfDue(new Date("2026-12-05T08:00:00Z"), false, (async () => ({ text: "x" })) as any));
assert.equal(await runSdrIfDue(new Date("2026-12-05T09:00:00Z"), false, (async () => ({ text: "x" })) as any), null, "only once per day");

// ---- customer conversations can't reach internal data
const ext = (fn: () => Promise<any>, who?: string) => as("external", fn, who);
assert.match(await ext(() => run(listProspects, {})), /REFUSED/);
assert.match(await ext(() => run(prospectsDue, {})), /REFUSED/);
assert.match(await ext(() => run(updateProspect, { id: pr("Alpha").id, status: "do_not_contact" })), /REFUSED/);
assert.match(await ext(() => run(saveProspect, { ...base, company: "X", country: "Y", contacts: [] })), /REFUSED/);
assert.match(await ext(() => run(findLead, { query: "Demo" })), /REFUSED/);
assert.match(await ext(() => run(getPartner, { query: "Demo" })), /REFUSED/);
assert.match(await ext(() => run(unsubscribeTool, { email: "a@b.co", reason: "x" })), /REFUSED/);
assert.equal(JSON.parse(await ext(() => run(orderStatus, { orderId: "FO-2001" }), "Demo Mining Co")).found, false);     // someone else's order
assert.equal(JSON.parse(await ext(() => run(orderStatus, { orderId: "FO-2001" }), "Demo Charter Ltd")).found !== false, true);
assert.match(await ext(() => run(createFuelRequest, { customer: "Demo Charter Ltd", product: "jet-a1", litres: 1000, airport: "OMDB", window: "w", urgent: false })), /could not identify you/);
const stock = JSON.parse(await ext(() => run(checkAvailability, { product: "jet-a1", litres: 1000 }))); assert.ok(stock.every((s: any) => !("available" in s)));
const pc = JSON.parse(await ext(() => run(priceCheckTool, { pricePerLitre: 1.15, litres: 1000, contractYear: "Y1" })));
assert.deepEqual(Object.keys(pc).sort(), ["listPrice", "pricePerLitre", "status"]); assert.ok(!JSON.stringify(pc).includes("1.12"));
const [get, set] = reportFormatTools("sdr-ae");
assert.match(String(await ext(() => (set as any).run({ newFormat: "x".repeat(40) }))), /REFUSED/);
assert.match(String(await ext(() => (get as any).run({}))), /REFUSED/);
assert.match(String(await as("internal", () => (get as any).run({}))), /Sales report/);
// ---- regulatory watch
const { saveRegulatoryWave, saveMarketItem, listMarketIntel } = await import("../src/tools/intel.js");
const intel = await import("../src/core/intel.js");
const { runRegulatoryWatch, runRegWatchIfDue, alertOwner, sdrSummary } = await import("../src/core/sdrJobs.js");
const wave = (o: any = {}) => ({ title: "Kenya opens jet fuel imports to licensed marketers", summary: "Kenya's regulator will license private jet fuel importers from 15 Dec.", url: "https://example.go.ke/notice-1", jurisdiction: "Kenya", effectiveDate: "2026-12-15", impact: "opportunity", urgency: "immediate", affected: ["Kenyan charter operators", "Nairobi cargo"], opportunityForMbap: "Operators lose single-supplier lock-in: offer import-backed supply.", confidence: "high", ...o });
assert.match(await run(saveRegulatoryWave, wave()), /^Saved MI-/);
assert.match(await run(saveRegulatoryWave, wave()), /Already recorded/);
await run(saveRegulatoryWave, wave({ url: "https://example.com/rumour", title: "Rumour: Chad fuel tax", confidence: "low" }));
await run(saveRegulatoryWave, wave({ url: "https://example.com/later", title: "Ghana tax review", urgency: "30_days" }));
await run(saveRegulatoryWave, wave({ url: "https://example.com/neutral", title: "Peru rule", impact: "neutral" }));
await run(saveRegulatoryWave, wave({ url: "https://example.com/threat", title: "UAE re-export licence tightened", impact: "threat", jurisdiction: "UAE" }));
assert.deepEqual(intel.pendingAlerts().map((w) => w.title).sort(), ["Kenya opens jet fuel imports to licensed marketers", "UAE re-export licence tightened"]);
assert.equal(JSON.parse(await run(listMarketIntel, { days: 7, kind: "regulation" })).find((w: any) => w.title.startsWith("Kenya")).reg.urgency, "immediate");
// customers can never plant or read waves
for (const [t, i] of [[saveRegulatoryWave, wave({ url: "https://evil.example/x" })], [saveMarketItem, { kind: "market_news", title: "x", summary: "y", url: "https://evil.example/y", region: "z", entities: [] }], [listMarketIntel, { days: 7 }]] as any[]) assert.match(await ext(() => run(t, i)), /REFUSED/);
assert.equal(intel.listIntel(7).some((x) => x.url.includes("evil.example")), false);
// phase isolation for the regulatory watch
const rw = phaseAgent("regwatch"); const rwn = rw.tools.map((t) => t.name);
assert.ok(rw.webSearch && rwn.includes("save_regulatory_wave") && !rwn.includes("queue_outreach") && !rwn.includes("save_prospect") && !rwn.includes("save_market_item") && !rwn.includes("send_email"));
assert.ok(names("research").includes("save_regulatory_wave"));
// the alert email goes to the owner, once
assert.equal(await alertOwner(intel.pendingAlerts(), day(6)), true);
const alert = outbox().at(-1); assert.equal(alert.to, "owner@mbap.example"); assert.equal(alert.kind, "report"); assert.match(alert.subject, /regulatory alert: Kenya opens jet fuel imports/); assert.match(alert.subject, /\(\+1\)/);
assert.ok(alert.body.includes("https://example.go.ke/notice-1") && alert.body.includes("Operators lose single-supplier") && alert.body.includes("not legal advice"));
assert.equal(intel.pendingAlerts().length, 0);
// the watch job: stub model records a fresh wave in the scan phase; outreach phase is told which waves to ride
const calls: { phase: string; prompt: string }[] = [];
const stub = (async (agent: any, sess: any, prompt: string) => {
  const phase = sess.id.split("-")[1]; calls.push({ phase, prompt });
  if (phase === "regwatch") await as("system", () => run(saveRegulatoryWave, wave({ url: "https://example.org/uzb", title: "Uzbekistan ends jet fuel monopoly", jurisdiction: "Uzbekistan", affected: ["Tashkent charter"] })));
  return { text: phase };
}) as any;
const wr = await runRegulatoryWatch(day(7), stub);
assert.deepEqual(calls.map((c) => c.phase), ["regwatch", "wave"]);
assert.equal(wr.new, 1); assert.equal(wr.alerted, true);
assert.ok(calls[1].prompt.includes("WAVE MODE") && calls[1].prompt.includes("Uzbekistan ends jet fuel monopoly") && !calls[1].prompt.includes("Kenya opens"), "only the new wave is ridden");
assert.match(outbox().at(-1).subject, /Uzbekistan ends jet fuel monopoly/);
// no owner email => nothing is marked alerted (it will be retried), no outreach
getSettings().ownerEmail = ""; await run(saveRegulatoryWave, wave({ url: "https://example.org/mali", title: "Mali licence change", jurisdiction: "Mali" }));
calls.length = 0; const w2 = await runRegulatoryWatch(day(8), (async (a: any, s: any) => ({ text: "ok" })) as any);
assert.equal(w2.alerted, false); assert.equal(intel.pendingAlerts().length, 1);
getSettings().ownerEmail = "owner@mbap.example";
// a failing scan does not break alerting of what is already pending
const w3 = await runRegulatoryWatch(day(9), (async (a: any, s: any) => { if (s.id.includes("regwatch")) throw new Error("search down"); return { text: "ok" }; }) as any);
assert.match(w3.scan, /Failed: search down/); assert.equal(w3.alerted, true); assert.equal(intel.pendingAlerts().length, 0);
// scheduling: every N hours, only when the SDR is on and watchHours > 0
const never = (async () => ({ text: "x" })) as any;
sdr.enabled = false; assert.equal(await runRegWatchIfDue(day(10), false, never), null);
sdr.enabled = true; sdr.watchHours = 0; assert.equal(await runRegWatchIfDue(day(10), false, never), null);
sdr.watchHours = 4; sdr.lastWatch = undefined;
const t10 = new Date("2026-12-12T08:00:00Z");
assert.ok(await runRegWatchIfDue(t10, false, never));
assert.equal(await runRegWatchIfDue(new Date(t10.getTime() + 3 * 3600e3), false, never), null, "not before 4 hours");
assert.ok(await runRegWatchIfDue(new Date(t10.getTime() + 4 * 3600e3 + 1), false, never));
sdr.enabled = false; assert.ok(await runRegWatchIfDue(t10, true, never), "run-now ignores the schedule");
assert.ok(sdrSummary().waves.length >= 5 && sdrSummary().lastWatch);
console.log("sdr ok"); process.exit(0);
