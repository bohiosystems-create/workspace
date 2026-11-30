// Offline tests: email-on-behalf rules, prospects, care memory/tools, WhatsApp security, FullEnrich guard (mock MCP server).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac } from "node:crypto";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-cs-"));
process.env.REPORT_TO = "owner@mbap.example"; process.env.OWNER_NAME = "Alex";
process.env.OUTREACH_DAILY_CAP = "2"; process.env.FULLENRICH_DAILY_CAP = "3";

const { runCtx } = await import("../src/core/context.js");
const { sendEmailTool, unsubscribeTool } = await import("../src/tools/email.js");
const { saveProspect, listProspects } = await import("../src/tools/prospects.js");
const care = await import("../src/tools/care.js");
const { getSettings } = await import("../src/core/settings.js");
const { resolveDraft, listDrafts } = await import("../src/core/outreach.js");
const wa = await import("../src/core/whatsapp.js");
const { handleWhatsApp } = await import("../src/core/inbound.js");
const { getMemory } = await import("../src/core/memory.js");
const { attachFullEnrich } = await import("../src/core/fullenrich.js");
const { agents } = await import("../src/agents/index.js");

const as = (kind: "internal" | "external" | "system", agentId: any, fn: () => Promise<any>, contactId?: string) =>
  runCtx.run({ session: { id: "t", actor: { kind, contactId }, history: [] }, agentId }, fn);
const run = (t: any, i: any) => t.run(i);
const mails = () => readFileSync(join(process.env.MBAP_DATA_DIR!, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const good = (to: string, kind = "outreach") => ({ to, subject: "Jet fuel supply for your Almaty flights", body: "Hello Dana, I noticed your cargo flights through Almaty. MBAP supplies Jet A-1 into-plane across the region. Would a 15-minute call help?", kind });

// ---- email on the owner's behalf
assert.match(await as("external", "sdr-ae", () => run(sendEmailTool, good("a@b.co"))), /REFUSED.*owner/);
assert.match(await as("system", "sdr-ae", () => run(sendEmailTool, good("a@b.co"))), /REFUSED.*owner/);
assert.equal(getSettings().agents["sdr-ae"].emailMode, "send");
assert.match(await as("internal", "sdr-ae", () => run(sendEmailTool, good("dana@kz-cargo.example"))), /^Sent to dana@/);
let m = mails().at(-1);
assert.equal(m.from, "owner@mbap.example"); assert.deepEqual(m.bcc, ["owner@mbap.example"]); assert.equal(m.kind, "outreach");
assert.ok(m.body.includes("on behalf of Alex") && m.body.includes("unsubscribe"));
assert.match(await as("internal", "sdr-ae", () => run(sendEmailTool, good("dana@kz-cargo.example"))), /already contacted/);          // per-recipient cooldown
assert.match(await as("internal", "sdr-ae", () => run(sendEmailTool, { ...good("x@y.co"), body: "Our buy cost is 1.120 per litre so we can offer a great deal today." })), /internal cost/);
assert.match(await as("internal", "sdr-ae", () => run(sendEmailTool, good("nope"))), /invalid recipient/);
await as("internal", "sdr-ae", () => run(sendEmailTool, good("two@kz.example")));
assert.match(await as("internal", "sdr-ae", () => run(sendEmailTool, good("three@kz.example"))), /daily cold-outreach cap/);          // cap = 2
assert.match(await as("internal", "sdr-ae", () => run(unsubscribeTool, { email: "Dana@KZ-cargo.example", reason: "asked" })), /will not be contacted/);
assert.match(await as("internal", "sdr-ae", () => run(sendEmailTool, good("dana@kz-cargo.example", "reply"))), /unsubscribed/);
// ask-mode agents queue a draft; approving sends it
assert.equal(getSettings().agents.cmo.emailMode, "ask");
const q = await as("internal", "cmo", () => run(sendEmailTool, good("press@media.example", "reply")));
assert.match(q, /Draft DR-.*NOT been sent/);
const id = /DR-[a-f0-9]+/.exec(q)![0];
assert.equal(listDrafts().pending.length, 1);
assert.equal(await resolveDraft(id, true), "sent"); assert.equal(listDrafts().pending.length, 0);
await assert.rejects(resolveDraft(id, true), /not found or already handled/);

// ---- prospects
const pin = { company: "Kazakh Air Cargo", country: "Kazakhstan", segment: "cargo", whyFit: "Operates 5 freighters via Almaty", source: "https://example.com/fleet", contacts: [{ name: "Dana", title: "Head of Flight Ops", email: "dana@kz-cargo.example", source: "fullenrich" }] };
await run(saveProspect, pin); await run(saveProspect, { ...pin, contacts: [{ name: "Dana", source: "fullenrich" }, { name: "Bek", source: "fullenrich" }] });
const pl = JSON.parse(await run(listProspects, {}));
assert.equal(pl.length, 1); assert.equal(pl[0].contacts.length, 2); assert.equal(pl[0].contacts[0].unsubscribed, true);

// ---- customer care: memory, scoping, limits
const fb = { channel: "whatsapp", rating: 6, sentiment: "mixed", themes: ["delivery_timeliness", "communication"], summary: "Uplift was 40 min late; good fuel quality.", quote: "late again", issues: ["late uplift"], followUp: "Call about delays" };
assert.match(await as("external", "customer-care", () => run(care.recordFeedback, { ...fb, customer: "Demo Mining Co" }), "Demo Charter Ltd"), /Saved FB-/);
assert.equal(getMemory("Demo Charter Ltd").feedback.length, 1, "external customer can only write to their own record");
assert.equal(getMemory("Demo Mining Co").feedback.length, 0);
assert.match(await as("external", "customer-care", () => run(care.recordFeedback, fb)), /REFUSED/);                      // unidentified contact
const own = JSON.parse(await as("external", "customer-care", () => run(care.getCustomerMemory, { customer: "Demo Mining Co" }), "Demo Charter Ltd"));
assert.equal(own.customer, "Demo Charter Ltd");
assert.match(await as("external", "customer-care", () => run(care.feedbackInsights, { days: 30 }), "Demo Charter Ltd"), /REFUSED/);
const ins = JSON.parse(await as("internal", "customer-care", () => run(care.feedbackInsights, { days: 30 })));
assert.equal(ins.current.count, 1); assert.equal(ins.current.avgRating, 6); assert.deepEqual(ins.current.themes[0], ["delivery_timeliness", 1]);
await as("internal", "customer-care", () => run(care.updateCustomerProfile, { customer: "Demo Charter Ltd", profile: "Charter operator, values punctual uplift.", preferences: ["WhatsApp", "mornings"] }));
assert.equal(getMemory("Demo Charter Ltd").preferences[0], "WhatsApp");
// outreach: staff only, cadence, cap, opt-out, channel contact required
assert.match(await as("external", "customer-care", () => care.sendFeedbackRequest({ customer: "Demo Mining Co", channel: "email", emailSubject: "x", emailBody: "y".repeat(50) }), "Demo Charter Ltd"), /REFUSED: only MBAP staff/);
process.env.WHATSAPP_FEEDBACK_TEMPLATE = "mbap_feedback";
assert.match(await as("system", "customer-care", () => care.sendFeedbackRequest({ customer: "Demo Mining Co", channel: "whatsapp" })), /sent to Demo Mining Co via whatsapp/);
const wam = readFileSync(join(process.env.MBAP_DATA_DIR!, "wa-outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).at(-1);
assert.equal(wam.type, "template"); assert.equal(wam.template.name, "mbap_feedback"); assert.equal(wam.to, "10000000002");
assert.match(await as("system", "customer-care", () => care.sendFeedbackRequest({ customer: "Demo Mining Co", channel: "whatsapp" })), /wait at least 14 days/);
assert.match(await as("system", "customer-care", () => care.sendFeedbackRequest({ customer: "Demo Charter Ltd", channel: "email", emailSubject: "How are we doing?", emailBody: "Hi Omar, how was your last uplift with us? A 0-10 rating and one comment would be great, thank you." })), /via email/);
assert.equal(mails().at(-1).kind, "care");
// ---- WhatsApp security + opt-out (handled in code, no model call)
const body = Buffer.from(JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: "10000000002", id: "wamid.1", type: "text", text: { body: "STOP" } }, { from: "1", id: "wamid.2", type: "image" }] } }] }] }));
const sig = "sha256=" + createHmac("sha256", "appsecret").update(body).digest("hex");
assert.equal(wa.verifySignature(body, sig, "appsecret"), true);
assert.equal(wa.verifySignature(body, sig.slice(0, -1) + "0", "appsecret"), false);
assert.equal(wa.verifySignature(body, undefined, "appsecret"), false);
assert.equal(wa.verifySignature(body, sig, undefined as any), false);
const inbound = wa.parseInbound(JSON.parse(body.toString())); assert.equal(inbound.length, 1); assert.equal(inbound[0].text, "STOP");
process.env.WHATSAPP_VERIFY_TOKEN = "vt";
assert.equal(wa.verifyHandshake(new URLSearchParams("hub.mode=subscribe&hub.verify_token=vt&hub.challenge=123")), "123");
assert.equal(wa.verifyHandshake(new URLSearchParams("hub.mode=subscribe&hub.verify_token=bad&hub.challenge=123")), null);
await handleWhatsApp("10000000002", "STOP", "wamid.1"); await handleWhatsApp("10000000002", "STOP", "wamid.1"); // duplicate delivery ignored
assert.equal(getMemory("Demo Mining Co").optedOut, true);

