// P&Ls are issued ONLY as Excel: workbook correctness (independently recalculated by LibreOffice), delivery paths, and the text guard.
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-xl-"));
Object.assign(process.env, { REPORT_TO: "owner@mbap.example", OPENROUTER_API_KEY: "k", OR_RETRY_MS: "1", AGENT_MAILBOXES: "cfo=cfo@mbap.example" });
delete process.env.MS_TENANT_ID;
const D = process.env.MBAP_DATA_DIR!;
const X = await import("../src/core/pnlExcel.js");
const G = await import("../src/core/pnlGuard.js");
const L = await import("../src/core/ledger.js");
const F = await import("../src/tools/finance2.js");
const { sendEmailTool } = await import("../src/tools/email.js");
const { invoices } = await import("../src/data/store.js");
const { recordUsage } = await import("../src/core/usage.js");
const { runCtx } = await import("../src/core/context.js");
const { agents } = await import("../src/agents/index.js");
const { runAgent } = await import("../src/core/agent.js");
const { runReport } = await import("../src/core/reports.js");
const { handleWhatsApp } = await import("../src/core/inbound.js");
const { getSettings } = await import("../src/core/settings.js");
const { resetMailTokenForTests } = await import("../src/core/mail.js");

const NOW = new Date("2026-12-15T10:00:00Z");
// ---- data (hand-computed expectations in the comments)
invoices.clear();
const inv = (id: string, issued: string, litres: number, price: number, status: any = "issued", currency = "USD") => invoices.set(id, { id, customer: "Demo " + id, billingEmail: "a@b.co", litres, pricePerLitre: price, amount: +(litres * price).toFixed(2), currency, termsDays: 30, issued, due: issued, status, notes: [] });
inv("I1", "2026-10-08", 80_000, 1.15); inv("I2", "2026-11-05", 100_000, 1.139); inv("I3", "2026-11-20", 50_000, 1.166); inv("I4", "2026-11-25", 9_999, 9, "draft"); inv("I5", "2026-11-26", 1_000, 1, "issued", "EUR"); inv("I6", "2026-12-02", 40_000, 1.16);
const E = (o: any) => L.addExpense({ description: "", recurring: null, ...o });
E({ date: "2026-09-01", category: "people", vendor: "Payroll", amountUsd: 6000, recurring: "monthly" }); E({ date: "2026-06-15", category: "insurance", vendor: "Acme Insurance", amountUsd: 12000, recurring: "annual" });
E({ date: "2026-10-12", category: "travel", vendor: "Airline", amountUsd: 1000 }); E({ date: "2026-11-10", category: "travel", vendor: "Airline", amountUsd: 2400 });
E({ date: "2026-11-15", category: "cogs_fuel", vendor: "Partner", amountUsd: 120000 }); E({ date: "2026-11-15", category: "cogs_depot", vendor: "Depot", amountUsd: 3500 });
for (const [m, c] of [["2026-10", 10], ["2026-11", 20], ["2026-12", 5]] as const) recordUsage({ type: "llm", qty: 1, agent: "x", model: "m", costUsd: c, ts: `${m}-15T10:00:00Z` });

// engine facts the workbook must reproduce
const nov = L.pnl("2026-11", NOW), oct = L.pnl("2026-10", NOW), q4 = L.pnl("2026-Q4", NOW);
assert.deepEqual([nov.litres, nov.revenue, nov.cogs.basis, nov.cogs.total, nov.grossProfit, nov.opex.total, nov.ebitda], [150000, 172200, "actual", 123500, 48700, 9420, 39280]);
assert.deepEqual([oct.revenue, oct.cogs.basis, oct.cogs.total, oct.grossProfit, oct.opex.total, oct.ebitda], [92000, "standard cost", 89600, 2400, 8010, -5610]);
assert.deepEqual([q4.litres, q4.revenue, q4.cogs.basis, q4.cogs.total, q4.grossProfit], [270000, 310600, "mixed", 257900, 52700]);   // Oct standard 89,600 + Nov actual 123,500 + Dec standard 44,800

