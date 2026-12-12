/**
 * Global daily limits against "denial of wallet": a flood of fake requests (each one costs AI calls) or SMS pumping (each client SMS costs
 * money, and fraudsters trigger replies to premium numbers). Counted per UTC day on disk, so a restart does not reset them.
 * When a limit is hit, the owner gets ONE email that day; the messages are not read or answered (they stay in the mailbox).
 *   DAILY_AI_REQUESTS  messages from clients read by AI per day (email, website form, SMS, WhatsApp): default 150
 *   DAILY_CLIENT_SMS   SMS sent to clients per day: default 60
 */
import { loadJson, saveJson } from "./persist.js";
import { audit } from "./audit.js";

export type CapKind = "ai_request" | "client_sms";
const DEFAULTS: Record<CapKind, { env: string; n: number; what: string }> = {
  ai_request: { env: "DAILY_AI_REQUESTS", n: 150, what: "client messages read by AI" },
  client_sms: { env: "DAILY_CLIENT_SMS", n: 60, what: "SMS to clients" },
};
export const capOf = (k: CapKind): number => { const v = Number(process.env[DEFAULTS[k].env]); return Number.isFinite(v) && v >= 0 ? Math.floor(v) : DEFAULTS[k].n; };
type Store = { day: string; used: Partial<Record<CapKind, number>>; told: Partial<Record<CapKind, boolean>> };
const load = (now: Date): Store => { const d = now.toISOString().slice(0, 10), s = loadJson<Store>("daily-caps", { day: d, used: {}, told: {} }); return s.day === d ? s : { day: d, used: {}, told: {} }; };

/** Takes one unit of today's allowance. False: the limit is reached (nothing is taken, and the owner is told once that day). */
export function takeDaily(k: CapKind, now = new Date(), who = ""): boolean {
  const s = load(now), used = s.used[k] ?? 0, cap = capOf(k);
  if (used >= cap) {
    audit({ type: "daily_cap_reached", cap: k, limit: cap, who: who.slice(0, 80) });
    if (!s.told[k]) { s.told[k] = true; saveJson("daily-caps", s); void import("./ownerNotify.js").then(({ tellOwner }) => tellOwner(`Daily limit reached: ${DEFAULTS[k].what}`, `Today ${cap} ${DEFAULTS[k].what} were reached (the limit, ${DEFAULTS[k].env} in /etc/mbap/mbap.env). Anything more today is NOT read or sent, to stop a flood from running up AI or SMS bills. The messages stay in the mailbox for you. If this is real business, raise ${DEFAULTS[k].env} and restart; if not, someone may be flooding the form or the number.`, "daily-cap")).catch(() => {}); }
    return false;
  }
  s.used[k] = used + 1; saveJson("daily-caps", s); return true;
}
export const usedToday = (k: CapKind, now = new Date()) => load(now).used[k] ?? 0;
