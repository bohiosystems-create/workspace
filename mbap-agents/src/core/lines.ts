import { digits } from "./whatsapp.js";
import type { AgentId } from "./types.js";

/**
 * One WhatsApp number per agent ("lines"), so each agent is its own chat, like a separate employee.
 *   WHATSAPP_LINES="cfo=111111111111111,sdr-ae=222222222222222,travel-pa=333333333333333"   (agent id = Meta phone_number_id of that agent's number)
 *   OWNER_WHATSAPP="+971501234567,+393331234567"                                              (the ONLY numbers allowed to use private agents; empty = nobody)
 * Private agents (CMO, CFO, Legal, Travel) answer only the owner's numbers and ignore everyone else. Customer-facing agents answer the owner
 * with full powers and everyone else as a customer/prospect (restricted tools).
 */
export const PRIVATE_AGENTS = new Set<AgentId>(["cmo", "cfo", "legal", "travel-pa", "market-researcher", "it-manager", "procurement", "marketing", "logistics"]);
export function lines(): Record<string, AgentId> {
  const m: Record<string, AgentId> = {};
  for (const part of (process.env.WHATSAPP_LINES ?? "").split(",")) { const [agent, id] = part.split("=").map((s) => s.trim()); if (agent && id) m[id] = agent as AgentId; }
  return m;
}
export const agentForLine = (phoneId?: string): AgentId | undefined => (phoneId ? lines()[phoneId] : undefined);
export const lineOf = (agent: AgentId): string | undefined => Object.entries(lines()).find(([, a]) => a === agent)?.[0];
export const isOwnerNumber = (from: string) => (process.env.OWNER_WHATSAPP ?? "").split(",").map(digits).filter(Boolean).includes(digits(from));
/** WhatsApp messages max out near 4096 characters: split at paragraph/line breaks. */
export function chunk(text: string, max = 3800): string[] {
  const out: string[] = []; let rest = text.trim();
  while (rest.length > max) { let cut = rest.lastIndexOf("\n\n", max); if (cut < max / 2) cut = rest.lastIndexOf("\n", max); if (cut < max / 2) cut = rest.lastIndexOf(" ", max); if (cut < max / 2) cut = max; out.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim(); }
  if (rest) out.push(rest); return out;
}