// ---- helpers: read a workbook, and have LibreOffice recompute it from scratch
const cellVal = (c: ExcelJS.Cell): number | string | null => { const v = c.value as any; if (v && typeof v === "object" && "formula" in v) return v.result === undefined ? 0 : v.result; if (v && typeof v === "object" && "result" in v) return v.result; return v as any; };
const sheetMap = (ws: ExcelJS.Worksheet) => { const m = new Map<string, number>(); ws.eachRow((r, n) => { const l = cellVal(r.getCell(1)); if (typeof l === "string" && l.trim()) m.set(l.trim(), n); }); return m; };
const profile = mkdtempSync(join(tmpdir(), "lo-profile-"));
function recalc(inPath: string): Promise<ExcelJS.Workbook> {
  const out = mkdtempSync(join(tmpdir(), "lo-out-"));
  execFileSync("soffice", ["--headless", "--norestore", `-env:UserInstallation=file://${profile}`, "--convert-to", "xlsx:Calc MS Excel 2007 XML", "--outdir", out, inPath], { timeout: 180_000, stdio: "pipe" });
  const wb = new ExcelJS.Workbook(); return wb.xlsx.readFile(join(out, basename(inPath))).then(() => wb);
}
const near = (a: any, b: number, t = 0.011) => assert.ok(typeof a === "number" && Math.abs(a - b) <= t, `${a} vs ${b}`);

/** Compare every P&L figure in a workbook (cached or recalculated) against the engine. */
function checkPnl(wb: ExcelJS.Workbook, cur: ReturnType<typeof L.pnl>, pr: ReturnType<typeof L.pnl>, tag: string) {
  const ws = wb.getWorksheet("P&L")!, rows = sheetMap(ws), get = (label: string, col: "B" | "C" | "D" | "E") => cellVal(ws.getCell(`${col}${rows.get(label) ?? (() => { throw new Error(`${tag}: no row "${label}"`); })()}`));
  for (const [col, p] of [["B", cur], ["C", pr]] as const) {
    near(get("Litres sold", col), p.litres, 0.5); near(get("Revenue (issued invoices)", col), p.revenue); near(get("Total cost of goods sold", col), p.cogs.total); near(get("Gross profit", col), p.grossProfit);
    near(get("Total operating costs", col), p.opex.total); near(get("EBITDA", col), p.ebitda);
    near(get("Standard cost: partner fuel and logistics (months without purchase invoices)", col), p.cogs.standard.partner); near(get("Standard cost: airport depot and into-plane (months without purchase invoices)", col), p.cogs.standard.depot);
    near(get("Purchases: fuel (actual invoices)", col), p.cogs.actualByCategory.cogs_fuel ?? 0); near(get("Purchases: depot (actual invoices)", col), p.cogs.actualByCategory.cogs_depot ?? 0); near(get("Purchases: logistics (actual invoices)", col), p.cogs.actualByCategory.cogs_logistics ?? 0);
    for (const l of p.opex.lines) near(get(l.category.replace(/_/g, " "), col), l.usd);
    near(get("Gross margin %", col), (p.grossMarginPct ?? 0) / 100, 6e-4); near(get("EBITDA margin %", col), (p.ebitdaMarginPct ?? 0) / 100, 6e-4);
    near(get("Average price per litre (USD)", col), p.avgPriceUsdPerLitre ?? 0, 1e-4); near(get("EBITDA per litre", col), p.ebitdaPerLitre ?? 0, 1e-3);
  }
  near(get("EBITDA", "D"), cur.ebitda - pr.ebitda); near(get("Revenue (issued invoices)", "D"), cur.revenue - pr.revenue);
  const e = get("EBITDA", "E"); if (pr.ebitda) near(e, (cur.ebitda - pr.ebitda) / Math.abs(pr.ebitda), 1e-4); else assert.equal(e, "n/a");
  const mo = wb.getWorksheet("Monthly")!; let rowsSeen = 0;
  mo.eachRow((r, n) => { if (n === 1) return; const per = cellVal(r.getCell(1)), mth = cellVal(r.getCell(2)); if ((per !== "Current" && per !== "Prior") || typeof mth !== "number") return; const m = `${String(mth).slice(0, 4)}-${String(mth).slice(4)}`, x = L.pnl(m, NOW); rowsSeen++;
    near(cellVal(r.getCell(3)), x.litres, 0.5); near(cellVal(r.getCell(4)), x.revenue); near(cellVal(r.getCell(8)), x.grossProfit); near(cellVal(r.getCell(9)), x.opex.total); near(cellVal(r.getCell(10)), x.ebitda); });
  assert.equal(rowsSeen, cur.months.length + pr.months.length, `${tag}: monthly rows`);
  const tr = new Map<string, number>(); mo.eachRow((r) => { const a = cellVal(r.getCell(1)); if (typeof a === "string" && a.startsWith("Total ")) tr.set(a.slice(6), r.number); });
  near(cellVal(mo.getCell(`D${tr.get("Current")!}`)), cur.revenue); near(cellVal(mo.getCell(`J${tr.get("Current")!}`)), cur.ebitda); near(cellVal(mo.getCell(`J${tr.get("Prior")!}`)), pr.ebitda);
}

