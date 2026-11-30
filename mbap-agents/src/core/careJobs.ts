import { agents } from "../agents/index.js";
import { runAgent } from "./agent.js";
import { audit } from "./audit.js";
import { getSettings, saveSettings } from "./settings.js";
import type { Session } from "./types.js";

let running = false;
/** Daily customer-care outreach: the agent asks customers who are due for feedback. Opt-in (settings.care.enabled), capped, system-initiated. */
export async function runCareIfDue(now = new Date(), force = false) {
  const s = getSettings(), c = s.care;
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: s.timezone }).format(now);
  const hm = new Intl.DateTimeFormat("en-GB", { timeZone: s.timezone, hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
  if (running || !s.agents["customer-care"].enabled) return null;
  if (!force && (!c.enabled || c.lastRun === date || hm < c.time)) return null;
  running = true;
  try {
    const agent = agents.find((a) => a.id === "customer-care")!;
    const session: Session = { id: `care-outreach-${date}`, actor: { kind: "system" }, history: [] };
    const out = await runAgent(agent, session, `Run today's feedback outreach (${date}). Call customers_due_for_checkin, then contact up to ${c.dailyCap} of them via ${c.channel} (fall back to the other channel only if there is no contact on file for ${c.channel}). Report in 3 lines who you contacted and any problems.`);
    c.lastRun = date; saveSettings(); audit({ type: "care_outreach", date, summary: out.text.slice(0, 300) });
    return out.text;
  } finally { running = false; }
}
