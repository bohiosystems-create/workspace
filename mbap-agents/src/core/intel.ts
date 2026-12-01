import { randomBytes } from "node:crypto";
import { loadJson, saveJson } from "./persist.js";

export const INTEL_KINDS = ["new_airport", "market_news", "operator_news", "new_operator", "regulation"] as const;
export interface IntelItem { id: string; date: string; kind: (typeof INTEL_KINDS)[number]; title: string; summary: string; url: string; region: string; entities: string[]; sourceDate?: string }
const load = () => loadJson<IntelItem[]>("market-intel", []);
const normUrl = (u: string) => u.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/[?#].*$/, "").replace(/\/$/, "");

/** Persistent market intelligence from the daily scan. Deduplicated by URL; outreach can anchor on these. */
export function saveIntel(i: Omit<IntelItem, "id" | "date">, today = new Date().toISOString().slice(0, 10)): { id: string; duplicate: boolean } {
  const all = load(), dup = all.find((x) => normUrl(x.url) === normUrl(i.url));
  if (dup) return { id: dup.id, duplicate: true };
  const item = { id: "MI-" + randomBytes(3).toString("hex"), date: today, ...i }; all.push(item); saveJson("market-intel", all.slice(-500));
  return { id: item.id, duplicate: false };
}
export function listIntel(days: number, kind?: string, now = new Date()): IntelItem[] {
  const cut = new Date(now.getTime() - days * 864e5).toISOString().slice(0, 10);
  return load().filter((x) => x.date >= cut && (!kind || x.kind === kind)).reverse();
}
export const getIntel = (id: string) => load().find((x) => x.id === id);