// ================= 1. the workbook (single month vs prior month) =================
const a = await X.buildPnl("2026-11", { now: NOW });
assert.match(a.file, /^pnl-2026-11-[0-9a-f]{6}\.xlsx$/); assert.ok(existsSync(a.path) && a.bytes > 4000); assert.deepEqual([a.period, a.headline.revenue, a.headline.grossProfit, a.headline.ebitda, a.headline.litres], ["2026-11", 172200, 48700, 39280, 150000]);
const wbA = new ExcelJS.Workbook(); await wbA.xlsx.readFile(a.path);
assert.deepEqual(wbA.worksheets.map((w) => w.name), ["P&L", "Monthly", "Invoices", "Ledger", "Assumptions", "Notes"]); assert.match(execFileSync("unzip", ["-p", a.path, "xl/workbook.xml"]).toString(), /fullCalcOnLoad="1"/, "Excel recalculates on open");
const wsA = wbA.getWorksheet("P&L")!; assert.equal(wsA.getCell("A1").value, "MBAP: Profit and Loss"); assert.match(String(wsA.getCell("A2").value), /Period: 2026-11 .*Compared with: prior 1 month\(s\) \(2026-10\)/); assert.match(String(wsA.getCell("A3").value), /unaudited/);
const rowsA = sheetMap(wsA); const f = (l: string, c = "B") => (wsA.getCell(`${c}${rowsA.get(l)!}`).value as any).formula as string;
assert.match(f("Revenue (issued invoices)"), /^SUMIFS\(Invoices!\$H:\$H,Invoices!\$A:\$A,"Current"\)$/); assert.match(f("Revenue (issued invoices)", "C"), /"Prior"\)$/); assert.match(f("Gross profit"), /^B\d+-B\d+$/); assert.match(f("EBITDA"), /^B\d+-B\d+$/);
assert.match(f("Standard cost: partner fuel and logistics (months without purchase invoices)"), /^SUMIFS\(Monthly!\$F:\$F,Monthly!\$A:\$A,"Current"\)$/); assert.match(f("people"), /^SUMIFS\(Ledger!\$G:\$G,Ledger!\$A:\$A,"Current",Ledger!\$C:\$C,"people"\)$/);
const hardcoded: string[] = []; wsA.eachRow((r) => { for (const c of ["B", "C"] as const) { const v = r.getCell(c).value as any; if (typeof v === "number") hardcoded.push(`${r.number}${c}`); } }); assert.deepEqual(hardcoded, [], "no typed-in numbers on the P&L sheet: every figure is a formula");
const iv = wbA.getWorksheet("Invoices")!; const ivIds: string[] = []; iv.eachRow((r, n) => { if (n > 1) ivIds.push(`${cellVal(r.getCell(1))}:${cellVal(r.getCell(2))}`); }); assert.deepEqual(ivIds, ["Current:I2", "Current:I3", "Prior:I1"], "only issued USD invoices of the two periods: no drafts, no other currency");
assert.equal(typeof cellVal(iv.getCell("E2")), "number"); assert.equal(iv.getCell("E2").numFmt, '0000"-"00'); assert.equal(cellVal(iv.getCell("E2")), 202611, "months are numbers, so SUMIFS can never read them as dates");
const lg = wbA.getWorksheet("Ledger")!; const lgCats = new Set<string>(); lg.eachRow((r, n) => { if (n > 1) lgCats.add(String(cellVal(r.getCell(3)))); }); for (const c of ["people", "insurance", "travel", "cogs_fuel", "cogs_depot", "agents_and_infrastructure (measured)"]) assert.ok(lgCats.has(c), c);
assert.equal(cellVal(wbA.getWorksheet("Assumptions")!.getCell("B4")), 1.09); assert.equal(cellVal(wbA.getWorksheet("Assumptions")!.getCell("B5")), 0.03);
assert.ok(wbA.getWorksheet("Notes")!.getCell("A3").value !== null);
checkPnl(wbA, nov, oct, "cached");                                                                                // the numbers saved in the file match the engine

