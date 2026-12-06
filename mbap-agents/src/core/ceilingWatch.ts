import { agents } from "../agents/index.js";
import { runAgent } from "./agent.js";
import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { tellOwner } from "./ownerNotify.js";
import { isOwnerNumber } from "./lines.js";
import { ceilings, decideProposal, proposeCeiling, proposalText, type Proposal } from "../data/ceilings.js";
import type { AgentDef, Session } from "./types.js";

/** A figure from a supplier or the web: filed as a proposal and put to the owner on WhatsApp and email. Nothing is applied until the owner approves. */
export async function proposeAndTell(icao: string, usdPerL: number, source: string, note = "", binding = true, now = new Date()): Promise<string> {
  const p = proposeCeiling(icao, usdPerL, source, note, binding, now); if (typeof p === "string") return p;
  await tellOwner(`Regulated price proposal ${p.id}: ${p.icao}`, `Discrepancy or new regulated price found.\n${proposalText(p)}`, `ceiling:${p.id}`); audit({ type: "ceiling_proposed", id: p.id, icao: p.icao }); return `Filed as ${p.id}: the owner has been told and must approve before it is applied.`;
}
/** "approve C-0003" / "reject C-0003" from the owner's WhatsApp. */
export async function ceilingCommand(from: string, text: string): Promise<string | null> {
  const m = /^\s*(approve|reject|decline)\s+(C-\d{4})\b/i.exec(text); if (!m || !isOwnerNumber(from)) return null; return decideProposal(m[2], /^approve$/i.test(m[1]));
}

export type { Proposal };
