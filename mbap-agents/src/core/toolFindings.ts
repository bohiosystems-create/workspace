import { randomBytes } from "node:crypto";
import { loadJson, saveJson } from "./persist.js";
export const CATEGORIES = ["llm_gateway", "model", "web_search_data", "speech", "messaging", "hosting", "email_calendar", "observability_eval", "travel_data", "other"] as const;
export interface Finding { id: string; date: string; category: (typeof CATEGORIES)[number]; name: string; summary: string; pricing: string; url: string; whyItMatters: string; versusCurrent: string; confidence: "high" | "medium" | "low"; status: "new" | "adopt" | "ignore" }
const load = () => loadJson<Finding[]>("tool-findings", []);
const norm = (u: string) => u.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/[?#].*$/, "").replace(/\/$/, "");
export function saveFinding(f: Omit<Finding, "id" | "date" | "status">, today = new Date().toISOString().slice(0, 10)): { id: string; duplicate: boolean } {
  const all = load(), dup = all.find((x) => norm(x.url) === norm(f.url) && x.name.toLowerCase() === f.name.toLowerCase()); if (dup) return { id: dup.id, duplicate: true };
  const x: Finding = { id: "TF-" + randomBytes(3).toString("hex"), date: today, status: "new", ...f }; all.push(x); saveJson("tool-findings", all.slice(-300)); return { id: x.id, duplicate: false };
}
export const listFindings = (days = 90, now = new Date()) => load().filter((f) => f.date >= new Date(now.getTime() - days * 864e5).toISOString().slice(0, 10)).reverse();
export function setFindingStatus(id: string, status: Finding["status"]) { const all = load(), f = all.find((x) => x.id === id); if (!f) return false; f.status = status; saveJson("tool-findings", all); return true; }
