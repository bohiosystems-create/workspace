import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { DATA_DIR } from "./persist.js";

/** Append-only usage log: every model call (with its REAL cost when the provider reports it), plus metered services. The IT manager's numbers come from here. */
export type UsageType = "llm" | "tts_chars" | "stt_calls" | "whatsapp_template" | "whatsapp_text" | "fullenrich_contacts" | "email_sent" | "sms" | "voice_call";
export interface Usage { ts: string; type: UsageType; agent?: string; model?: string; qty: number; costUsd?: number; est?: boolean; inTok?: number; outTok?: number; cacheRead?: number; searches?: number; /** the request this cost served: a quote id ("Q-0001"), or "contact:<email or phone digits>" before the quote exists */ ref?: string }
const FILE = () => `${DATA_DIR()}/usage.jsonl`;
/** Every cost recorded inside fn is tagged with ref (the quote, or the contact before the quote exists), so tellus can show the cost of each request. */
const costRef = new AsyncLocalStorage<string>();
/** The request the code is working for right now (undefined outside any). */
export const currentCostRef = () => costRef.getStore();
export const withCostRef = <T>(ref: string | undefined, fn: () => T): T => (ref ? costRef.run(ref, fn) : fn());
export const contactRef = (c: { email?: string; phone?: string }) => (c.email ? `contact:${c.email.trim().toLowerCase()}` : c.phone ? `contact:${c.phone.replace(/\D/g, "")}` : undefined);
export function recordUsage(e: Omit<Usage, "ts"> & { ts?: string }) {
  try { const ref = e.ref ?? costRef.getStore(); mkdirSync(DATA_DIR(), { recursive: true }); appendFileSync(FILE(), JSON.stringify({ ts: new Date().toISOString(), ...e, ...(ref ? { ref } : {}) }) + "\n"); } catch { /* usage logging must never break a reply */ }
}
export function readUsage(sinceIso?: string, untilIso?: string): Usage[] {
  if (!existsSync(FILE())) return [];
  const out: Usage[] = [];
  for (const l of readFileSync(FILE(), "utf8").split("\n")) { if (!l) continue; try { const u = JSON.parse(l) as Usage; if ((!sinceIso || u.ts >= sinceIso) && (!untilIso || u.ts < untilIso)) out.push(u); } catch { /* skip a torn line */ } }
  return out;
}
