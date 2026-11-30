import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AgentId } from "./types.js";

export const ALL_AGENT_IDS: AgentId[] = ["sdr-ae", "fuel-desk", "partners", "cmo", "cfo", "legal"];

export interface ReportCfg { enabled: boolean; time: string; format: string; history: string[]; lastSent?: string }
export interface AgentCfg { enabled: boolean; report: ReportCfg }
export interface Settings { ownerEmail: string; timezone: string; agents: Record<AgentId, AgentCfg> }

const DIR = process.env.MBAP_DATA_DIR ?? "data-out";
const FILE = `${DIR}/settings.json`;

/** Starting report format per agent. The owner changes these by talking to the agent or editing in the UI. */
export const DEFAULT_FORMATS: Record<AgentId, string> = {
  "sdr-ae": "Pipeline report. 1) Headline: new leads since yesterday, hot leads, deals at risk (one sentence). 2) Table: lead | segment | monthly litres | stage | next step. 3) Follow-ups due today. 4) One recommended action. Keep under 250 words.",
  "fuel-desk": "Overnight desk report. 1) Headline: orders taken, urgent requests, incidents. 2) Table of open requests: order | customer | airport | litres | window | status. 3) Escalations raised and their status. 4) Anything needing a human today. Keep under 200 words.",
  partners: "Supply-side report. 1) Headline on the fuel partner and the airport depot/into-plane provider (rates vs agreed: partner $1.090/L, depot $0.030/L). 2) Open tickets and SLA breaches. 3) Contracts nearing renewal. 4) Risks to MBAP's margin. Keep under 200 words.",
  cmo: "Marketing report. 1) Headline: what moved since yesterday. 2) Table: campaign | spend | leads | won | cost per lead | cost per win. 3) Two market or competitor notes with sources and dates. 4) One recommendation. Keep under 250 words.",
  cfo: "Finance & collections report. 1) Headline: cash, month-to-date gross margin %. 2) Table of overdue invoices: invoice | customer | amount | days overdue | last chase stage | next allowed stage. 3) Disputes and promises to pay. 4) Margin watch: any price below year average or near cost. 5) Decisions needed from me. Keep under 300 words.",
  legal: "Legal & compliance report. 1) Headline: contracts awaiting review, approvals pending. 2) Table: item | counterparty | risk (red/amber/green) | next step. 3) Regulatory or sanctions items worth knowing, with sources and dates. Keep under 200 words.",
};

function defaults(): Settings {
  const agents = {} as Record<AgentId, AgentCfg>;
  for (const id of ALL_AGENT_IDS) agents[id] = { enabled: true, report: { enabled: true, time: "07:00", format: DEFAULT_FORMATS[id], history: [] } };
  return { ownerEmail: process.env.REPORT_TO ?? "", timezone: process.env.REPORT_TZ ?? "Asia/Dubai", agents };
}

let cache: Settings | null = null;
export function getSettings(): Settings {
  if (cache) return cache;
  const d = defaults();
  if (existsSync(FILE)) {
    try {
      const saved = JSON.parse(readFileSync(FILE, "utf8")) as Partial<Settings>;
      d.ownerEmail = saved.ownerEmail || d.ownerEmail; d.timezone = saved.timezone || d.timezone;
      for (const id of ALL_AGENT_IDS) { const a = saved.agents?.[id]; if (a) d.agents[id] = { enabled: a.enabled ?? true, report: { ...d.agents[id].report, ...a.report } }; }
    } catch { /* corrupt file: fall back to defaults */ }
  }
  return (cache = d);
}
export function saveSettings() { mkdirSync(DIR, { recursive: true }); writeFileSync(FILE, JSON.stringify(getSettings(), null, 2)); }
export function resetSettingsForTests() { cache = null; }

export function setReportFormat(id: AgentId, format: string) {
  const r = getSettings().agents[id].report;
  r.history = [r.format, ...r.history].slice(0, 5); r.format = format.trim(); saveSettings();
}
export function undoReportFormat(id: AgentId): boolean {
  const r = getSettings().agents[id].report;
  const prev = r.history.shift(); if (!prev) return false; r.format = prev; saveSettings(); return true;
}
