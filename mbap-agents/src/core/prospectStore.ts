import { loadJson, saveJson } from "./persist.js";
import { PROSPECT_SEGMENTS } from "../knowledge/geographies.js";

export interface Contact { name: string; title?: string; email?: string; phone?: string; linkedin?: string; source: string }
export interface Touch { date: string; channel: "email" | "whatsapp"; kind: "first" | "followup"; subject?: string; anchor?: string }
export type ProspectStatus = "new" | "contacted" | "replied" | "qualified" | "not_interested" | "do_not_contact" | "no_response";
export interface Prospect {
  id: string; company: string; country: string; segment: (typeof PROSPECT_SEGMENTS)[number]; whyFit: string; website?: string; sources: string[];
  contacts: Contact[]; status: ProspectStatus; notes: string[]; touches: Touch[]; created: string; updated: string;
}
export const loadProspects = () => loadJson<Prospect[]>("prospects", []).map((p) => ({ ...p, touches: p.touches ?? [] }));
export const saveProspects = (p: Prospect[]) => saveJson("prospects", p);
export const digits = (n: string) => n.replace(/\D/g, "");

/** Cadence: first touch, follow-up 1 four days later, follow-up 2 nine days after that, then stop. */
export const FOLLOWUP_GAPS = [4, 9];
export const MAX_TOUCHES = 3;
const daysSince = (iso: string, now: Date) => Math.floor((now.getTime() - Date.parse(iso)) / 864e5);
const CLOSED: ProspectStatus[] = ["replied", "qualified", "not_interested", "do_not_contact", "no_response"];
export const isOpen = (p: Prospect) => !CLOSED.includes(p.status);

export function dueForFollowup(now = new Date()): Prospect[] {
  return loadProspects().filter((p) => p.status === "contacted" && p.touches.length >= 1 && p.touches.length < MAX_TOUCHES && daysSince(p.touches.at(-1)!.date, now) >= FOLLOWUP_GAPS[p.touches.length - 1]);
}
/** Prospects that got all their touches and stayed silent move to no_response. Returns how many. */
export function sweepNoResponse(now = new Date()): number {
  const all = loadProspects(); let n = 0;
  for (const p of all) if (p.status === "contacted" && p.touches.length >= MAX_TOUCHES && daysSince(p.touches.at(-1)!.date, now) >= FOLLOWUP_GAPS[1]) { p.status = "no_response"; p.notes.push(`${now.toISOString().slice(0, 10)}: no reply after ${MAX_TOUCHES} touches`); n++; }
  if (n) saveProspects(all); return n;
}
export function recordTouch(prospectId: string, t: Touch) {
  const all = loadProspects(), p = all.find((x) => x.id === prospectId); if (!p) return;
  p.touches.push(t); if (p.status === "new" || p.status === "contacted") p.status = "contacted"; p.updated = new Date().toISOString(); saveProspects(all);
}
export function markReplied(match: { email?: string; phone?: string }, note: string): Prospect | null {
  const all = loadProspects();
  const p = all.find((x) => x.contacts.some((c) => (match.email && c.email?.toLowerCase() === match.email.toLowerCase()) || (match.phone && c.phone && digits(c.phone) === digits(match.phone))));
  if (!p) return null;
  if (isOpen(p)) { p.status = "replied"; p.notes.push(`${new Date().toISOString().slice(0, 10)}: ${note}`); p.updated = new Date().toISOString(); saveProspects(all); }
  return p;
}

export function markDoNotContact(match: { email?: string; phone?: string }, note: string) {
  const all = loadProspects();
  const p = all.find((x) => x.contacts.some((c) => (match.email && c.email?.toLowerCase() === match.email.toLowerCase()) || (match.phone && c.phone && digits(c.phone) === digits(match.phone))));
  if (!p) return null;
  p.status = "do_not_contact"; p.notes.push(`${new Date().toISOString().slice(0, 10)}: ${note}`); p.updated = new Date().toISOString(); saveProspects(all); return p;
}
export const findProspectByContact = (match: { email?: string; phone?: string }) =>
  loadProspects().find((x) => x.contacts.some((c) => (match.email && c.email?.toLowerCase() === match.email.toLowerCase()) || (match.phone && c.phone && digits(c.phone) === digits(match.phone))));
