import { addDays, dubaiDay, dubaiHour } from "./clock.js";
import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { getSettings } from "./settings.js";
import { tellOwner } from "./ownerNotify.js";
import { prelaunch } from "./prelaunch.js";
import { listSuppliers, listQuotes, getSupplier, submitSupplierMessage } from "./procurement.js";

/**
 * Each supplier sends prices on its own schedule: every day, every working day, once a week on a set weekday, or once a month on a set day.
 * The day AFTER a due day, if no price dated on or after that due day has been recorded, one chase goes to the supplier (templated by code)
 * and the owner is told. One chase per due day. Dates are Dubai dates. Only suppliers the owner cleared (approved or incumbent) with an email.
 * Off until the owner ticks "Chase suppliers whose prices are late" in Settings.
 */
export type Every = "daily" | "weekdays" | "weekly" | "monthly";
export interface Cadence { every: Every; weekday?: number; dayOfMonth?: number; /** Dubai date the schedule was set: no due day before it counts */ since?: string }
type Store = { cadence: Record<string, Cadence>; chased: Record<string, string> };
const st = () => loadJson<Store>("supplier-cadence", { cadence: {}, chased: {} }), save = (s: Store) => saveJson("supplier-cadence", s);
const WD = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
/** price schedules run on Dubai days (a schedule, so Dubai time: clock.ts) */
export const dubaiDate = dubaiDay;
const isoWeekday = (iso: string) => ((new Date(iso + "T00:00:00Z").getUTCDay() + 6) % 7) + 1;

export function cadenceProblem(c: any): string | null {
  if (!c || !["daily", "weekdays", "weekly", "monthly"].includes(c.every)) return "every must be daily, weekdays, weekly or monthly";
  if (c.every === "weekly" && !(Number.isInteger(c.weekday) && c.weekday >= 1 && c.weekday <= 7)) return "weekly needs weekday 1 (Monday) to 7 (Sunday)";
  if (c.every === "monthly" && !(Number.isInteger(c.dayOfMonth) && c.dayOfMonth >= 1 && c.dayOfMonth <= 28)) return "monthly needs dayOfMonth 1 to 28";
  return null;
}
export function setCadence(supplierId: string, c: Cadence | null, by: "owner" | "instinct"): string {
  if (!getSupplier(supplierId)) return "unknown supplier";
  const s = st(); if (c === null) { delete s.cadence[supplierId]; save(s); audit({ type: "supplier_cadence_cleared", supplier: supplierId, by }); return "cleared"; }
  const p = cadenceProblem(c); if (p) return p;
  const prev = s.cadence[supplierId]; s.cadence[supplierId] = { since: prev?.every === c.every && prev.since ? prev.since : dubaiDate(new Date()), every: c.every, ...(c.every === "weekly" ? { weekday: c.weekday } : {}), ...(c.every === "monthly" ? { dayOfMonth: c.dayOfMonth } : {}) }; save(s); audit({ type: "supplier_cadence_set", supplier: supplierId, every: c.every, by }); return "saved";
}
export const cadenceText = (c?: Cadence) => !c ? "not set" : c.every === "daily" ? "every day" : c.every === "weekdays" ? "every working day (Mon to Fri)" : c.every === "weekly" ? `every ${WD[c.weekday!]}` : `monthly on day ${c.dayOfMonth}`;
const isDue = (c: Cadence, iso: string) => c.every === "daily" || (c.every === "weekdays" && isoWeekday(iso) <= 5) || (c.every === "weekly" && isoWeekday(iso) === c.weekday) || (c.every === "monthly" && Number(iso.slice(8, 10)) === c.dayOfMonth);
/** The latest due day strictly before today (Dubai), within the last 40 days. */
export function lastDueBefore(c: Cadence, today: string): string | null { for (let i = 1; i <= 40; i++) { const d = addDays(today, -i); if (isDue(c, d)) return d; } return null; }
export function nextDueFrom(c: Cadence, today: string): string | null { for (let i = 0; i <= 40; i++) { const d = addDays(today, i); if (isDue(c, d)) return d; } return null; }
/** the Dubai day the supplier's latest price arrived (its UTC timestamp converted: a price at 02:00 Dubai counts for that Dubai day) */
const lastPriceDate = (supplierId: string) => listQuotes({}).filter((q) => q.supplierId === supplierId).map((q) => (q.receivedAt ? dubaiDay(new Date(q.receivedAt)) : q.receivedDate)).sort().at(-1);

export interface SupplierPriceStatus { id: string; name: string; email?: string; status: string; airports: string[]; cadence?: Cadence; schedule: string; lastPrice?: string; nextDue?: string; lateSince?: string; chasedFor?: string }
export function supplierStatusList(now = new Date()): SupplierPriceStatus[] {
  const s = st(), today = dubaiDate(now);
  return listSuppliers().map((x) => { const c = s.cadence[x.id], last = lastPriceDate(x.id), due = c ? lastDueBefore(c, today) : null, late = due && (!c?.since || due >= c.since) && (!last || last < due) ? due : undefined;
    return { id: x.id, name: x.name, email: x.email, status: x.status, airports: x.airports, cadence: c, schedule: cadenceText(c), lastPrice: last, nextDue: c ? nextDueFrom(c, today) ?? undefined : undefined, lateSince: late, chasedFor: s.chased[x.id] }; });
}
const chaseText = (name: string, due: string) => ({ subject: `Jet A-1 prices due ${due}: not yet received`, body: `Good morning,\n\nWe have not yet received your Jet A-1 prices due on ${due}. Could you please send them today, in USD per litre, for each airport you supply us at, with the date until which they hold?\n\nIf nothing has changed, a short reply saying so is enough.\n\nThank you.\n\nKind regards,\nm.b.a.p. procurement` });
/** Scheduler: after 08:00 Dubai, one chase per late due day. */
export async function chaseLatePrices(now = new Date()): Promise<string[]> {
  const out: string[] = []; if (!getSettings().pricing.chaseLate) return out;
  if (dubaiHour(now) < 8) return out;
  for (const x of supplierStatusList(now)) {
    if (!x.lateSince || x.chasedFor === x.lateSince || !x.email || !(x.status === "approved" || x.status === "incumbent")) continue;
    const s = st(); s.chased[x.id] = x.lateSince; save(s); const t = chaseText(x.name, x.lateSince);
    if (prelaunch()) { audit({ type: "supplier_price_chase_test_only", supplier: x.id, due: x.lateSince }); out.push(`${x.name}: prices due ${x.lateSince} not received; reminder NOT sent (before launch), it would have said: "${t.subject}"`); continue; }
    const r = await submitSupplierMessage({ supplierId: x.id, kind: "followup", subject: t.subject, body: t.body, ownerSwitchedOn: true }, "system", now).catch((e) => `FAILED: ${String(e).slice(0, 80)}`);
    audit({ type: "supplier_price_chase", supplier: x.id, due: x.lateSince, result: String(r).slice(0, 60) }); out.push(`${x.name}: prices due ${x.lateSince} not received; chase: ${String(r).slice(0, 80)}`);
  }
  if (out.length) await tellOwner("Supplier prices late", `These suppliers have not sent the prices that were due:\n\n${out.map((l) => "- " + l).join("\n")}`, `price-chase:${dubaiDate(now)}`).catch(() => undefined);
  return out;
}
