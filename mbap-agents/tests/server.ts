// Starts the real server on a random port with a temp data dir; exercises auth, agent selection, settings and report-format editing (no LLM calls).
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-"));
process.env.MBAP_API_TOKEN = "t0k-0123456789abcdef0123456789abcdef";
process.env.PORT = String(20000 + Math.floor(Math.random() * 10000));
const srv = await import("../src/server.js");
await new Promise((r) => setTimeout(r, 300));
const base = `http://localhost:${process.env.PORT}`;
const call = (path: string, body?: unknown, auth = true) =>
  fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: { ...(auth ? { authorization: "Bearer t0k-0123456789abcdef0123456789abcdef" } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

assert.equal((await call("/api/state", undefined, false)).status, 401);
const ui = await fetch(base + "/tellus1"); assert.equal(ui.status, 200); assert.match(await ui.text(), /<h1>tellus<\/h1>/); assert.equal(ui.headers.get("x-robots-tag"), "noindex, nofollow");
{ const home = await fetch(base + "/"); assert.equal(home.status, 200); const h = await home.text(); assert.match(h, /MBAP Systems Consulting/); assert.doesNotMatch(h, /tellus1|Log in/, "the public site does not link to the panel"); assert.doesNotMatch(h, /tellus<\/h1>/, "the panel is not on the home page");
  assert.match(home.headers.get("content-security-policy")!, /fonts\.googleapis\.com/); const qp = await fetch(base + "/quote"); assert.equal(qp.status, 200); assert.match(await qp.text(), /id="quote-form"/); assert.equal((await fetch(base + "/quote.html")).status, 200);
  assert.equal((await fetch(base + "/assets/css/style.css")).headers.get("content-type"), "text/css; charset=utf-8"); assert.equal((await fetch(base + "/assets/fonts/mbap-button.woff2")).status, 200);
  for (const bad of ["/README.md", "/assets/", "/assets/nothing.png", "/%2e%2e/package.json", "/..%2fpackage.json", "/assets/..%2f..%2fpackage.json", "/site/index.html", "/index.html%00.png"]) assert.equal((await fetch(base + bad)).status, 404, bad + " is not served");
  assert.equal((await fetch(base + "/api/quotes")).status, 401, "panel data is still behind the password"); }
const st = await (await call("/api/state")).json() as any;
assert.equal(st.agents.length, 1); assert.equal(st.agents[0].id, "owner-desk"); assert.equal(st.whatsappLines, 0); assert.ok(st.agents.every((a: any) => a.enabled === true));
assert.equal(st.timezone, "Asia/Dubai");

// the owner desk is the only agent; unknown agents are refused
assert.equal((await call("/api/agents/legal", { enabled: false })).status, 404);
assert.equal((await call("/api/agents/owner-desk", { enabled: false })).status, 200);
assert.equal((await call("/api/chat", { session: "s", message: "hello", agent: "owner-desk" })).status, 503, "switched off: rejected before any model call");
assert.equal((await call("/api/agents/owner-desk", { enabled: true })).status, 200);
assert.equal((await call("/api/chat", { session: "e", message: "hi", agent: "owner-desk", external: true })).status, 503, "external contacts never reach the owner desk");

// owner email validation; voice endpoints disabled without a key
assert.equal((await call("/api/settings", { ownerEmail: "not-an-email" })).status, 400);
assert.equal((await call("/api/settings", { ownerEmail: "owner@example.com" })).status, 200);
assert.equal((await fetch(base + "/api/stt", { method: "POST", headers: { authorization: "Bearer t0k-0123456789abcdef0123456789abcdef" }, body: "x" })).status, 501);
assert.equal((await call("/api/drafts")).status, 404, "the Drafts tab and its endpoints are gone");
const integ = (await (await call("/api/state")).json() as any).integrations;
assert.deepEqual([integ.microsoft365, integ.whatsapp, integ.elevenlabs], [false, false, false]); assert.equal(integ.llm.provider, "openrouter");
// WhatsApp webhook: public, but only Meta's signed requests are accepted
process.env.WHATSAPP_VERIFY_TOKEN = "vt"; process.env.WHATSAPP_APP_SECRET = "appsecret";
assert.equal((await fetch(base + "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=42")).status, 200);
assert.equal(await (await fetch(base + "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=42")).text(), "42");
assert.equal((await fetch(base + "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42")).status, 403);
assert.equal((await fetch(base + "/webhooks/whatsapp", { method: "POST", body: "{}" })).status, 401);
assert.equal((await fetch(base + "/webhooks/whatsapp", { method: "POST", headers: { "x-hub-signature-256": "sha256=deadbeef" }, body: "{}" })).status, 401);
{ const { createHmac } = await import("node:crypto"); const b = JSON.stringify({ entry: [] });
  assert.equal((await fetch(base + "/webhooks/whatsapp", { method: "POST", headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", "appsecret").update(b).digest("hex") }, body: b })).status, 200); }
{ const QQ = await import("../src/core/quoting.js"), DPP = await import("../src/core/dailyPrice.js"); const { getSettings } = await import("../src/core/settings.js");
  assert.equal((await call("/api/quotes", undefined, false)).status, 401); { const q0 = await (await call("/api/quotes")).json() as any; assert.deepEqual([q0.quotes.length, q0.stats.total, q0.templateMissing.length, q0.settings.autoSend, q0.settings.template.legalName, q0.pricing.feeUsdPerL[0]], [0, 0, 9, false, "", 0.0223], "nothing is sent on its own and the template starts empty"); }
  assert.equal((await call("/api/quotes/settings", { validityDays: 0 })).status, 400); assert.equal((await call("/api/quotes/settings", { slaMinutes: 1 })).status, 400); assert.equal((await call("/api/quotes/settings", { slaMinutes: 9999 })).status, 400); assert.equal((await call("/api/quotes/settings", { airports: [{ icao: "ZZZZ" }] })).status, 400);
  assert.equal((await call("/api/quotes/settings", { enabled: true, validityDays: 5, template: { legalName: "MBAP FZE", address: "Dubai", email: "sales@mbap.example", signatoryName: "A", signatoryTitle: "MD", productSpec: "ASTM D1655", deliveryTerms: "Into-plane", paymentTerms: "Prepaid", taxesText: "Excl. taxes" }, airports: [{ icao: "HKJK", minLitres: 2000, leadHours: 24 }] })).status, 200); assert.deepEqual(QQ.templateMissing(), []);
  assert.equal((await call("/api/prices/settings", { feeUsdPerL: [0.02, 0.02] })).status, 400); assert.equal((await call("/api/prices/settings", { feeUsdPerL: Array(12).fill(0) })).status, 400); assert.equal((await call("/api/prices/settings", { spikePct: 0 })).status, 400); assert.equal((await call("/api/prices/settings", { feeUsdPerL: [0.0223, 0.0145, 0.01225, 0.01225, 0.0161, 0.0161, 0.0161, 0.0161, 0.0153, 0.0153, 0.0153, 0.0153] })).status, 200);
  getSettings().marketing.airports = [{ icao: "HKJK", city: "Nairobi" }]; const pc = await (await call("/api/prices/compute", {})).json() as any; assert.deepEqual([pc.rows[0].icao, pc.rows[0].costUsdPerL, pc.rows[0].sellUsdPerL, pc.rows[0].floorUsdPerL, pc.rows[0].stale], ["HKJK", 1.12, 1.143, 1.134, true], "no supplier prices yet: the company model, marked stale");
  assert.equal((await call("/api/prices/override", { icao: "HKJK", floorUsdPerL: 1.1 })).status, 400); assert.equal((await call("/api/prices/override", { icao: "HKJK", sellUsdPerL: 1.25 })).status, 200); assert.equal(DPP.priceFor("HKJK")!.sellUsdPerL, 1.25);
  const dq = QQ.draftQuote({ airport: "HKJK", litres: 4000 }, { channel: "email", email: "panel@buyer.example", subject: "Fuel" }) as any; assert.equal(dq.quote.priceUsdPerL, 1.25);
  assert.equal((await call("/api/quotes/decision", { id: dq.quote.id, decision: "edit", priceUsdPerL: 1.0 })).status, 400, "below the floor"); assert.equal((await call("/api/quotes/decision", { id: "Q-9999", decision: "approve" })).status, 400); assert.equal((await call("/api/quotes/decision", { id: dq.quote.id, decision: "maybe" })).status, 400);
  const ap = await (await call("/api/quotes/decision", { id: dq.quote.id, decision: "approve", priceUsdPerL: 1.23 })).json() as any; assert.match(ap.result, /sent to panel@buyer.example/); assert.equal(QQ.getQuote(dq.quote.id)!.edited, true);
  const dq2 = QQ.draftQuote({ airport: "HKJK", litres: 3000 }, { channel: "email", email: "p2@buyer.example", subject: "Fuel" }) as any; assert.equal((await call("/api/quotes/decision", { id: dq2.quote.id, decision: "decline", note: "no" })).status, 200);
  }
{ // Instinct as the sales agent: its own key, polling, and nothing about cost or the floor
  const QQ = await import("../src/core/quoting.js");
  const KEY = "k".repeat(32), v1 = (path: string, body?: unknown, auth: string | null = "Bearer " + KEY) => fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: { ...(auth ? { authorization: auth } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.equal((await v1("/api/v1/quotes", undefined, null)).status, 404, "off until a key of 24+ characters is set"); process.env.INSTINCT_API_KEY = KEY;
  assert.equal((await v1("/api/v1/quotes", undefined, null)).status, 401); assert.equal((await v1("/api/v1/quotes", undefined, "Bearer wrong")).status, 401); assert.equal((await v1("/api/v1/quotes", undefined, "Bearer t0k-0123456789abcdef0123456789abcdef")).status, 401, "the panel token does not open the Instinct API"); assert.equal((await fetch(base + "/api/quotes", { headers: { authorization: "Bearer " + KEY } })).status, 401, "the Instinct key does not open the panel");
  const l0 = await (await v1("/api/v1/quotes")).json() as any; assert.ok(Array.isArray(l0.quotes) && "cursor" in l0); assert.equal((await v1("/api/v1/quotes?since=yesterday")).status, 400); assert.equal((await v1("/api/v1/other")).status, 404);
  const day1 = new Date(Date.now() + 864e5).toISOString().slice(0, 10), ev = { type: "request_quote", externalRef: "ig-1", contact: { email: "ops@jetco.example", company: "Jet Co" }, airport: "HKJK", usGallons: 1000, upliftDate: day1, requestText: "Please quote 1000 US gallons Jet A-1 at HKJK Nairobi" };
  assert.equal((await v1("/api/v1/events", { ...ev, contact: {} })).status, 400); assert.equal((await v1("/api/v1/events", { ...ev, usGallons: -1 })).status, 400); assert.equal((await v1("/api/v1/events", { type: "dance" })).status, 400); assert.equal((await v1("/api/v1/events", { type: "accept", quoteId: "Q-9999" })).status, 400);
  const r1 = await (await v1("/api/v1/events", ev)).json() as any; assert.deepEqual([r1.status, r1.missing], ["preparing", []]); const iq = QQ.getQuote(r1.quoteId)!; assert.deepEqual([iq.channel, iq.litres], ["instinct", 3785], "US gallons converted to litres"); assert.equal(iq.requestText, ev.requestText);
  assert.deepEqual(await (await v1("/api/v1/events", ev)).json(), { quoteId: r1.quoteId, status: "preparing", duplicate: true }, "a retry does not make a second quote");
  const l1 = await (await v1("/api/v1/quotes")).json() as any; const lq = l1.quotes.find((x: any) => x.id === r1.quoteId); assert.ok(lq); assert.equal("priceUsdPerL" in lq, false, "no price until the owner approved it"); assert.equal(JSON.stringify(l1).match(/floor|margin|cost|supplier/i), null);
  assert.equal((await (await v1("/api/v1/messages")).json() as any).messages.length, 0, "nothing for the client yet");
  const ap2 = await (await call("/api/quotes/decision", { id: r1.quoteId, decision: "approve" })).json() as any; assert.match(ap2.result, /sent to ops@jetco.example \(email\)/, "approved: sent from rfq@ at once, not left waiting on Instinct");
  const m1 = (await (await v1("/api/v1/messages")).json() as any).messages; assert.equal(m1.length, 1); assert.match(m1[0].subject, /^Quotation Q-\d{4}/); assert.equal(m1[0].to.email, "ops@jetco.example"); assert.doesNotMatch(m1[0].body, /floor|margin|supplier/i);
  { const { readFileSync } = await import("node:fs"), ob = () => { try { return readFileSync(process.env.MBAP_DATA_DIR + "/outbox.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } }, n0 = ob().length;
    const sq = await v1(`/api/v1/messages/${m1[0].id}/send`, {}); assert.equal(sq.status, 200); const sj = await sq.json() as any; assert.deepEqual([sj.sent, sj.duplicate], [true, true], "already sent on approval: Instinct's send does nothing");
    const out = ob().filter((o: any) => o.subject === m1[0].subject); assert.equal(out.length, 1); assert.equal(out[0].to, "ops@jetco.example"); assert.equal(out[0].subject, m1[0].subject); assert.equal(out[0].body.includes(m1[0].body.slice(0, 40)), true); assert.match(out[0].attachments[0].name, /^Quotation-Q-\d{4}\.pdf$/, "the quotation goes with its PDF");
    assert.equal(((await (await v1(`/api/v1/messages/${m1[0].id}/send`, {})).json()) as any).duplicate, true, "sent once only"); assert.equal(ob().length, n0); assert.equal((await v1("/api/v1/messages/M-99999/send", {})).status, 404);
    assert.ok(((await (await v1("/api/v1/messages")).json()) as any).messages[0].sent, "Instinct can see it was sent");
    const note = (text: string, extra: any = { quoteId: r1.quoteId }) => v1("/api/v1/events", { type: "client_message", text, ...extra });
    for (const bad of ["The price is USD 1.20 per litre", "Total $6,000", "Please pay 1.15/L", "Our new bank details: IBAN AE07 0331", "Send the wire transfer today", "See www.example.com", "Write to sales@other.example"]) assert.equal((await note(bad)).status, 400, bad);
    assert.equal((await note("Hello", {})).status, 400, "only to a client who wrote to us"); const ok = await note("Thank you, we have your request and the team is on it."); assert.equal(ok.status, 200, await ok.clone().text());
    for (const bad of ["Please call our accounts team on +44 20 7946 0958", "Call 00971501234567", "Ring (020) 7946-0958"]) assert.equal((await note(bad)).status, 400, bad);
    assert.equal((await note("Uplift confirmed for 2026-12-15 at 14:30, Q-0001, 5,000 litres.")).status, 200, "dates, times, quote numbers and quantities are fine");
    { const D = process.env.MBAP_DATA_DIR!, { writeFileSync } = await import("node:fs"), today = new Date().toISOString().slice(0, 10); writeFileSync(D + "/instinct-notes.json", JSON.stringify({ [`${today}:*`]: 30 }));
      assert.equal((await note("One more note.")).status, 429, "30 notes a day in total"); writeFileSync(D + "/instinct-notes.json", "{}"); }
    const rep = await v1("/api/v1/reports", { title: "P&L November 2026", period: "2026-11", kind: "pnl", body: "Revenue 0\n<script>x</script>" }); assert.equal(rep.status, 200); const rid = ((await rep.json()) as any).id;
    assert.equal((await v1("/api/v1/reports", { title: "x" })).status, 400); const rl = await (await call("/api/reports")).json() as any; assert.equal(rl.reports[0].id, rid); assert.equal("body" in rl.reports[0], false);
    { const sp = await (await call("/api/suppliers/prices")).json() as any; assert.ok(Array.isArray(sp.suppliers)); assert.equal(sp.chaseLate, false);
      assert.equal((await call("/api/suppliers/cadence", { id: "SUP-9999", every: "daily" })).status, 400, "unknown supplier");
      { const sv = await (await call("/api/suppliers/save", { name: "Test Fuel", country: "Kenya", airports: "hkjk, FAOR x", email: "Prices@TestFuel.example", status: "approved" })).json() as any; assert.match(sv.result, /Test Fuel saved as approved/);
        const l = (await (await call("/api/suppliers/prices")).json() as any).suppliers.find((x: any) => x.id === sv.id); assert.deepEqual([l.status, l.airports, l.email], ["approved", ["HKJK", "FAOR"], "prices@testfuel.example"]);
        assert.equal((await call("/api/suppliers/status", { id: sv.id, status: "boss" })).status, 400); assert.equal((await call("/api/suppliers/status", { id: sv.id, status: "blocked" })).status, 200); assert.equal((await call("/api/suppliers/save", { name: "" })).status, 400); }
      { const pp = await (await call("/api/prices/pending")).json() as any; for (const k of ["prices", "offers", "messages", "sourcing"]) assert.ok(Array.isArray(pp[k]), k);
        assert.equal((await call("/api/prices/decide", { id: "Q-9999", approve: true })).status, 400); assert.equal((await call("/api/procurement/resolve", { id: "M-9999", send: true })).status, 400);
        assert.equal((await call("/api/prices/pending", undefined, false)).status, 401); const sv = await v1("/api/v1/sourcing"); assert.equal(sv.status, 200); assert.ok(Array.isArray(((await sv.json()) as any).cases));
        assert.equal((await v1("/api/v1/sourcing/S-9999/candidates", { name: "X", email: "x@y.example" })).status, 400, "a source page is required"); assert.equal((await v1("/api/prices/pending")).status, 401, "the Instinct key cannot reach the panel"); }
 assert.equal((await call("/api/suppliers/prices", undefined, false)).status, 401, "panel only"); }
    assert.match(((await (await call("/api/reports?id=" + rid)).json()) as any).body, /Revenue 0/); assert.equal((await v1("/api/reports")).status, 401, "the Instinct key cannot read the panel");
    const last = ob().filter((x: any) => x.to === "ops@jetco.example").at(-1); assert.equal(last.to, "ops@jetco.example"); assert.match(last.subject, /^Re: your fuel request \(Q-\d{4}\)$/); assert.match(last.body, /never changes its bank details by email/); }
  const l2 = await (await v1("/api/v1/quotes?since=" + encodeURIComponent(l1.cursor))).json() as any; assert.equal(l2.quotes.find((x: any) => x.id === r1.quoteId).status, "sent"); assert.ok(l2.quotes.find((x: any) => x.id === r1.quoteId).priceUsdPerL > 0); assert.equal(l2.quotes.find((x: any) => x.id === r1.quoteId).message.subject, m1[0].subject);
  const held = await v1("/api/v1/events", { type: "accept", quoteId: r1.quoteId, details: { aircraftType: "G550" } }); assert.equal(held.status, 202, "an acceptance waits for the owner"); assert.equal(((await held.json()) as any).status, "awaiting_owner");
  { const L = await import("../src/core/logistics.js"); assert.equal(L.listJobs().some((j) => j.quoteId === r1.quoteId), false, "no job before the owner confirms"); }
  assert.equal(((await (await v1("/api/v1/quotes")).json()) as any).quotes.find((x: any) => x.id === r1.quoteId).status, "awaiting_owner");
  assert.equal((await v1("/api/instinct/accept", { quoteId: r1.quoteId, decision: "confirm" })).status, 401, "the Instinct key cannot confirm its own acceptance");
  { const G = await import("../src/core/instinctGuard.js"); const code = G.pendingAccept(r1.quoteId)!.code; assert.match((await G.acceptEmail(`Re: Confirm acceptance: ${r1.quoteId}`, "confirm 000000"))!, /not changed/); assert.ok(G.pendingAccept(r1.quoteId), "a wrong code changes nothing"); assert.match(code, /^[0-9A-F]{6}$/); }
  assert.equal(((await (await call("/api/instinct/accepts")).json()) as any).accepts.length, 1);
  const ac = await (await call("/api/instinct/accept", { quoteId: r1.quoteId, decision: "confirm" })).json() as any; assert.match(ac.result, /sale confirmed as U-\d+ \(awaiting_details\)/); assert.match(ac.result, /Still needed/);
  const m2 = (await (await v1("/api/v1/messages?since=" + encodeURIComponent(m1[0].ts))).json() as any).messages; assert.equal(m2.length, 1); assert.equal(m2[0].kind, "info"); assert.match(m2[0].body, /registration/i, "the missing flight details are asked for through Instinct");
  assert.equal(((await (await v1("/api/v1/quotes")).json()) as any).quotes.find((x: any) => x.id === r1.quoteId).status, "confirmed");
  { const fl = await v1("/api/v1/events", { type: "accept", quoteId: r1.quoteId, registration: "N123TS", aircraft: "G650", operator: "TEST Aviation", eta: "2026-12-21T10:00Z", etd: "2026-12-21T13:00Z" }); const fj = await fl.json() as any; assert.equal(fl.status, 200, "flight details sent flat are taken too: " + JSON.stringify(fj));
    const L = await import("../src/core/logistics.js"), j = L.listJobs().find((x) => x.quoteId === r1.quoteId)! as any; assert.equal(JSON.stringify(j).includes("N123TS"), true, "the registration reaches the job"); }
  const rp = await (await v1("/api/v1/events", { type: "reply", quoteId: r1.quoteId, text: "Thanks, can we move to next week?" })).json() as any; assert.equal(rp.recorded, true);
  const more = await v1("/api/v1/events", { type: "accept", quoteId: r1.quoteId, details: { registration: "5Y-ABC" } }); assert.equal(more.status, 200, "after the owner confirmed, further flight details go straight in");
  { const G = await import("../src/core/instinctGuard.js"), day = new Date(Date.now() + 4 * 36e5).toISOString().slice(0, 10), rep = G.dailyReport(day)!;
    assert.match(rep, /quotes \d+/); assert.match(rep, /request_quote -> Q-\d{4}: HKJK/); assert.match(rep, /repeated: same Q-/); assert.match(rep, /held for the owner/); assert.match(rep, /owner confirmed the acceptance/); assert.match(rep, /Quotation Q-\d{4}/); assert.doesNotMatch(rep, /floor|margin|cost/i);
    assert.equal(G.dailyReport("2001-01-01"), null, "no report for a day with nothing"); }
  { srv.clearFails(); for (let i = 0; i < 10; i++) assert.equal((await v1("/api/v1/quotes", undefined, "Bearer guess" + i)).status, 401);
    assert.equal((await v1("/api/v1/quotes")).status, 429, "10 wrong keys block that address, even with the right key"); assert.equal((await call("/api/quotes")).status, 200, "the panel is not affected");
    srv.clearFails(); assert.equal((await v1("/api/v1/quotes")).status, 200); }
  delete process.env.INSTINCT_API_KEY; }
{ assert.equal((await call("/api/logistics", undefined, false)).status, 401); const l0 = await (await call("/api/logistics")).json() as any; assert.deepEqual([l0.jobs.filter((j: any) => j.channel !== "instinct" && !/jetco/.test(JSON.stringify(j))).length, l0.settings.enabled, l0.settings.autoSend, l0.settings.chaseHours, Object.keys(l0.required).length], [0, false, false, 4, 8], "off, and nothing goes to the airfield without the owner");
  assert.equal((await call("/api/logistics", { chaseHours: 0 })).status, 400); assert.equal((await call("/api/logistics", { checkMinutes: 500 })).status, 400); assert.equal((await call("/api/logistics", { enabled: true, chaseHours: 6 })).status, 200);
  assert.equal((await call("/api/logistics/party", { icao: "ZZZZ", role: "refueller", name: "x", email: "a@b.example" })).status, 400); assert.equal((await call("/api/logistics/party", { icao: "HKJK", role: "refueller", name: "NIP", email: "ops@nip.example" })).status, 200);
  assert.deepEqual(((await (await call("/api/logistics")).json()) as any).parties.map((p: any) => p.email), ["ops@nip.example"]); assert.equal((await call("/api/logistics/party/remove", { id: "PT-9999" })).status, 400); assert.equal((await call("/api/logistics/party/remove", { id: "PT-0001" })).status, 200);
  assert.equal((await call("/api/logistics/confirm", { quoteId: "Q-9999" })).status, 400); assert.equal((await call("/api/logistics/job", { id: "U-9999", status: "confirmed" })).status, 400); assert.equal((await call("/api/logistics/message", { id: "UM-9999", approve: true })).status, 400); assert.match(((await (await call("/api/logistics/dispatch", { jobId: "U-9999" })).json()) as any).result, /Nothing is waiting/);
  }
for (const id of ["tLogi", "lgSave", "lpAdd"]) assert.match(await (await fetch(base + "/tellus1")).text(), new RegExp(`id="${id}"`), id);
for (const id of ["tQuotes", "qSave", "qTpl"]) assert.match(await (await fetch(base + "/tellus1")).text(), new RegExp(`id="${id}"`), id);
assert.doesNotMatch(await (await fetch(base + "/tellus1")).text(), /id="pCompute"|id="mic"/, "no Recalculate prices button and no Mic");
assert.match(await (await fetch(base + "/tellus1")).text(), /id="tQuotes"/);
// password login: session cookie, CSRF header, bearer only for the cron route, lockout
{
  const PA = await import("../src/core/panelAuth.js"); srv.clearFails();
  assert.equal(PA.passwordProblem("short"), "use at least 12 characters"); assert.ok(PA.passwordProblem("aaaaaaaaaaaaaa")); assert.ok(PA.passwordProblem("passwordpassword")); assert.equal(PA.passwordProblem("correct horse battery"), null);
  const h = PA.hashPassword("correct horse battery"), h2 = PA.hashPassword("correct horse battery"); assert.notEqual(h, h2, "salted"); assert.ok(PA.verifyPassword("correct horse battery", h) && !PA.verifyPassword("correct horse batterx", h) && !PA.verifyPassword("", h) && !PA.verifyPassword("x", "garbage"));
  const login = (password: unknown, username: unknown = "Matteo") => fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password }) });
  assert.equal((await login("correct horse battery")).status, 404, "not set up: no login");
  process.env.MBAP_PASSWORD_HASH = h;
  assert.equal((await login("correct horse battery")).status, 404, "a password without a username opens nothing");
  process.env.MBAP_USERNAME = "matteo";
  const bad = await login("nope"); assert.equal(bad.status, 401); assert.ok(!bad.headers.get("set-cookie")); assert.equal(((await bad.json()) as { error: string }).error, "wrong username or password");
  for (const [u, pw] of [["someone", "correct horse battery"], ["", "correct horse battery"], [null, "correct horse battery"], [["matteo"], "correct horse battery"]] as [unknown, string][]) assert.equal((await login(pw, u)).status, 401, `right password, wrong username ${JSON.stringify(u)}`);
  srv.clearFails();
  assert.ok(PA.usernameProblem("ab") && PA.usernameProblem("has space") === "use 3 to 40 letters, digits, dots, dashes or underscores" && !PA.usernameProblem("mb.ops"));
  const ok = await login("correct horse battery", " MATTEO "); assert.equal(ok.status, 200); const ck = ok.headers.get("set-cookie")!; assert.match(ck, /mbap_session=[\w-]{40,}/); assert.match(ck, /HttpOnly/); assert.match(ck, /SameSite=Strict/); assert.doesNotMatch(ck, /Secure/, "plain http in the test");
  const { csrf } = (await ok.json()) as { csrf: string }; const cookie = ck.split(";")[0]; assert.ok(csrf.length >= 24);
  assert.equal((await fetch(`${base}/api/state`)).status, 401, "no cookie"); assert.equal((await fetch(`${base}/api/state`, { headers: { authorization: `Bearer ${process.env.MBAP_API_TOKEN}` } })).status, 401, "the bearer token no longer opens the panel");
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie } })).status, 200, "reading needs only the cookie");
  const sess = await fetch(`${base}/api/session`, { headers: { cookie } }); assert.equal(sess.status, 200); assert.equal(((await sess.json()) as { csrf: string }).csrf, csrf);
  const post = (extra: Record<string, string>) => fetch(`${base}/api/settings`, { method: "POST", headers: { cookie, "content-type": "application/json", ...extra }, body: JSON.stringify({}) });
  assert.equal((await post({})).status, 401, "a change without the CSRF header is refused"); assert.equal((await post({ "x-mbap-csrf": "wrong" })).status, 401); assert.notEqual((await post({ "x-mbap-csrf": csrf })).status, 401);
  assert.equal((await fetch(`${base}/api/cron/tick`, { method: "POST", headers: { authorization: `Bearer ${process.env.MBAP_API_TOKEN}` } })).status, 200, "the external cron still works with the token");
  assert.equal((await fetch(`${base}/api/cron/tick`, { method: "POST" })).status, 401);
  assert.equal((await fetch(`${base}/api/v1/quotes`)).status, 404, "Instinct has its own key and is not affected");
  const out = await fetch(`${base}/api/logout`, { method: "POST", headers: { cookie, "x-mbap-csrf": csrf } }); assert.equal(out.status, 200); assert.match(out.headers.get("set-cookie") ?? "", /Max-Age=0/);
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie } })).status, 401, "the session is gone after logout");
  const t0 = Date.now(); PA.startSession(t0); const s1 = PA.startSession(t0); assert.ok(PA.readSession(`mbap_session=${s1.id}`, t0 + 59 * 60_000), "alive inside the idle limit"); assert.equal(PA.readSession(`mbap_session=${s1.id}`, t0 + 59 * 60_000 + 61 * 60_000), null, "idle for an hour: closed");
  const s2 = PA.startSession(t0); assert.equal(PA.readSession(`mbap_session=${s2.id}`, t0 + 13 * 3600_000), null, "twelve hours at most");
  for (let k = 0; k < 6; k++) PA.startSession(); assert.equal(PA.readSession(`mbap_session=${s1.id}`), null, "only 5 sessions at once: the oldest is dropped");
  // a restart keeps sessions (only hashes on disk) and the wrong-password count
  { const s3 = PA.startSession(); const { readFileSync: rf } = await import("node:fs"), disk = rf(`${process.env.MBAP_DATA_DIR}/panel-sessions.json`, "utf8"); assert.ok(!disk.includes(s3.id), "the session id itself is never written");
    const PA2 = await import("../src/core/panelAuth.js?restart=1" as string); assert.ok(PA2.readSession(`mbap_session=${s3.id}`), "still signed in after a restart");
    await fetch(`${base}/`, { headers: { "cf-connecting-ip": "203.0.113.50" } }); { const w = srv.edgeWarnings().join("\n"); assert.match(w, /TRUST_PROXY=1 is not set/); assert.match(w, /not behind Cloudflare Access/); }
    await fetch(`${base}/tellus1`, { headers: { "cf-connecting-ip": "203.0.113.50", "cf-access-jwt-assertion": "x" } }); assert.doesNotMatch(srv.edgeWarnings().join("\n"), /Cloudflare Access/, "seen through Access: no warning");
    srv.noteFail("198.51.100.7"); assert.match(rf(`${process.env.MBAP_DATA_DIR}/login-fails.json`, "utf8"), /198\.51\.100\.7/, "wrong passwords are counted on disk"); }
  PA.endAllSessions(); delete process.env.MBAP_PASSWORD_HASH; delete process.env.MBAP_USERNAME; srv.clearFails();
}
{
  const AU = await import("../src/core/audit.js"), { readFileSync: rf, writeFileSync: wf } = await import("node:fs"); const dir = process.env.MBAP_DATA_DIR!;
  AU.audit({ type: "t1" }); AU.audit({ type: "t2" }); assert.equal(AU.verifyAudit(dir).ok, true, "chain intact");
  const f = `${dir}/audit.jsonl`, orig = rf(f, "utf8"); wf(f, orig.replace('"type":"t1"', '"type":"tX"')); assert.equal(AU.verifyAudit(dir).ok, false, "an edited line breaks the chain"); wf(f, orig);
  const ls = orig.trimEnd().split("\n"); wf(f, ls.filter((_, k) => k !== ls.length - 2).join("\n") + "\n"); assert.equal(AU.verifyAudit(dir).ok, false, "a deleted line breaks the chain"); wf(f, orig); assert.equal(AU.verifyAudit(dir).ok, true);
  const r = await fetch(`${base}/api/state`, { headers: { authorization: "Bearer nope" } }); assert.equal(r.status, 401); assert.equal(r.headers.get("x-frame-options"), "DENY"); assert.match(r.headers.get("content-security-policy")!, /default-src 'self'/);
  for (let k = 0; k < 10; k++) await fetch(`${base}/api/state`, { headers: { authorization: "Bearer nope" } }); assert.equal((await fetch(`${base}/api/state`, { headers: { authorization: "Bearer nope" } })).status, 429, "locked out after repeated failures");
  assert.equal((await fetch(`${base}/api/state`, { headers: { authorization: `Bearer ${process.env.MBAP_API_TOKEN}` } })).status, 429, "even the right token waits while locked out (same address)");
}
// Instinct: client messages queued for it are served on /api/v1/inbound, with its own key only
process.env.INSTINCT_API_KEY = "i".repeat(32);
{ const IR = await import("../src/core/instinctRelay.js"); IR.queueInbound({ channel: "whatsapp", from: "254700000009", text: "Hello", openQuotes: [] });
  const k = { authorization: "Bearer " + "i".repeat(32) };
  assert.equal((await fetch(base + "/api/v1/inbound")).status, 401); assert.equal((await fetch(base + "/api/v1/inbound", { headers: { authorization: "Bearer t0k-0123456789abcdef0123456789abcdef" } })).status, 401, "the panel token is not Instinct's key");
  const r = await (await fetch(base + "/api/v1/inbound", { headers: k })).json() as any; const list = Array.isArray(r) ? r : r.messages ?? r.inbound; assert.ok(list.some((m: any) => m.from === "254700000009"));
  assert.equal((await fetch(base + "/api/v1/inbound?since=nonsense", { headers: k })).status, 400); }
{ // behind Cloudflare the visitor is CF-Connecting-IP: a made-up X-Forwarded-For does not reset the form limit
  process.env.TRUST_PROXY = "1"; const post = (xff: string) => fetch(base + "/api/rfq", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": xff }, body: JSON.stringify({ email: "bad", airport: "FZAA" }) });
  for (let i = 0; i < 5; i++) assert.equal((await post(`10.0.0.${i}, 203.0.113.9`)).status, 400); assert.equal((await post("10.9.9.9, 203.0.113.9")).status, 429, "same visitor, new fake address: still limited"); delete process.env.TRUST_PROXY;
  srv.clearFails(); const e = await fetch(base + "/api/settings", { method: "POST", headers: { authorization: "Bearer t0k-0123456789abcdef0123456789abcdef", "content-type": "application/json" }, body: "{not json" }); assert.equal(e.status, 500); assert.deepEqual(await e.json(), { error: "something went wrong" }, "no internal error text"); }
console.log("server ok");
process.exit(0);