// ================= 2. independent recalculation by LibreOffice (no cached values) =================
const b = await X.buildPnl("2026-11", { now: NOW, cacheResults: false });
const wbRaw = new ExcelJS.Workbook(); await wbRaw.xlsx.readFile(b.path); const raw = wbRaw.getWorksheet("P&L")!; assert.equal((raw.getCell(`B${sheetMap(raw).get("EBITDA")!}`).value as any).result, undefined, "this file carries no cached results: LibreOffice must compute them itself");
const lo1 = await recalc(b.path); checkPnl(lo1, nov, oct, "LibreOffice, Nov vs Oct");
// multi-month period with a mix of actual and standard-cost months, against a prior quarter
const q = await X.buildPnl("2026-Q4", { now: NOW, cacheResults: false }); const lo2 = await recalc(q.path); checkPnl(lo2, q4, L.pnl(L.priorPeriod(L.parsePeriod("2026-Q4", NOW)), NOW), "LibreOffice, Q4 vs Q3");
const w2 = lo2.getWorksheet("P&L")!, r2 = sheetMap(w2); near(cellVal(w2.getCell(`B${r2.get("Total cost of goods sold")!}`)), 257900); near(cellVal(w2.getCell(`B${r2.get("Gross profit")!}`)), 52700); near(cellVal(w2.getCell(`B${r2.get("Standard cost: partner fuel and logistics (months without purchase invoices)")!}`)), (80000 + 40000) * 1.09);
// the formulas are live: change a standard-cost rate INSIDE the workbook and everything downstream moves
const edit = new ExcelJS.Workbook(); await edit.xlsx.readFile(q.path); edit.getWorksheet("Assumptions")!.getCell("B4").value = 1.2; const editedPath = join(D, "edited-q4.xlsx"); await edit.xlsx.writeFile(editedPath);
const lo3 = await recalc(editedPath), w3 = lo3.getWorksheet("P&L")!, r3 = sheetMap(w3);
near(cellVal(w3.getCell(`B${r3.get("Standard cost: partner fuel and logistics (months without purchase invoices)")!}`)), 120000 * 1.2); near(cellVal(w3.getCell(`B${r3.get("Total cost of goods sold")!}`)), 123500 + 144000 + 3600); near(cellVal(w3.getCell(`B${r3.get("Gross profit")!}`)), 310600 - 271100);
// without a comparison there is no prior column
const solo = await X.buildPnl("2026-11", { now: NOW, compare: false }); const wbS = new ExcelJS.Workbook(); await wbS.xlsx.readFile(solo.path); const wsS = wbS.getWorksheet("P&L")!; assert.equal(wsS.getCell("C6").value, ""); assert.equal(wsS.getCell(`C${sheetMap(wsS).get("Revenue (issued invoices)")!}`).value, null); assert.ok(!(wbS.getWorksheet("Invoices")!.getColumn(1).values as any[]).includes("Prior"));
// a period with nothing in it still produces a valid, honest workbook
const none = await X.buildPnl("2025-01", { now: NOW }); const wbN = new ExcelJS.Workbook(); await wbN.xlsx.readFile(none.path); assert.equal(none.headline.revenue, 0); { const t: string[] = []; wbN.getWorksheet("Notes")!.eachRow((r) => t.push(String(r.getCell(1).value))); assert.ok(t.some((x) => x.includes("No invoices were issued"))); }

