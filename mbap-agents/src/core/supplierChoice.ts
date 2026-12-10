import { loadJson, saveJson } from "./persist.js";
import { audit } from "./audit.js";
import { tellOwner } from "./ownerNotify.js";
import { recommendSupplier, type Candidate } from "./supplierVolume.js";
import { listSuppliers } from "./procurement.js";
import type { Session } from "./types.js";

/**
 * The supplier choice, asked of the owner the moment it exists: when a quote request comes in for an airport where more than one
 * cleared supplier has a live price, tellus pops up its recommendation (price weighed against the volume we bring each supplier,
 * supplierVolume.ts) and emails it. The owner picks one in the pop-up, or tells the desk; that choice goes with the request into the
 * order, so the fuel request goes to that supplier. If the owner has not chosen by the time the order opens, it asks again then
 * (the fuel request waits). tellus never chooses when there is a choice.
 */
export interface Notice { id: string; ts: string; ref: string; airport: string; litres: number; text: string; options: Option[]; status: "open" | "chosen" | "dismissed"; chosen?: { supplierId: string; name: string; at: string }; test?: boolean }
export type Option = Pick<Candidate, "supplierId" | "name" | "costUsdPerL" | "premiumUsdPerL" | "extraUsd" | "recommended" | "cheapest" | "allowed" | "reasons">;
interface Store { seq: number; notices: Notice[]; /** the owner's choice per request (root quote id) */ byQuote: Record<string, { supplierId: string; name: string; at: string }> }
const st = (): Store => { const s = loadJson<Store>("supplier-choices", { seq: 0, notices: [], byQuote: {} }); s.notices ??= []; s.byQuote ??= {}; return s; };
const save = (s: Store) => saveJson("supplier-choices", s);
type QLite = { id: string; revisionOf?: string; airport?: string; litres?: number; priceUsdPerL?: number; contact?: { company?: string }; requestText?: string; test?: boolean };
/** The first quote of a request (revisions point back to it): a choice belongs to the request, not to one revision. */
export function rootQuote(id: string): string { const qs = loadJson<{ quotes: QLite[] }>("quotes", { quotes: [] }).quotes; let q = qs.find((x) => x.id === id), n = 0; while (q?.revisionOf && n++ < 50) { const p = qs.find((x) => x.id === q!.revisionOf); if (!p) break; q = p; } return q?.id ?? id; }
export const choiceFor = (quoteId: string) => st().byQuote[rootQuote(quoteId)];
export const openNotices = () => st().notices.filter((n) => n.status === "open").sort((a, b) => b.ts.localeCompare(a.ts));

