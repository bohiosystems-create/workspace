import { loadJson, saveJson } from "./persist.js";
/** The owner's reminders (chases, calls) can be paused: "recap" pauses them for an hour; he can also ask for more. A new decision never un-pauses by itself. */
export const chasesPausedUntil = (): number => Date.parse(loadJson<{ until?: string }>("chase-pause", {}).until ?? "") || 0;
export const chasesPaused = (now = new Date()) => chasesPausedUntil() > now.getTime();
export function pauseChases(minutes: number, now = new Date()): string { const until = new Date(now.getTime() + Math.max(1, Math.min(minutes, 24 * 60)) * 60_000).toISOString(); saveJson("chase-pause", { until }); return `Reminders paused until ${until}.`; }
export function resumeChases(): string { saveJson("chase-pause", {}); return "Reminders are back on."; }
