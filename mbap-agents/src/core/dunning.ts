/**
 * Collections policy (ASSUMED defaults, not in the diagram: the CFO/owner must confirm).
 * Chasing escalates with days overdue. The model can never skip ahead of the schedule,
 * and the "escalation" stage (supply hold, legal letter, collections agency) is never sent
 * by an agent: it always goes to a human for approval.
 */
export const STAGES = ["friendly_reminder", "firm_reminder", "final_reminder", "escalation"] as const;
export type Stage = (typeof STAGES)[number];

export const COOLDOWN_DAYS = 5; // minimum gap between chasing emails on one invoice

export function daysBetween(fromIso: string, now: Date): number {
  return Math.floor((now.getTime() - Date.parse(fromIso)) / 864e5);
}

/** Highest stage allowed for an invoice that is `days` past due; null if not overdue yet. */
export function stageFor(days: number): Stage | null {
  if (days <= 0) return null;
  if (days < 7) return "friendly_reminder";
  if (days < 21) return "firm_reminder";
  if (days < 45) return "final_reminder";
  return "escalation";
}
