import { getSettings } from "./settings.js";
import type { MailIdentity as AgentId } from "./types.js";

/**
 * Each agent has its own Outlook mailbox (use shared mailboxes: no licence needed):
 *   AGENT_MAILBOXES="sdr-ae=sales@mbap.com,cfo=cfo@mbap.com,customer-care=care@mbap.com,legal=legal@mbap.com"
 * An agent without a mailbox can't read mail and sends from the shared MAIL_SENDER (or the owner's mailbox for owner-prompted outreach).
 * Calendar events are always booked on the OWNER's calendar (OWNER_MAILBOX, default = the report email).
 */
export function mailboxMap(): Record<string, AgentId> {
  const m: Record<string, AgentId> = {};
  for (const part of (process.env.AGENT_MAILBOXES ?? "").split(",")) { const [agent, addr] = part.split("=").map((s) => s.trim()); if (agent && addr?.includes("@")) m[addr.toLowerCase()] = agent as AgentId; }
  return m;
}
export const mailboxOf = (agent: AgentId): string | undefined => Object.entries(mailboxMap()).find(([, a]) => a === agent)?.[0];
export const agentOfMailbox = (addr: string): AgentId | undefined => mailboxMap()[addr.toLowerCase()];
export const ownerCalendar = () => process.env.OWNER_MAILBOX || getSettings().ownerEmail || undefined;
/** Mailboxes the inbox poller watches: the shared sender plus every agent mailbox. */
export const pollTargets = (): string[] => [...new Set([process.env.MAIL_SENDER, ...Object.keys(mailboxMap())].filter((x): x is string => !!x).map((x) => x.toLowerCase()))];
