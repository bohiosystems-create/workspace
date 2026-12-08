import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";

/**
 * Financial reports Instinct writes (P&L, cash, receivables, sales, cost of sales...), kept on the server so the owner reads them in tellus (Reports tab).
 * POST /api/v1/reports {title, kind?, period?, body}. Plain text or Markdown; shown as text, never run as HTML. The last 500 are kept.
 */
export interface Report { id: string; ts: string; title: string; kind: string; period?: string; body: string; by: "instinct" }
type Store = { seq: number; reports: Report[] };
const st = () => loadJson<Store>("reports", { seq: 0, reports: [] });
const str = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : undefined);
export function addReport(b: any, now = new Date()): { status: number; body: unknown } {
  const title = str(b?.title, 160), body = typeof b?.body === "string" ? b.body.trim() : "";
  if (!title || !body) return { status: 400, body: { error: "title and body are required" } };
  if (body.length > 200_000) return { status: 400, body: { error: "body is longer than 200,000 characters" } };
  const s = st(), r: Report = { id: `R-${String(++s.seq).padStart(5, "0")}`, ts: now.toISOString(), title, kind: str(b?.kind, 40) ?? "financial", period: str(b?.period, 60), body, by: "instinct" };
  s.reports = [...s.reports, r].slice(-500); saveJson("reports", s); audit({ type: "report_received", id: r.id, kind: r.kind, chars: body.length });
  return { status: 200, body: { id: r.id, recorded: true } };
}
export const listReports = () => st().reports.slice().reverse().map(({ body, ...r }) => ({ ...r, chars: body.length }));
export const getReport = (id: string) => st().reports.find((r) => r.id === id);