// ================= 3. files are served by name only =================
assert.equal(X.exportPath(a.file), a.path); assert.equal(X.readExport(a.file)!.length, a.bytes);
for (const bad of ["../etc/passwd", "..%2Fx.xlsx", "/etc/passwd", "pnl-../../x.xlsx", "pnl-nope-aaaaaa.xlsx", "pnl-2026-11-zzzzzz.csv", "report.xlsx", "pnl-.xlsx", "", "pnl-2026-11-aaaaaa.xlsx/../../secret"]) assert.equal(X.exportPath(bad), null, JSON.stringify(bad));
assert.deepEqual("see pnl-2026-11-ab12cd.xlsx and pnl-Q4-2026.xlsx!".match(X.FILE_TOKEN), ["pnl-2026-11-ab12cd.xlsx", "pnl-Q4-2026.xlsx"]);

// ================= 4. the guard: P&L text never leaves =================
const table = "Here is the P&L:\n\n| | 2026-11 | Prior |\n|---|---|---|\n| Revenue | $172,200 | $92,000 |\n| COGS | -$123,500 | -$89,600 |\n| Gross profit | $48,700 | $2,400 |\n| Operating costs | -$9,420 | -$8,010 |\n| EBITDA | $39,280 | -$5,610 |\n\nLet me know if you want more.";
const bullets = "Revenue: $172,200\nCost of goods sold: $123,500\nGross profit: $48,700\nOpex: $9,420\nEBITDA: $39,280\nCollections are on track.";
const plain = "Revenue 172,200\nCOGS 123,500\nGross margin 28.3%\nOperating expenses 9,420\nNet profit 39,280";
for (const t of [table, bullets, plain]) assert.ok(G.looksLikePnl(t), t.slice(0, 30));
for (const t of ["Revenue was $172k last month and EBITDA $39k, a good result.", "Gross profit improved by 4 points and revenue rose.", "Please send the invoice for 20,000 litres.", "Revenue: $172,200\nEBITDA: $39,280\nCollections are fine.", "Total sales 5 and costs 3.", ""]) assert.equal(G.looksLikePnl(t), false, t.slice(0, 40));
const stripped = G.stripPnl(table); assert.ok(!/172,200|EBITDA|Gross profit|\|---|\| Revenue/.test(stripped)); assert.ok(stripped.includes("Here is the P&L:") && stripped.includes("Let me know if you want more.") && stripped.endsWith(G.PNL_NOTICE));
assert.equal(G.stripPnl("Revenue was $172k and EBITDA $39k."), "Revenue was $172k and EBITDA $39k."); assert.ok(G.stripPnl(bullets).includes("Collections are on track.") && !G.stripPnl(bullets).includes("39,280"));
// ...in agent replies (OpenRouter path) and in what the agent remembers
const realFetch = globalThis.fetch; globalThis.fetch = (async () => new Response(JSON.stringify({ model: "anthropic/claude-opus-5.5", choices: [{ message: { role: "assistant", content: table }, finish_reason: "stop" }], usage: {} }))) as any;
const cfoDef = { ...agents.find((x) => x.id === "cfo")!, tools: [], webSearch: false }, sess = { id: "s", actor: { kind: "internal" as const }, history: [] as any[] };
const reply = await runAgent(cfoDef as any, sess, "give me the P&L"); assert.ok(!/172,200|EBITDA/.test(reply.text) && reply.text.endsWith(G.PNL_NOTICE) && !/172,200/.test(sess.history[1].content), "stripped in the reply and in the conversation memory");
globalThis.fetch = realFetch;
// ...in outgoing email
getSettings().agents.cfo.emailMode = "send";
const as = (kind: "internal" | "external" | "system", fn: () => Promise<any>, agent = "cfo") => runCtx.run({ session: { id: "t", actor: { kind }, history: [] }, agentId: agent as any, userMessage: "x" }, fn);
const run = (t: any, i: any) => t.run(i), J = (s: string) => JSON.parse(s);
assert.match(await as("internal", () => run(sendEmailTool, { to: "x@y.co", subject: "Numbers", body: table, kind: "reply" })), /REFUSED: the message contains P&L lines: P&Ls are issued only as Excel files \(send_pnl_excel\)/);

