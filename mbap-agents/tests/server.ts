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
{ // the old Instinct API is gone for good, and acceptances still wait for the owner
  const QQ = await import("../src/core/quoting.js");
  for (const p of ["/api/v1/quotes", "/api/v1/events", "/api/v1/messages"]) assert.ok([404, 410].includes((await fetch(base + p, { headers: { authorization: "Bearer " + "k".repeat(32) } })).status), p);
  assert.equal((await call("/api/reports")).status, 404, "the reports page was removed");
  const dq = QQ.draftQuote({ airport: "HKJK", litres: 3785 }, { channel: "email", email: "ops@jetco.example", subject: "Fuel" }) as any; const r1 = { quoteId: dq.quote.id };
  const ap2 = await (await call("/api/quotes/decision", { id: r1.quoteId, decision: "approve" })).json() as any; assert.match(ap2.result, /sent to ops@jetco.example/);
    { const sp = await (await call("/api/suppliers/prices")).json() as any; assert.ok(Array.isArray(sp.suppliers)); assert.equal(sp.chaseLate, false);
      assert.equal((await call("/api/suppliers/cadence", { id: "SUP-9999", every: "daily" })).status, 400, "unknown supplier");
      { const sv = await (await call("/api/suppliers/save", { name: "Test Fuel", country: "Kenya", airports: "hkjk, FAOR x", email: "Prices@TestFuel.example", status: "approved" })).json() as any; assert.match(sv.result, /Test Fuel saved as approved/);
        const l = (await (await call("/api/suppliers/prices")).json() as any).suppliers.find((x: any) => x.id === sv.id); assert.deepEqual([l.status, l.airports, l.email], ["approved", ["HKJK", "FAOR"], "prices@testfuel.example"]);
        assert.equal((await call("/api/suppliers/status", { id: sv.id, status: "boss" })).status, 400); assert.equal((await call("/api/suppliers/status", { id: sv.id, status: "blocked" })).status, 200); assert.equal((await call("/api/suppliers/save", { name: "" })).status, 400); }
      { const pp = await (await call("/api/prices/pending")).json() as any; for (const k of ["prices", "offers", "messages", "sourcing"]) assert.ok(Array.isArray(pp[k]), k);
        assert.equal((await call("/api/prices/decide", { id: "Q-9999", approve: true })).status, 400); assert.equal((await call("/api/procurement/resolve", { id: "M-9999", send: true })).status, 400);
        assert.equal((await call("/api/prices/pending", undefined, false)).status, 401); }
 assert.equal((await call("/api/suppliers/prices", undefined, false)).status, 401, "panel only"); }
  const G = await import("../src/core/instinctGuard.js"); const held = await G.holdAccept(r1.quoteId, { aircraft: "G550" } as any) as any; assert.equal(held.held, true, "an acceptance waits for the owner");
  { const L = await import("../src/core/logistics.js"); assert.equal(L.listJobs().some((j) => j.quoteId === r1.quoteId), false, "no job before the owner confirms"); }
  { const code = G.pendingAccept(r1.quoteId)!.code; assert.match((await G.acceptEmail(`Re: Confirm acceptance: ${r1.quoteId}`, "confirm 000000"))!, /not changed/); assert.ok(G.pendingAccept(r1.quoteId), "a wrong code changes nothing"); assert.match(code, /^[0-9A-F]{6}$/); }
  assert.equal(((await (await call("/api/instinct/accepts")).json()) as any).accepts.length, 1);
  const ac = await (await call("/api/instinct/accept", { quoteId: r1.quoteId, decision: "confirm" })).json() as any; assert.match(ac.result, /sale confirmed as U-\d+ \(awaiting_details\)/); assert.match(ac.result, /Still needed/); }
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
  assert.equal((await fetch(`${base}/api/v1/quotes`)).status, 410, "the removed API stays removed");
  const out = await fetch(`${base}/api/logout`, { method: "POST", headers: { cookie, "x-mbap-csrf": csrf } }); assert.equal(out.status, 200); assert.match(out.headers.get("set-cookie") ?? "", /Max-Age=0/);
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie } })).status, 401, "the session is gone after logout");
  const t0 = Date.now(); PA.startSession(t0); const s1 = PA.startSession(t0); assert.ok(PA.readSession(`mbap_session=${s1.id}`, t0 + 59 * 60_000), "alive inside the idle limit"); assert.equal(PA.readSession(`mbap_session=${s1.id}`, t0 + 59 * 60_000 + 61 * 60_000), null, "idle for an hour: closed");
  const s2 = PA.startSession(t0); assert.equal(PA.readSession(`mbap_session=${s2.id}`, t0 + 13 * 3600_000), null, "twelve hours at most");
  for (let k = 0; k < 6; k++) PA.startSession(); assert.equal(PA.readSession(`mbap_session=${s1.id}`), null, "only 5 sessions at once: the oldest is dropped");
  // a restart keeps sessions (only hashes on disk) and the wrong-password count
  { const s3 = PA.startSession(); const { readFileSync: rf } = await import("node:fs"), disk = rf(`${process.env.MBAP_DATA_DIR}/panel-sessions.json`, "utf8"); assert.ok(!disk.includes(s3.id), "the session id itself is never written");
    const PA2 = await import("../src/core/panelAuth.js?restart=1" as string); assert.ok(PA2.readSession(`mbap_session=${s3.id}`), "still signed in after a restart");
    await fetch(`${base}/`, { headers: { "cf-connecting-ip": "203.0.113.50" } }); { const w = srv.edgeWarnings().join("\n"); assert.doesNotMatch(w, /did not come through/, "local connections are the tunnel"); assert.match(w, /not behind Cloudflare Access/); }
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
{ const r = await fetch(base + "/api/v1/inbound", { headers: { authorization: "Bearer " + "i".repeat(32) } }); assert.equal(r.status, 410, "the Instinct inbound feed is gone"); }
{ const ft = (ip: string) => srv.fromTunnel({ socket: { remoteAddress: ip } } as any);
  assert.deepEqual([ft("127.0.0.1"), ft("::1"), ft("::ffff:127.0.0.1"), ft("203.0.113.5"), ft("10.0.0.2"), ft("::ffff:13.63.53.88"), ft("")], [true, true, true, false, false, false, false], "only the tunnel on this machine may name the visitor"); }
{ // behind Cloudflare the visitor is CF-Connecting-IP: a made-up X-Forwarded-For does not reset the form limit
  const post = (xff: string) => fetch(base + "/api/rfq", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": xff }, body: JSON.stringify({ email: "bad", airport: "FZAA" }) });
  for (let i = 0; i < 5; i++) assert.equal((await post(`10.0.0.${i}, 203.0.113.9`)).status, 400); assert.equal((await post("10.9.9.9, 203.0.113.9")).status, 429, "same visitor, new fake address: still limited");
  srv.clearFails(); const e = await fetch(base + "/api/settings", { method: "POST", headers: { authorization: "Bearer t0k-0123456789abcdef0123456789abcdef", "content-type": "application/json" }, body: "{not json" }); assert.equal(e.status, 500); assert.deepEqual(await e.json(), { error: "something went wrong" }, "no internal error text"); }
console.log("server ok");
process.exit(0);
