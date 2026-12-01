import ExcelJS from "exceljs";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { invoices } from "../data/store.js";
import { COGS_CATS, monthExpenses, parsePeriod, pnl, priorPeriod, type Pnl, type Period } from "./ledger.js";
import { costForMonth } from "./itcosts.js";
import { DATA_DIR } from "./persist.js";
import { PRICING } from "../knowledge/pricing.js";

/**
 * P&Ls are issued ONLY as Excel files. The workbook uses live formulas that tie back to the Invoices and Ledger sheets (SUMIFS), so every figure can be
 * audited and the standard-cost rates changed on the Assumptions sheet. Cached results are stored so previews and phones show numbers; Excel recalculates on open.
 */
const TECH = "agents_and_infrastructure (measured)";
export const exportsDir = () => resolve(DATA_DIR(), "exports");
export const PNL_FILE = /^pnl-[A-Za-z0-9._-]{3,80}\.xlsx$/;
export const FILE_TOKEN = /\bpnl-[A-Za-z0-9._-]{3,80}\.xlsx\b/g;
/** Resolve an exported file by name; refuses anything that is not a plain file name inside the exports folder. */
export function exportPath(name: string): string | null {
  if (!PNL_FILE.test(name) || name.includes("..")) return null;
  const p = resolve(exportsDir(), name); return p.startsWith(exportsDir() + "/") && existsSync(p) ? p : null;
}
export const readExport = (name: string): Buffer | null => { const p = exportPath(name); return p ? readFileSync(p) : null; };

const MONTH_FMT = '0000"-"00', mnum = (m: string) => Number(m.replace("-", ""));   // month as a NUMBER (202611): text like "2026-11" can be read as a date by SUMIFS
const NUM = "#,##0;-#,##0", NUM2 = "#,##0.00;-#,##0.00", PRICE = "0.000", PCT = "0.0%";
const HEAD = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FF000000" } };
const thin = { style: "thin" as const, color: { argb: "FF000000" } };

interface Src { label: string; months: string[]; p: Pnl }
function invRows(months: string[]) { const set = new Set(months); return [...invoices.values()].filter((v) => v.status !== "draft" && v.issued && set.has(v.issued.slice(0, 7)) && v.currency === "USD").sort((a, b) => a.issued!.localeCompare(b.issued!)); }

export interface PnlFile { file: string; path: string; period: string; headline: { revenue: number; grossProfit: number; ebitda: number; ebitdaMarginPct: number | null; litres: number }; notes: string[]; bytes: number }

