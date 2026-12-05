import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";

/**
 * Away mode: the owner tells the agent on WhatsApp, in plain words, that he is away and with what boundaries. Inside them sales and logistics run by themselves;
 * outside them the client is told "unfortunately we cannot help you this time". Three things stay human whatever he says: never below the floor, only Jet A-1,
 * and any new supplier. A hard ceiling of 240,000 litres applies to each away period.
 */
export const AWAY_CEILING_LITRES = 240_000;
export interface Boundaries { maxLitres?: number; airports?: string[]; excludeClients?: string[]; alwaysYesClients?: string[] }
export interface Away { active: boolean; since?: string; until?: string; boundaries: Boundaries; litres: number; quotes: string[]; note?: string }
const KEY = "away-mode";
export const getAway = (): Away => loadJson<Away>(KEY, { active: false, boundaries: {}, litres: 0, quotes: [] });
export const awayActive = (now = new Date()): boolean => { const a = getAway(); return a.active && (!a.until || Date.parse(a.until) > now.getTime()); };
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const none = (b: Boundaries) => !b.maxLitres && !b.airports?.length && !b.excludeClients?.length && !b.alwaysYesClients?.length;
export const ASK_BOUNDARIES = "what boundaries do you want to give me for that?";
export function startAway(b: Boundaries, o: { until?: string; note?: string } = {}, now = new Date()): string {
  if (none(b)) return ASK_BOUNDARIES;
  const maxLitres = b.maxLitres ? Math.min(Math.round(b.maxLitres), AWAY_CEILING_LITRES) : undefined; if (o.until && Number.isNaN(Date.parse(o.until))) return "REFUSED: until must be a date and time";
  const a: Away = { active: true, since: now.toISOString(), until: o.until, boundaries: { maxLitres, airports: b.airports?.map((x) => x.trim().toUpperCase()).filter(Boolean), excludeClients: b.excludeClients?.map((x) => x.trim()).filter(Boolean), alwaysYesClients: b.alwaysYesClients?.map((x) => x.trim()).filter(Boolean) }, litres: 0, quotes: [], note: o.note };
  saveJson(KEY, a); audit({ type: "away_started", boundaries: a.boundaries }); return `Away mode on. ${describe(a)}`;
}
export function endAway(now = new Date()): string { const a = getAway(); if (!a.active) return "Away mode was not on."; saveJson(KEY, { ...a, active: false }); audit({ type: "away_ended", litres: a.litres }); return `Away mode off. While it was on: ${a.quotes.length} quote(s) handled by me, ${a.litres.toLocaleString("en-US")} litres.`; }
export function describe(a: Away): string {
  const b = a.boundaries, p = [b.maxLitres ? `no transaction above ${b.maxLitres.toLocaleString("en-US")} L` : "", b.airports?.length ? `only ${b.airports.join(", ")}` : "", b.excludeClients?.length ? `never for ${b.excludeClients.join(", ")}` : "", b.alwaysYesClients?.length ? `always yes for ${b.alwaysYesClients.join(", ")}` : ""].filter(Boolean);
  return `Boundaries: ${p.join("; ")}. Total for this period capped at ${AWAY_CEILING_LITRES.toLocaleString("en-US")} L (${a.litres.toLocaleString("en-US")} L used). Never below the floor, only Jet A-1, new suppliers still need you.${a.until ? ` Until ${a.until}.` : ""}`;
}
export interface QLike { airport?: string; litres?: number; contact: { company?: string; name?: string; email?: string } }
/** "yes" = inside the boundaries, the agent may send and arrange; "outside" = the client is told we cannot help this time. The caller still applies the human-only rules. */
export function awayVerdict(q: QLike, now = new Date()): "off" | "yes" | "outside" {
  const a = getAway(); if (!awayActive(now)) return "off"; const b = a.boundaries, who = [q.contact.company, q.contact.name, q.contact.email].filter(Boolean).map((x) => norm(x!)), has = (l?: string[]) => !!l?.some((c) => who.some((w) => w.includes(norm(c)) || norm(c).includes(w)));
  if (has(b.excludeClients)) return "outside"; const litres = q.litres ?? 0;
  if (a.litres + litres > AWAY_CEILING_LITRES) return "outside";
  if (has(b.alwaysYesClients)) return "yes";
  if (b.airports?.length && (!q.airport || !b.airports.includes(q.airport.toUpperCase()))) return "outside";
  if (b.maxLitres && litres > b.maxLitres) return "outside"; return "yes";
}
export function countAway(id: string, litres: number) { const a = getAway(); if (a.active && !a.quotes.includes(id)) { a.quotes.push(id); a.litres += litres; saveJson(KEY, a); } }
