import { loadJson, saveJson } from "./persist.js";

export const THEMES = ["delivery_timeliness", "fuel_quality", "price", "invoicing", "communication", "safety", "into_plane_service", "availability", "documentation", "other"] as const;
export type Theme = (typeof THEMES)[number];
export interface Feedback {
  id: string; date: string; channel: "email" | "whatsapp" | "chat" | "call"; rating?: number; sentiment: "positive" | "neutral" | "negative" | "mixed";
  themes: Theme[]; summary: string; quote?: string; issues: string[]; followUp?: string;
}
export interface CustomerMemory { customer: string; profile: string; preferences: string[]; feedback: Feedback[]; lastAsked?: string; lastChannel?: string; optedOut?: boolean }
export interface Thread { customer: string; channel: "email" | "whatsapp"; at: string }

/** Persistent care memory: structured feedback log + an AI-maintained profile per customer. */
const mem = () => loadJson<Record<string, CustomerMemory>>("care-memory", {});
const saveMem = (m: Record<string, CustomerMemory>) => saveJson("care-memory", m);
const blank = (customer: string): CustomerMemory => ({ customer, profile: "", preferences: [], feedback: [] });

export const getMemory = (customer: string): CustomerMemory => mem()[customer] ?? blank(customer);
export function updateMemory(customer: string, fn: (m: CustomerMemory) => void) { const all = mem(); const m = all[customer] ?? blank(customer); fn(m); all[customer] = m; saveMem(all); return m; }
export const allMemory = () => Object.values(mem());

// ---- threads: which channel/address a customer is currently conversing on (so replies route to care)
export const THREAD_DAYS = 14;
export const keyFor = (channel: "email" | "whatsapp", addr: string) => channel + ":" + (channel === "whatsapp" ? addr.replace(/\D/g, "") : addr.trim().toLowerCase());
export function setThread(channel: "email" | "whatsapp", addr: string, customer: string) {
  const t = loadJson<Record<string, Thread>>("care-threads", {}); t[keyFor(channel, addr)] = { customer, channel, at: new Date().toISOString() }; saveJson("care-threads", t);
}
export function activeThread(channel: "email" | "whatsapp", addr: string, now = new Date()): Thread | null {
  const t = loadJson<Record<string, Thread>>("care-threads", {})[keyFor(channel, addr)];
  return t && now.getTime() - Date.parse(t.at) < THREAD_DAYS * 864e5 ? t : null;
}

export function insights(days: number, now = new Date()) {
  const cut = (d: number) => new Date(now.getTime() - d * 864e5).toISOString();
  const all = allMemory().flatMap((m) => m.feedback.map((f) => ({ ...f, customer: m.customer })));
  const summarize = (rows: typeof all) => {
    const rated = rows.filter((r) => typeof r.rating === "number");
    const themes: Record<string, number> = {}; for (const r of rows) for (const t of r.themes) themes[t] = (themes[t] ?? 0) + 1;
    const sentiment: Record<string, number> = {}; for (const r of rows) sentiment[r.sentiment] = (sentiment[r.sentiment] ?? 0) + 1;
    return { count: rows.length, avgRating: rated.length ? +(rated.reduce((a, r) => a + r.rating!, 0) / rated.length).toFixed(2) : null, sentiment, themes: Object.entries(themes).sort((a, b) => b[1] - a[1]) };
  };
  const cur = all.filter((f) => f.date >= cut(days)), prev = all.filter((f) => f.date < cut(days) && f.date >= cut(days * 2));
  return {
    windowDays: days, current: summarize(cur), previous: summarize(prev),
    recentNegative: cur.filter((f) => f.sentiment === "negative" || f.sentiment === "mixed").slice(-5).map((f) => ({ customer: f.customer, date: f.date.slice(0, 10), summary: f.summary, issues: f.issues })),
    openFollowUps: all.filter((f) => f.followUp).slice(-10).map((f) => ({ customer: f.customer, date: f.date.slice(0, 10), followUp: f.followUp })),
  };
}

export function lastContact(customer: string) { const m = mem()[customer]; return m?.lastAsked ?? m?.feedback.at(-1)?.date; }
