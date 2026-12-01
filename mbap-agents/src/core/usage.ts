import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { DATA_DIR } from "./persist.js";

/** Append-only usage log: every model call (with its REAL cost when the provider reports it), plus metered services. The IT manager's numbers come from here. */
export type UsageType = "llm" | "tts_chars" | "stt_calls" | "whatsapp_template" | "whatsapp_text" | "fullenrich_contacts" | "email_sent";
export interface Usage { ts: string; type: UsageType; agent?: string; model?: string; qty: number; costUsd?: number; est?: boolean; inTok?: number; outTok?: number; cacheRead?: number; searches?: number }
const FILE = () => `${DATA_DIR()}/usage.jsonl`;
export function recordUsage(e: Omit<Usage, "ts"> & { ts?: string }) {
  try { mkdirSync(DATA_DIR(), { recursive: true }); appendFileSync(FILE(), JSON.stringify({ ts: new Date().toISOString(), ...e }) + "\n"); } catch { /* usage logging must never break a reply */ }
}
export function readUsage(sinceIso?: string, untilIso?: string): Usage[] {
  if (!existsSync(FILE())) return [];
  const out: Usage[] = [];
  for (const l of readFileSync(FILE(), "utf8").split("\n")) { if (!l) continue; try { const u = JSON.parse(l) as Usage; if ((!sinceIso || u.ts >= sinceIso) && (!untilIso || u.ts < untilIso)) out.push(u); } catch { /* skip a torn line */ } }
  return out;
}