const optionLine = (o: Option) => `- ${o.name}: ${o.costUsdPerL} USD/L${o.premiumUsdPerL ? ` (+${o.premiumUsdPerL.toFixed(4)}, ${o.extraUsd.toLocaleString("en-US")} USD on this request)` : " (cheapest)"}${o.recommended ? " **recommended**" : ""}`;
/** Ask the owner which supplier to use (pop-up in tellus and an email), once per request and airport. Returns the notice, or null when there is nothing to choose. */
export function askSupplierChoice(ref: string, airport: string, litres: number, sellUsdPerL: number | undefined, test: boolean, now = new Date()): Notice | null {
  const s = st(), key = /^Q-/.test(ref) ? rootQuote(ref) : ref;
  if (/^Q-/.test(key) && s.byQuote[key]) return null; // already chosen for this request
  const open = s.notices.find((n) => n.ref === key && n.status === "open" && n.airport === airport); if (open) return open;
  const r = recommendSupplier(airport, litres, { sellUsdPerL }, now); if (r.candidates.length < 2) return null;
  const options: Option[] = r.candidates.map(({ supplierId, name, costUsdPerL, premiumUsdPerL, extraUsd, recommended, cheapest, allowed, reasons }) => ({ supplierId, name, costUsdPerL, premiumUsdPerL, extraUsd, recommended, cheapest, allowed, reasons }));
  for (const n of s.notices) if (n.ref === key && n.status === "open") n.status = "dismissed"; // the airport changed: the old question is void
  const n: Notice = { id: `N-${String(++s.seq).padStart(4, "0")}`, ts: now.toISOString(), ref: key, airport, litres, text: r.text, options, status: "open", ...(test ? { test } : {}) };
  s.notices.push(n); s.notices = s.notices.slice(-200); save(s); audit({ type: "supplier_choice_asked", ref: key, airport, candidates: options.length, recommended: r.recommended });
  void tellOwner(`Which supplier for ${key} at ${airport}${test ? " (TEST)" : ""}?`, `${key}: ${litres.toLocaleString("en-US")} L at ${airport}. More than one of our suppliers can fuel here.\n\n${r.text}\n\n${options.map(optionLine).join("\n")}\n\nChoose in the pop-up in tellus, or tell the desk "use <supplier> for ${key}". You decide; the fuel request goes to your choice.`, `choice:${key}`).catch(() => undefined);
  return n;
}
/** A quote request was drafted or changed: ask now if its airport has several suppliers. Never throws. */
export function onQuoteDrafted(q: QLite, now = new Date()) {
  try { if (!q.airport || !(q.litres && q.litres > 0)) return; const test = !!q.test || /^\s*test\s*$/i.test(q.contact?.company ?? "") || /^\s*TEST\b/.test(q.requestText ?? ""); askSupplierChoice(q.id, q.airport, q.litres, q.priceUsdPerL, test, now); }
  catch (e) { audit({ type: "supplier_choice_failed", ref: q.id, error: String(e).slice(0, 120) }); }
}
/** Record the owner's choice for a request (and close its questions). Used by the pop-up, the desk and the order. */
export function recordChoice(quoteId: string, supplierId: string, refs: string[], now = new Date()): { supplierId: string; name: string } | string {
  const sup = listSuppliers().find((x) => x.id === supplierId || x.name.toLowerCase() === supplierId.trim().toLowerCase()); if (!sup) return "REFUSED: unknown supplier.";
  if (sup.status !== "incumbent" && sup.status !== "approved") return `REFUSED: ${sup.name} is not a cleared supplier.`;
  const s = st(), root = rootQuote(quoteId), at = now.toISOString(); s.byQuote[root] = { supplierId: sup.id, name: sup.name, at };
  for (const n of s.notices) if (n.status === "open" && (n.ref === root || refs.includes(n.ref))) { n.status = "chosen"; n.chosen = { supplierId: sup.id, name: sup.name, at }; }
  save(s); audit({ type: "supplier_choice_recorded", quote: root, supplierId: sup.id }); return { supplierId: sup.id, name: sup.name };
}
/** The owner chose in the pop-up (or the desk named the request). An order already open for the request gets the supplier at once. */
export async function chooseForRef(ref: string, supplierId: string, actor: Session["actor"]["kind"], now = new Date()): Promise<string> {
  if (actor !== "internal" && actor !== "system") return "REFUSED: owner only.";
  const R = ref.trim().toUpperCase(), L = await import("./logistics.js");
  if (/^U-\d+$/.test(R)) return L.chooseSupplier(R, supplierId, actor, now);
  if (!/^Q-\d+$/.test(R)) return "REFUSED: give a request (Q-0007) or an order (U-0002).";
  const root = rootQuote(R), job = L.listJobs().find((j) => rootQuote(j.quoteId) === root && j.status !== "cancelled" && j.status !== "fuelled");
  if (job) return L.chooseSupplier(job.id, supplierId, actor, now);
  const r = recordChoice(root, supplierId, [R], now); if (typeof r === "string") return r;
  return `${root}: ${r.name} will be the supplier. When the client accepts, the order uses ${r.name} straight away.`;
}
export function dismissNotice(id: string, actor: Session["actor"]["kind"]): string {
  if (actor !== "internal" && actor !== "system") return "REFUSED: owner only.";
  const s = st(), n = s.notices.find((x) => x.id === id && x.status === "open"); if (!n) return "REFUSED: unknown or already answered.";
  n.status = "dismissed"; save(s); return `${n.id} put away. If the client accepts, you are asked again when the order opens.`;
}