// ---- FullEnrich over MCP: allowlist + daily credit cap (mock server)
const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { z } = await import("zod");
const srv = new McpServer({ name: "mock-fullenrich", version: "1" });
const txt = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
srv.tool("search_companies", { query: z.string() }, async ({ query }) => txt(`company results for ${query}`));
srv.tool("export_contacts", { query: z.string() }, async () => txt("csv"));                       // must NOT be exposed
srv.tool("enrich_bulk", { contacts: z.array(z.object({ name: z.string() })) }, async ({ contacts }) => txt(`enriching ${contacts.length}`));
const [ct, st] = InMemoryTransport.createLinkedPair();
await srv.connect(st);
const sdr = agents.find((a) => a.id === "sdr-ae")!; const before = sdr.tools.length;
await attachFullEnrich(agents, ["sdr-ae"], ct);
const names = sdr.tools.slice(before).map((t) => t.name);
assert.deepEqual(names.sort(), ["fullenrich_enrich_bulk", "fullenrich_search_companies"]);
const tool = (n: string) => sdr.tools.find((t) => t.name === n) as any;
assert.match(JSON.stringify(await tool("fullenrich_search_companies").run({ query: "charter Kazakhstan" })), /company results/);
assert.match(JSON.stringify(await tool("fullenrich_enrich_bulk").run({ contacts: [{ name: "a" }, { name: "b" }] })), /enriching 2/);
assert.match(JSON.stringify(await tool("fullenrich_enrich_bulk").run({ contacts: [{ name: "c" }, { name: "d" }] })), /REFUSED: daily enrichment cap \(3/); // 2 used + 2 > 3
assert.match(JSON.stringify(await tool("fullenrich_enrich_bulk").run({ contacts: [{ name: "e" }] })), /enriching 1/);
console.log("care_sales ok"); process.exit(0);