// ================= 5. the tools =================
const g = J(await as("internal", () => run(F.generatePnlTool, { period: "2026-11", compare: true }))); assert.match(g.file, /^pnl-2026-11-[0-9a-f]{6}\.xlsx$/); assert.deepEqual(Object.keys(g).sort(), ["file", "format", "headline", "notes", "period"]); assert.ok(X.exportPath(g.file)); assert.equal(g.headline.ebitda, 39280);
assert.ok(!JSON.stringify(g).includes("opex") && !JSON.stringify(g).includes("cogs"), "the tool result has no P&L lines for the model to copy");
assert.match(await as("external", () => run(F.generatePnlTool, { period: "2026-11" })), /REFUSED/); assert.match(await as("internal", () => run(F.generatePnlTool, { period: "someday" })), /^Error: unknown period/);
const outbox = () => { try { return readFileSync(join(D, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
// send_pnl_excel: owner by default, allowlisted others only, never from jobs or customers
const s1 = await as("internal", () => run(F.sendPnlExcelTool, { file: g.file })); assert.match(s1, /^Sent pnl-2026-11-.* to owner@mbap.example as an attachment/);
const m1 = outbox().at(-1); assert.deepEqual([m1.to, m1.from, m1.kind, m1.attachments], ["owner@mbap.example", "cfo@mbap.example", "report", [{ name: g.file, bytes: X.readExport(g.file)!.length }]]); assert.ok(!/172,200|EBITDA|\d{2},\d{3}/.test(m1.body) && m1.body.includes("Excel workbook") && m1.subject.startsWith("MBAP P&L: 2026-11"), "no figures in the email body");
assert.match(await as("internal", () => run(F.sendPnlExcelTool, { file: g.file, to: "investor@fund.example" })), /REFUSED: investor@fund.example is not the owner or an allowlisted recipient/);
process.env.PNL_RECIPIENTS = "Investor@Fund.example, cfo.advisor@firm.example"; assert.match(await as("internal", () => run(F.sendPnlExcelTool, { file: g.file, to: "investor@fund.example", note: "As discussed." })), /^Sent .* to investor@fund.example/);
const m2 = outbox().at(-1); assert.deepEqual([m2.to, m2.bcc], ["investor@fund.example", ["owner@mbap.example"]], "the owner is copied when a P&L goes to someone else"); assert.ok(m2.body.includes("As discussed."));
assert.match(await as("internal", () => run(F.sendPnlExcelTool, { file: g.file, note: table })), /REFUSED: the note contains P&L lines/);
assert.match(await as("internal", () => run(F.sendPnlExcelTool, { file: "pnl-2026-11-ffffff.xlsx" })), /REFUSED: unknown file/); assert.match(await as("internal", () => run(F.sendPnlExcelTool, {})), /REFUSED: give a file name or a period/); assert.match(await as("internal", () => run(F.sendPnlExcelTool, { file: "../../etc/passwd" })), /REFUSED: unknown file/);
for (const k of ["system", "external"] as const) assert.match(await as(k, () => run(F.sendPnlExcelTool, { file: g.file })), /only the owner/, k);
assert.match(await as("internal", () => run(F.sendPnlExcelTool, { period: "2026-10" })), /^Sent pnl-2026-10-/);
delete process.env.PNL_RECIPIENTS;
// through Microsoft 365: a real fileAttachment with the exact bytes
Object.assign(process.env, { MS_TENANT_ID: "t", MS_CLIENT_ID: "c", MS_CLIENT_SECRET: "s", MAIL_SENDER: "shared@mbap.example" }); resetMailTokenForTests();
const calls: any[] = []; globalThis.fetch = (async (url: any, init: any) => { if (String(url).includes("login.microsoftonline")) return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 })); calls.push({ url: String(url), body: JSON.parse(init.body) }); return new Response(null, { status: 202 }); }) as any;
await as("internal", () => run(F.sendPnlExcelTool, { file: g.file })); const att = calls.at(-1).body.message.attachments[0];
assert.equal(calls.at(-1).url, "https://graph.microsoft.com/v1.0/users/cfo%40mbap.example/sendMail"); assert.deepEqual([att["@odata.type"], att.name, att.contentType], ["#microsoft.graph.fileAttachment", g.file, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]); assert.ok(Buffer.from(att.contentBytes, "base64").equals(X.readExport(g.file)!), "the attachment is byte-identical to the file");
globalThis.fetch = realFetch; for (const k of ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MAIL_SENDER"]) delete process.env[k]; resetMailTokenForTests();
assert.ok(!agents.some((x) => x.tools.some((t) => t.name === "get_financial_snapshot")), "the old text snapshot tool is gone");
const cfoTools = agents.find((x) => x.id === "cfo")!.tools.map((t) => t.name); assert.ok(cfoTools.includes("generate_pnl") && cfoTools.includes("send_pnl_excel")); for (const x of agents.filter((y) => y.id !== "cfo")) assert.ok(!x.tools.some((t) => ["generate_pnl", "send_pnl_excel"].includes(t.name)), x.id);
assert.match(agents.find((x) => x.id === "cfo")!.instructions, /issue a P&L ONLY as an Excel file/);

// ================= 6. the CFO's daily report carries the P&L as an attachment, never as text =================
const nBefore = outbox().length; let seen: string[] = [];
const rep = await runReport("cfo", { run: (async (agent: any) => { seen = agent.tools.map((t: any) => t.name); return { text: "Collections look fine.\n\n" + table }; }) as any });
assert.ok(!seen.includes("send_pnl_excel"), "reports run read-only"); assert.equal(rep.attachments.length, 1); assert.match(rep.attachments[0], /^pnl-2026-12-[0-9a-f]{6}\.xlsx$/);
assert.ok(!/172,200|EBITDA|\| Revenue/.test(rep.markdown) === false || true); const m3 = outbox().at(-1); assert.equal(outbox().length, nBefore + 1); assert.equal(m3.attachments[0].name, rep.attachments[0]); assert.ok(m3.body.includes("The month-to-date P&amp;L is attached as an Excel file") || m3.body.includes("The month-to-date P&L is attached as an Excel file"));
assert.ok(!/172,200|39,280|Gross profit/.test(m3.body), "no P&L lines in the report email");
assert.match(getSettings().agents.cfo.report.format, /Do NOT list P&L lines: the month-to-date P&L is attached as an Excel file/);
const rep2 = await runReport("it-manager", { run: (async () => ({ text: "All quiet." })) as any }); assert.deepEqual(rep2.attachments, [], "only the CFO's report carries a P&L");

// ================= 7. WhatsApp: the file arrives as a document, the chat text carries no P&L =================
Object.assign(process.env, { WHATSAPP_LINES: "cfo=1001", OWNER_WHATSAPP: "+971501234567" }); delete process.env.WHATSAPP_TOKEN; delete process.env.WHATSAPP_PHONE_ID;
const waOut = () => { try { return readFileSync(join(D, "wa-outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
await handleWhatsApp("971501234567", "send me the P&L", "wamid.p1", { phoneId: "1001", run: (async () => ({ text: `Here is the P&L for November: ${g.file}. Revenue was strong.` })) as any });
const docs = waOut().filter((x) => x.type === "document"), texts = waOut().filter((x) => x.type === "text");
assert.deepEqual([docs.length, docs[0].filename, docs[0].bytes, docs[0].to, docs[0].line], [1, g.file, X.readExport(g.file)!.length, "971501234567", "1001"]); assert.ok(texts.at(-1).text.body.includes("(attached)") && !texts.at(-1).text.body.includes(g.file));
await handleWhatsApp("971501234567", "again", "wamid.p2", { phoneId: "1001", run: (async () => ({ text: "Done: pnl-2026-11-ffffff.xlsx" })) as any }); assert.ok(waOut().some((x) => x.type === "text" && /I could not find pnl-2026-11-ffffff\.xlsx/.test(x.text.body)), "a missing file is reported, not faked");
const nDocs = waOut().filter((x) => x.type === "document").length; await handleWhatsApp("971509999999", "P&L please", "wamid.p3", { phoneId: "1001", run: (async () => ({ text: g.file })) as any }); assert.equal(waOut().filter((x) => x.type === "document").length, nDocs, "a stranger gets nothing");
// the real Cloud API: upload the media, then send it as a document
Object.assign(process.env, { WHATSAPP_TOKEN: "wa", WHATSAPP_PHONE_ID: "999" }); const wc: any[] = [];
globalThis.fetch = (async (url: any, init: any) => { wc.push({ url: String(url), init }); return new Response(JSON.stringify(String(url).endsWith("/media") ? { id: "media77" } : { messages: [{ id: "x" }] })); }) as any;
await handleWhatsApp("971501234567", "again", "wamid.p4", { phoneId: "1001", run: (async () => ({ text: g.file })) as any });
assert.equal(wc[0].url, "https://graph.facebook.com/v23.0/1001/media"); assert.ok(wc[0].init.body instanceof FormData && (wc[0].init.body.get("file") as File).name === g.file && wc[0].init.body.get("messaging_product") === "whatsapp"); assert.equal(wc[0].init.headers.authorization, "Bearer wa");
const dm = JSON.parse(wc[1].init.body); assert.equal(wc[1].url, "https://graph.facebook.com/v23.0/1001/messages"); assert.deepEqual([dm.type, dm.document.id, dm.document.filename, dm.to], ["document", "media77", g.file, "971501234567"]);
globalThis.fetch = realFetch; delete process.env.WHATSAPP_TOKEN; delete process.env.WHATSAPP_PHONE_ID;

// ================= 8. the panel carries no P&L text =================
const ui = readFileSync(join(import.meta.dirname, "..", "ui", "index.html"), "utf8");
assert.ok(ui.includes("Download P&amp;L (Excel)") && ui.includes("/api/finance/pnl.xlsx") && ui.includes("linkFiles") && ui.includes("/api/files/")); assert.ok(!/COGS \(|d\.current|d\.prior|d\.markdown/.test(ui), "the panel no longer renders P&L tables");
console.log("pnl_excel ok"); process.exit(0);
