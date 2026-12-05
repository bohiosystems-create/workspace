import { loadJson, saveJson } from "./persist.js";
/** A one-off instruction for an agent's next report (said on WhatsApp): used once, then gone. */
export function setReportNote(agent: string, note: string) { const o = loadJson<Record<string, string>>("report-notes", {}); o[agent] = note.slice(0, 1000); saveJson("report-notes", o); }
export function takeReportNote(agent: string): string | undefined { const o = loadJson<Record<string, string>>("report-notes", {}), n = o[agent]; if (n) { delete o[agent]; saveJson("report-notes", o); } return n; }