export async function buildPnl(spec: string, o: { compare?: boolean; now?: Date; cacheResults?: boolean } = {}): Promise<PnlFile> {
  const now = o.now ?? new Date(), cache = o.cacheResults !== false, per: Period = parsePeriod(spec, now), cmp = o.compare !== false;
  const cur: Src = { label: per.label, months: per.months, p: pnl(per, now) }, prior = priorPeriod(per), pr: Src | null = cmp ? { label: prior.label, months: prior.months, p: pnl(prior, now) } : null;
  const wb = new ExcelJS.Workbook(); wb.creator = "MBAP CFO agent"; wb.created = now; wb.calcProperties = { fullCalcOnLoad: true };
  const F = (formula: string, result: number | string) => (cache ? { formula, result } : { formula });

  // ---- Assumptions
  const as = wb.addWorksheet("Assumptions"); as.columns = [{ width: 58 }, { width: 14 }, { width: 60 }];
  as.getCell("A1").value = "Assumptions"; as.getCell("A1").font = { bold: true, size: 14 };
  as.getRow(3).values = ["Standard cost per litre (used only when no purchase invoices are recorded for a period)", "USD/L", ""]; as.getRow(3).font = { bold: true };
  as.getRow(4).values = ["Partner fuel and logistics", PRICING.partner.price, "Fuel $" + PRICING.partner.fuel + " + logistics/fee $" + PRICING.partner.logisticsFee]; as.getRow(5).values = ["Airport depot and into-plane", PRICING.depotIntoPlane, ""];
  for (const r of [4, 5]) { as.getCell(`B${r}`).numFmt = PRICE; as.getCell(`B${r}`).border = { bottom: thin, top: thin, left: thin, right: thin }; }
  as.getCell("A7").value = "Change the two rates above and the P&L recalculates."; as.getCell("A7").font = { italic: true };

  // ---- Invoices (the revenue evidence)
  const iv = wb.addWorksheet("Invoices"); iv.columns = [{ header: "Period", width: 10 }, { header: "Invoice", width: 12 }, { header: "Customer", width: 28 }, { header: "Issued", width: 12 }, { header: "Month", width: 10 }, { header: "Litres", width: 12 }, { header: "Price per litre", width: 14 }, { header: "Amount USD", width: 14 }];
  const ivRows: { period: string; v: ReturnType<typeof invRows>[number] }[] = [...invRows(cur.months).map((v) => ({ period: "Current", v })), ...(pr ? invRows(pr.months).map((v) => ({ period: "Prior", v })) : [])];
  for (const { period, v } of ivRows) iv.addRow([period, v.id, v.customer, v.issued, mnum(v.issued!.slice(0, 7)), v.litres, v.pricePerLitre, v.amount]);
  iv.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } }; iv.getRow(1).fill = HEAD; iv.views = [{ state: "frozen", ySplit: 1 }];
  for (let r = 2; r <= iv.rowCount; r++) { iv.getCell(`E${r}`).numFmt = MONTH_FMT; iv.getCell(`F${r}`).numFmt = NUM; iv.getCell(`G${r}`).numFmt = PRICE; iv.getCell(`H${r}`).numFmt = NUM2; }

  // ---- Ledger (costs: recurring and annual items already expanded to the month)
  const lg = wb.addWorksheet("Ledger"); lg.columns = [{ header: "Period", width: 10 }, { header: "Month", width: 10 }, { header: "Category", width: 34 }, { header: "Vendor", width: 24 }, { header: "Description", width: 34 }, { header: "Basis", width: 16 }, { header: "Amount USD", width: 14 }];
  const lgRow = (period: string, months: string[]) => { for (const m of months) { for (const e of monthExpenses(m)) lg.addRow([period, mnum(m), e.category, e.vendor, e.description, e.recurring === "annual" ? "annual / 12" : e.recurring ? "monthly" : "one-off", +e.monthUsd.toFixed(2)]); const t = costForMonth(m).totalUsd; if (t) lg.addRow([period, mnum(m), TECH, "Measured by the IT manager", "Model, search, messaging, voice, hosting", "measured", +t.toFixed(2)]); } };
  lgRow("Current", cur.months); if (pr) lgRow("Prior", pr.months);
  lg.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } }; lg.getRow(1).fill = HEAD; lg.views = [{ state: "frozen", ySplit: 1 }];
  for (let r = 2; r <= lg.rowCount; r++) { lg.getCell(`B${r}`).numFmt = MONTH_FMT; lg.getCell(`G${r}`).numFmt = NUM2; }

  // ---- P&L
  const ws = wb.addWorksheet("P&L", { views: [{ state: "frozen", xSplit: 1, ySplit: 6 }], pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  ws.columns = [{ width: 46 }, { width: 18 }, { width: 18 }, { width: 16 }, { width: 12 }];
  ws.getCell("A1").value = "MBAP: Profit and Loss"; ws.getCell("A1").font = { bold: true, size: 16 };
  ws.getCell("A2").value = `Period: ${cur.label}${pr ? `   Compared with: ${pr.label} (${pr.months[0]}${pr.months.length > 1 ? " to " + pr.months.at(-1) : ""})` : ""}`; ws.getCell("A3").value = "USD. Management accounts, unaudited. Prepared by the MBAP CFO agent on " + now.toISOString().slice(0, 10) + ".";
  ws.getCell("A4").value = "Every figure is a formula over the Invoices and Ledger sheets; standard-cost rates are on the Assumptions sheet."; ws.getCell("A4").font = { italic: true };
  const head = ws.getRow(6); head.values = ["", cur.label, pr ? pr.label : "", pr ? "Change" : "", pr ? "Change %" : ""]; head.font = { bold: true, color: { argb: "FFFFFFFF" } }; head.fill = HEAD; head.alignment = { horizontal: "right" }; ws.getCell("A6").value = "USD";
  let r = 7; const rows: Record<string, number> = {};
  const line = (key: string, label: string, fc: (col: "B" | "C", s: Src, tag: string) => { f: string; v: number | string }, fmt = NUM, opts: { bold?: boolean; top?: boolean; change?: boolean; pct?: boolean } = {}) => {
    rows[key] = r; ws.getCell(`A${r}`).value = label;
    for (const [col, s, tag] of [["B", cur, "Current"], ["C", pr, "Prior"]] as const) { if (!s) continue; const x = fc(col, s, tag); ws.getCell(`${col}${r}`).value = F(x.f, x.v); ws.getCell(`${col}${r}`).numFmt = fmt; }
    if (pr && opts.change !== false) { const dv = opts.pct ? 0 : 0; void dv; ws.getCell(`D${r}`).value = F(`B${r}-C${r}`, 0); ws.getCell(`D${r}`).numFmt = opts.pct ? "0.0%;-0.0%" : fmt; if (!opts.pct) { ws.getCell(`E${r}`).value = F(`IFERROR(D${r}/ABS(C${r}),"n/a")`, 0); ws.getCell(`E${r}`).numFmt = "0.0%;-0.0%"; ws.getCell(`E${r}`).alignment = { horizontal: "right" }; } }
    if (opts.bold) ws.getRow(r).font = { bold: true }; if (opts.top) for (const c of ["A", "B", "C", "D", "E"]) ws.getCell(`${c}${r}`).border = { top: thin }; r++;
  };
  const sec = (label: string) => { ws.getCell(`A${r}`).value = label; ws.getCell(`A${r}`).font = { bold: true, underline: true }; r++; };
  const sumifs = (col: "B" | "C", extra = "") => `SUMIFS(Invoices!$${extra || "H"}:$${extra || "H"},Invoices!$A:$A,"${col === "B" ? "Current" : "Prior"}")`;
  const led = (col: "B" | "C", cat: string) => `SUMIFS(Ledger!$G:$G,Ledger!$A:$A,"${col === "B" ? "Current" : "Prior"}",Ledger!$C:$C,"${cat}")`;

  sec("Volume and price");
  line("litres", "Litres sold", (c, s, t) => ({ f: sumifs(c, "F"), v: s.p.litres }), NUM);
  line("price", "Average price per litre (USD)", (c, s) => ({ f: `IFERROR(${c}${rows.litres + 2 + 0}/${c}${rows.litres},0)`, v: s.p.avgPriceUsdPerLitre ?? 0 }), PRICE);   // fixed below once the revenue row is known
  r++; sec("Revenue");
  line("revenue", "Revenue (issued invoices)", (c, s) => ({ f: sumifs(c), v: s.p.revenue }), NUM, { bold: true });
  ws.getCell(`B${rows.price}`).value = F(`IFERROR(B${rows.revenue}/B${rows.litres},0)`, cur.p.avgPriceUsdPerLitre ?? 0); if (pr) ws.getCell(`C${rows.price}`).value = F(`IFERROR(C${rows.revenue}/C${rows.litres},0)`, pr.p.avgPriceUsdPerLitre ?? 0);
  r++; sec("Cost of goods sold");
  const cogsAct = (cat: string) => (c: "B" | "C", s: Src) => ({ f: led(c, cat), v: s.p.cogs.actualByCategory[cat] ?? 0 });
  const cogsKeys: string[] = []; for (const cat of COGS_CATS) { const k = "c_" + cat; cogsKeys.push(k); line(k, `${cat.replace("cogs_", "Purchases: ")} (actual invoices)`, cogsAct(cat)); }
  const std = (c: "B" | "C", col: "F" | "G") => `SUMIFS(Monthly!$${col}:$${col},Monthly!$A:$A,"${c === "B" ? "Current" : "Prior"}")`;
  line("c_partner", "Standard cost: partner fuel and logistics (months without purchase invoices)", (c, s) => ({ f: std(c, "F"), v: s.p.cogs.standard.partner }));
  line("c_depot", "Standard cost: airport depot and into-plane (months without purchase invoices)", (c, s) => ({ f: std(c, "G"), v: s.p.cogs.standard.depot }));
  line("cogs", "Total cost of goods sold", (c, s) => ({ f: `SUM(${c}${rows[cogsKeys[0]]}:${c}${rows.c_depot})`, v: s.p.cogs.total }), NUM, { bold: true, top: true });
  r++; line("gross", "Gross profit", (c, s) => ({ f: `${c}${rows.revenue}-${c}${rows.cogs}`, v: s.p.grossProfit }), NUM, { bold: true, top: true });
  line("gm", "Gross margin %", (c, s) => ({ f: `IFERROR(${c}${rows.gross}/${c}${rows.revenue},0)`, v: (s.p.grossMarginPct ?? 0) / 100 }), PCT, { pct: true });
  r++; sec("Operating costs");
  const cats = [...new Set([...cur.p.opex.lines, ...(pr?.p.opex.lines ?? [])].map((l) => l.category))], opKeys: string[] = [];
  for (const cat of cats) { const k = "o_" + cat; opKeys.push(k); line(k, cat.replace(/_/g, " "), (c, s) => ({ f: led(c, cat), v: s.p.opex.lines.find((l) => l.category === cat)?.usd ?? 0 })); }
  if (!cats.length) { rows.o_none = r; ws.getCell(`A${r}`).value = "(no operating costs recorded)"; r++; }
  line("opex", "Total operating costs", (c, s) => ({ f: cats.length ? `SUM(${c}${rows[opKeys[0]]}:${c}${rows[opKeys.at(-1)!]})` : "0", v: s.p.opex.total }), NUM, { bold: true, top: true });
  r++; line("ebitda", "EBITDA", (c, s) => ({ f: `${c}${rows.gross}-${c}${rows.opex}`, v: s.p.ebitda }), NUM, { bold: true, top: true });
  for (const c of ["A", "B", "C", "D", "E"]) ws.getCell(`${c}${rows.ebitda}`).border = { top: thin, bottom: { style: "double", color: { argb: "FF000000" } } };
  line("em", "EBITDA margin %", (c, s) => ({ f: `IFERROR(${c}${rows.ebitda}/${c}${rows.revenue},0)`, v: (s.p.ebitdaMarginPct ?? 0) / 100 }), PCT, { pct: true });
  r++; sec("Per litre (USD)");
  line("gpl", "Gross profit per litre", (c, s) => ({ f: `IFERROR(${c}${rows.gross}/${c}${rows.litres},0)`, v: s.p.grossPerLitre ?? 0 }), PRICE);
  line("epl", "EBITDA per litre", (c, s) => ({ f: `IFERROR(${c}${rows.ebitda}/${c}${rows.litres},0)`, v: s.p.ebitdaPerLitre ?? 0 }), PRICE);
  // cached change values (formulas above carry placeholders): set results explicitly
  if (cache && pr) for (const key of Object.keys(rows)) { const rr = rows[key], b = ws.getCell(`B${rr}`).value as { result?: number } | null, c = ws.getCell(`C${rr}`).value as { result?: number } | null; if (b && c && typeof b === "object" && "formula" in b && typeof b.result === "number" && typeof c?.result === "number") { const d = b.result - c.result; if (ws.getCell(`D${rr}`).value) ws.getCell(`D${rr}`).value = { formula: `B${rr}-C${rr}`, result: d }; if (ws.getCell(`E${rr}`).value) ws.getCell(`E${rr}`).value = { formula: `IFERROR(D${rr}/ABS(C${rr}),"n/a")`, result: c.result ? d / Math.abs(c.result) : "n/a" }; } }

  // ---- Monthly: COGS is decided per month (actual purchase entries if the month has any, otherwise standard cost on that month's litres)
  const mo = wb.addWorksheet("Monthly");
  mo.columns = [{ header: "Period", width: 10 }, { header: "Month", width: 10 }, { header: "Litres", width: 12 }, { header: "Revenue", width: 14 }, { header: "Actual COGS", width: 14 }, { header: "Std partner", width: 14 }, { header: "Std depot", width: 14 }, { header: "Gross profit", width: 14 }, { header: "Operating costs", width: 16 }, { header: "EBITDA", width: 14 }];
  mo.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } }; mo.getRow(1).fill = HEAD; mo.views = [{ state: "frozen", ySplit: 1 }];
  let n = 2;
  for (const [tag, src] of [["Current", cur], ["Prior", pr]] as const) {
    if (!src) continue;
    for (const m of src.months) {
      const x = pnl(m, now), actual = Object.values(x.cogs.actualByCategory).reduce((a2, b2) => a2 + b2, 0), ledgerMonth = `SUMIFS(Ledger!$G:$G,Ledger!$A:$A,$A${n},Ledger!$B:$B,$B${n})`;
      mo.getCell(`A${n}`).value = tag; mo.getCell(`B${n}`).value = mnum(m); mo.getCell(`B${n}`).numFmt = MONTH_FMT;
      mo.getCell(`C${n}`).value = F(`SUMIFS(Invoices!$F:$F,Invoices!$A:$A,$A${n},Invoices!$E:$E,$B${n})`, x.litres);
      mo.getCell(`D${n}`).value = F(`SUMIFS(Invoices!$H:$H,Invoices!$A:$A,$A${n},Invoices!$E:$E,$B${n})`, x.revenue);
      mo.getCell(`E${n}`).value = F(`SUMIFS(Ledger!$G:$G,Ledger!$A:$A,$A${n},Ledger!$B:$B,$B${n},Ledger!$C:$C,"cogs_*")`, actual);
      mo.getCell(`F${n}`).value = F(`IF(E${n}>0,0,C${n}*Assumptions!$B$4)`, x.cogs.standard.partner);
      mo.getCell(`G${n}`).value = F(`IF(E${n}>0,0,C${n}*Assumptions!$B$5)`, x.cogs.standard.depot);
      mo.getCell(`H${n}`).value = F(`D${n}-E${n}-F${n}-G${n}`, x.grossProfit);
      mo.getCell(`I${n}`).value = F(`${ledgerMonth}-E${n}`, x.opex.total);
      mo.getCell(`J${n}`).value = F(`H${n}-I${n}`, x.ebitda);
      for (const c of ["C", "D", "E", "F", "G", "H", "I", "J"]) mo.getCell(`${c}${n}`).numFmt = NUM;
      n++;
    }
  }
  const lastRow = n - 1;
  mo.getCell(`A${n + 1}`).value = "Totals"; mo.getCell(`A${n + 1}`).font = { bold: true };
  let k = 0;
  for (const [tag, src] of [["Current", cur], ["Prior", pr]] as const) {
    if (!src) continue;
    const rr = n + 2 + k++, t = src.p;
    const vals: Record<string, number> = { C: t.litres, D: t.revenue, E: Object.values(t.cogs.actualByCategory).reduce((a2, b2) => a2 + b2, 0), F: t.cogs.standard.partner, G: t.cogs.standard.depot, H: t.grossProfit, I: t.opex.total, J: t.ebitda };
    mo.getCell(`A${rr}`).value = `Total ${tag}`; mo.getCell(`A${rr}`).font = { bold: true };
    for (const c of Object.keys(vals)) {
      mo.getCell(`${c}${rr}`).value = F(`SUMIFS(${c}$2:${c}$${lastRow},$A$2:$A$${lastRow},"${tag}")`, vals[c]);
      mo.getCell(`${c}${rr}`).numFmt = NUM; mo.getCell(`${c}${rr}`).font = { bold: true }; mo.getCell(`${c}${rr}`).border = { top: thin };
    }
  }

  // ---- Notes
  const nt = wb.addWorksheet("Notes"); nt.columns = [{ width: 120 }]; nt.getCell("A1").value = "Notes and data quality"; nt.getCell("A1").font = { bold: true, size: 14 };
  const notes = [...cur.p.notes, ...(pr ? pr.p.notes.map((n) => `Prior period: ${n}`) : []), `Receivables more than 45 days overdue at ${now.toISOString().slice(0, 10)}: USD ${cur.p.receivablesAtRisk.toLocaleString("en-US")}.`, "Revenue is recognised on invoice issue date. COGS is decided month by month: actual purchase invoices where the month has any, otherwise the standard cost on the Assumptions sheet applied to that month's litres (see the Monthly sheet). Operating costs come from the expense ledger (annual items spread over 12 months) plus the measured cost of the agents and infrastructure.", "These are management accounts, not audited and not a substitute for statutory accounts."];
  notes.forEach((n, i) => { nt.getCell(`A${i + 3}`).value = n; nt.getCell(`A${i + 3}`).alignment = { wrapText: true, vertical: "top" }; });

  const ORDER = ["P&L", "Monthly", "Invoices", "Ledger", "Assumptions", "Notes"];
  wb.worksheets.forEach((w) => { (w as any).orderNo = ORDER.indexOf(w.name); });
  wb.views = [{ activeTab: 0, x: 0, y: 0, width: 10000, height: 20000, firstSheet: 0, visibility: "visible" }];
  mkdirSync(exportsDir(), { recursive: true });
  const file = `pnl-${cur.label.replace(/[^A-Za-z0-9.-]+/g, "-").replace(/^-|-$/g, "")}-${randomBytes(3).toString("hex")}.xlsx`, path = join(exportsDir(), file);
  await wb.xlsx.writeFile(path);
  return { file, path, period: cur.label, headline: { revenue: cur.p.revenue, grossProfit: cur.p.grossProfit, ebitda: cur.p.ebitda, ebitdaMarginPct: cur.p.ebitdaMarginPct, litres: cur.p.litres }, notes: cur.p.notes, bytes: readFileSync(path).length };
}
