import { audit } from "./audit.js";

/**
 * Human-approval gate for consequential actions (large quotes, credit extensions,
 * contract commitments, payments). Default policy: NOTHING is executed — the action is
 * queued as "pending_approval" and the agent tells the user a human must confirm.
 * Wire `pending` to Slack/Teams/email approvals when you go live.
 */
export const pending: { id: string; action: string; payload: unknown }[] = [];

export function requestApproval(action: string, payload: unknown): string {
  const id = `APR-${(pending.length + 1).toString().padStart(4, "0")}`;
  pending.push({ id, action, payload });
  audit({ type: "approval_requested", id, action, payload });
  return `Queued for human approval as ${id}. It has NOT been executed. Tell the user a manager must confirm it.`;
}
