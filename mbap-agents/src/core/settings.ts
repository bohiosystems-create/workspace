import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AgentId } from "./types.js";

export const ALL_AGENT_IDS: AgentId[] = ["sdr-ae", "fuel-desk", "partners", "customer-care", "cmo", "cfo", "legal", "travel-pa", "market-researcher", "it-manager", "procurement", "marketing", "logistics"];

export interface ReportCfg { enabled: boolean; time: string; format: string; history: string[]; lastSent?: string }
/** ask = drafts wait for your approval in the panel; send = the agent sends when you tell it to. */
export type EmailMode = "ask" | "send";
export interface AgentCfg { enabled: boolean; emailMode: EmailMode; report: ReportCfg }
export interface CareCfg { enabled: boolean; time: string; dailyCap: number; cadenceDays: number; channel: "whatsapp" | "email"; lastRun?: string }
export interface SdrCfg { enabled: boolean; time: string; newPerDay: number; followupsPerDay: number; autoSend: boolean; lastRun?: string; /** regulatory watch every N hours (0 = off) */ watchHours: number; lastWatch?: string }
export interface MarketCfg { enabled: boolean; time: string; /** airports whose fuel prices are watched (ICAO) */ airports: string[]; lastRun?: string }
export interface ItCfg { enabled: boolean; time: string; /** monthly budget for agents + infrastructure, USD (0 = no budget) */ budgetMonthlyUsd: number; /** weekday for the tools market scan: 1 = Monday */ scanDay: number; lastRun?: string; lastScan?: string }
export interface ProcCfg { enabled: boolean; time: string; /** messages to suppliers are sent without waiting for your approval (only to suppliers you cleared) */ autoSend: boolean; dailyCap: number; challengeEveryDays: number; rfqEveryDays: number; /** savings (USD a year) above which an award is flagged high priority */ escalateSavingsUsdYear: number; expiryWarnDays: number; /** weekday for the search for new suppliers: 1 = Monday */ scanDay: number; lastRun?: string; lastScan?: string }
export interface MarketingCfg { enabled: boolean; time: string; /** ask the AI engines the tracked questions every N days */ aiProbeDays: number; /** model calls per run for those questions (each costs money) */ probesPerRun: number; /** audit our own site every N days */ auditDays: number; maxDraftsPerWeek: number; /** campaign budget (USD) above which a recommendation is flagged high priority */ flagBudgetUsd: number; /** the airports MBAP actually supplies at (owner-set): SEO pages and claims are only ever made for these */ airports: { icao: string; city?: string }[]; /** airport landing pages the agent may draft per week */ airportPagesPerWeek: number; lastRun?: string; lastProbe?: string; lastAudit?: string; lastGsc?: string }
/** Fields of the quotation. Anything left empty prints as "[TO BE CONFIRMED BY MBAP]" and blocks approval. */
export interface QuoteTemplate { legalName: string; address: string; registration: string; phone: string; email: string; website: string; signatoryName: string; signatoryTitle: string; productSpec: string; deliveryTerms: string; paymentTerms: string; taxesText: string; cancellationTerms: string; qualityDocs: string; closing: string }
export interface QuoteAirportCfg { icao: string; minLitres?: number; leadHours?: number; note?: string }
export interface QuoteCfg { enabled: boolean; /** send approved-by-rule quotes without the owner (off until the owner trusts it) */ autoSend: boolean; /** only to contacts already in the customer list, never to new ones */ autoSendKnownOnly: boolean; maxAutoLitres: number; /** send a short "we have it" note the moment a request arrives (no price) */ ackInstantly: boolean; validityDays: number; /** the time we promise the customer for a quotation, from the moment the request arrives */ slaMinutes: number; /** warn the owner this many minutes before a promised time passes */ nudgeMinutes: number; /** phone the owner (information only) when a quote is still undecided after this many minutes */ callAfterMinutes: number; /** chase a client who has not answered a quotation, every this many minutes */ clientChaseMinutes: number; /** tell the client we are still working on a quote without supply after this many minutes */ workingNoteMinutes: number; template: QuoteTemplate; airports: QuoteAirportCfg[] }
/** The CFO's daily price sheet: cost from today's supplier prices, plus a target margin (the selling price) and a minimum margin (the floor: the very bottom that may be offered). */
export interface PricingCfg { /** supplier price requests every day, from the Procurement agent (also needs Procurement switched on) */ requestDaily: boolean; /** send those templated requests without waiting for you (they commit MBAP to nothing) */ requestAutoSend: boolean; /** our fee per litre on top of the supplier's all-in cost, for each of the 12 quarters of trading (model 14, Assumptions row 110). It is the price charged: no percentage, no cap, no overhead line */ feeUsdPerL: number[]; /** litres actually invoiced in each of the 12 quarters (null = not entered yet): the floor rises, and a fee lift is added, if a year runs behind plan */ actualLitres: (number | null)[]; /** hard cap on the fee charged (lift included) from this business quarter on (model 14 Assumptions B112, B113) */ feeCapUsdPerL: number; feeCapFromQuarter: number; /** tell the owner when litres sold year to date are this many % behind the daily budget */ volumeAlertPct: number; /** the day sales start (YYYY-MM-DD): quarter 1 of year 1 starts here (cap schedule, floor, discount budget) */ salesStart: string; /** only the owner can let a quote go this low: landed cost + this */ absoluteFloorUsdPerL: number; /** a cost quote older than this many days is stale */ quoteMaxAgeDays: number; /** flag a cost move bigger than this % since the last sheet */ spikePct: number; /** check the mailbox for supplier answers every N hours after the request */ collectEveryHours: number; /** counter-offers the sales agent may make before the owner steps in */ maxCounters: number; lastRequest?: string; lastCollect?: string }
/** Logistics: after a confirmed sale, arranges the uplift with the parties at the airfield. autoSend off = you release each message (or `dispatch U-0001` on WhatsApp). */
export interface LogisticsCfg { enabled: boolean; autoSend: boolean; /** chase a party that has not answered after this many hours */ chaseHours: number; maxChases: number; /** tell the customer's crew once the refueller confirmed */ customerUpdates: boolean; /** how often the mailbox is read while jobs are open, in minutes */ checkMinutes: number; lastRun?: string }
/** The daily price list the SDR agent sends to clients' operations teams, set against the competition. requireApproval on = you release each day's list. */
export interface PriceListCfg { enabled: boolean; requireApproval: boolean; /** local time (HH:MM) from which it goes, once today's price sheet exists */ time: string; /** show how MBAP compares with the best competing price we have evidence for */ benchmark: boolean; /** a competing price older than this many days is not used */ benchmarkMaxAgeDays: number; benchmarkMinSources: number; lastRun?: string }
export interface Settings { ownerEmail: string; timezone: string; agents: Record<AgentId, AgentCfg>; care: CareCfg; sdr: SdrCfg; market: MarketCfg; it: ItCfg; procurement: ProcCfg; quotes: QuoteCfg; pricing: PricingCfg; logistics: LogisticsCfg; priceList: PriceListCfg; marketing: MarketingCfg }

const DIR = process.env.MBAP_DATA_DIR ?? "data-out";
const FILE = `${DIR}/settings.json`;

/** Starting report format per agent. The owner changes these by talking to the agent or editing in the UI. */
export const DEFAULT_FORMATS: Record<AgentId, string> = {
  "sdr-ae": "Sales report. 1) Headline: new prospects found, drafts waiting for me, replies (one sentence). 2) Regulatory waves from the last day (what changed, where, impact and urgency for MBAP, what we should do), then other market news (new airports, operators, fuel market), with links. 3) Table: prospect | country | segment | status | next step. 4) Follow-ups due today. 5) One recommended action. Keep under 300 words.",
  "fuel-desk": "Overnight desk report. 1) Headline: orders taken, urgent requests, incidents. 2) Table of open requests: order | customer | airport | litres | window | status. 3) Escalations raised and their status. 4) Anything needing a human today. Keep under 200 words.",
  partners: "Supply-side report. 1) Headline on the fuel partner and the airport depot/into-plane provider (rates vs agreed: partner $1.090/L, depot $0.030/L). 2) Open tickets and SLA breaches. 3) Contracts nearing renewal. 4) Risks to MBAP's margin. Keep under 200 words.",
  cmo: "Marketing report. 1) Headline: what moved since yesterday. 2) Table: campaign | spend | leads | won | cost per lead | cost per win. 3) Two market or competitor notes with sources and dates. 4) One recommendation. Keep under 250 words.",
  "customer-care": "Customer care report. 1) Headline: feedback received since yesterday, average rating, sentiment mix. 2) Table: customer | channel | rating | sentiment | main issue. 3) Top recurring themes this month vs last. 4) Open complaints needing a human. 5) Customers not contacted in over 30 days. Keep under 250 words.",
  "market-researcher": "Market brief. 1) Headline: what moved in fuel and oil since yesterday and what it means for MBAP (two sentences). 2) Table: airport | latest jet fuel price (USD/L) | change 7d | change 30d | source. 3) Benchmarks (IATA Jet Fuel Price Monitor by region) and where MBAP's buy cost and list price sit against them. 4) Commodities: Brent, ULSD/heating oil, jet crack spread, USD FX: latest, 7d and 30d change, direction. 5) Two or three market stories worth knowing, with links. 6) What I could not find. Keep under 350 words.",
  "it-manager": "IT and cost report. 1) Headline: spend this month so far, forecast and budget (one sentence). 2) Table by agent: model | calls | cost | share cached. 3) Cost lines still unpriced. 4) Top three savings with estimated USD per month, confidence and how to verify. 5) Market: new or cheaper models and tools this week, with links. Keep under 300 words.",
  procurement: "Procurement report. 1) Headline: what we pay now against the best live quotes and the yearly saving at stake (one sentence). 2) Table: item | we pay (USD/L) | best live quote (USD/L) | supplier | saving per year. 3) Negotiations: supplier | item | last move | waiting on whom. 4) Decisions waiting for me (awards, price increases, new suppliers, expiring contracts), most urgent first. 5) New suppliers found this week. Keep under 250 words.",
  marketing: "Marketing report. 1) Headline: search clicks and impressions, and how often AI engines name MBAP, against the previous period (one sentence). 2) Table: AI engine | questions asked | named MBAP % | change. 3) Top three SEO opportunities (query | position | impressions | what to do). 4) Site audit: score and the three most important fixes. 5) Content and campaigns waiting for my approval. Keep under 250 words.",
  logistics: "Logistics report. 1) Headline: uplifts today and in the next 48 hours, and how many are fully arranged (one sentence). 2) Table: job | aircraft | airport | ETA | litres | refueller confirmed | release | what is missing. 3) Messages waiting for my approval and parties that have not answered. 4) Anything at risk (ETA soon, no confirmation, no refueller on file). Short.",
  "travel-pa": "Travel report. 1) Upcoming trips with dates and references. 2) Anything that needs a decision (unconfirmed plans, visa or passport issues). Keep under 120 words.",
  cfo: "Finance & collections report. 1) Headline: collections and cash in one sentence. Do NOT list P&L lines: the month-to-date P&L is attached as an Excel file. 2) Table of overdue invoices: invoice | customer | amount | days overdue | last chase stage | next allowed stage. 3) Disputes and promises to pay. 4) Margin watch: any price below year average or near cost. 5) Plan: opex and capex versus budget year to date, and cash outlook (lowest cash month). 6) Decisions needed from me. Keep under 300 words.",
  legal: "Legal & compliance report. 1) Headline: contracts awaiting review, approvals pending. 2) Table: item | counterparty | risk (red/amber/green) | next step. 3) Regulatory or sanctions items worth knowing, with sources and dates. Keep under 200 words.",
};

function defaults(): Settings {
  const agents = {} as Record<AgentId, AgentCfg>;
  for (const id of ALL_AGENT_IDS) agents[id] = { enabled: true, emailMode: id === "sdr-ae" ? "send" : "ask", report: { enabled: id !== "travel-pa", time: "07:00", format: DEFAULT_FORMATS[id], history: [] } };
  return { ownerEmail: process.env.REPORT_TO ?? "", timezone: process.env.REPORT_TZ ?? "Asia/Dubai", agents, care: { enabled: false, time: "10:00", dailyCap: 10, cadenceDays: 30, channel: "whatsapp" },
    sdr: { enabled: false, time: "06:00", newPerDay: 10, followupsPerDay: 15, autoSend: false, watchHours: 4 },
    market: { enabled: false, time: "05:30", airports: ["OMDB", "OMDW", "HKJK", "DNMM", "FAOR", "HAAB", "UAAA", "UTTT"] },
    it: { enabled: false, time: "06:30", budgetMonthlyUsd: 0, scanDay: 1 },
    procurement: { enabled: false, time: "06:45", autoSend: false, dailyCap: 10, challengeEveryDays: 30, rfqEveryDays: 60, escalateSavingsUsdYear: 25000, expiryWarnDays: 90, scanDay: 3 },
    priceList: { enabled: false, requireApproval: true, time: "07:30", benchmark: true, benchmarkMaxAgeDays: 7, benchmarkMinSources: 1 },
    logistics: { enabled: false, autoSend: false, chaseHours: 4, maxChases: 2, customerUpdates: true, checkMinutes: 30 },
    pricing: { requestDaily: true, requestAutoSend: true, feeUsdPerL: [0.0223, 0.0145, 0.01225, 0.01225, 0.015, 0.015, 0.015, 0.015, 0.015, 0.015, 0.015, 0.015], actualLitres: Array(12).fill(null), feeCapUsdPerL: 0.015, feeCapFromQuarter: 2, volumeAlertPct: 1, salesStart: "2027-01-01", absoluteFloorUsdPerL: 0.0006, quoteMaxAgeDays: 1, spikePct: 3, collectEveryHours: 2, maxCounters: 3 },
    quotes: { enabled: false, autoSend: false, autoSendKnownOnly: true, maxAutoLitres: 20000, ackInstantly: true, validityDays: 3, slaMinutes: 5, nudgeMinutes: 4, callAfterMinutes: 10, clientChaseMinutes: 60, workingNoteMinutes: 60, airports: [],
      template: { legalName: "", address: "", registration: "", phone: "", email: "", website: "", signatoryName: "", signatoryTitle: "", productSpec: "", deliveryTerms: "", paymentTerms: "", taxesText: "", cancellationTerms: "", qualityDocs: "", closing: "" } },
    marketing: { enabled: false, time: "06:50", aiProbeDays: 7, probesPerRun: 20, auditDays: 7, maxDraftsPerWeek: 3, flagBudgetUsd: 5000, airports: [{ icao: "FZAA", city: "Kinshasa" }, { icao: "FCBB", city: "Brazzaville" }, { icao: "GMMN", city: "Casablanca" }, { icao: "DFFD", city: "Ouagadougou" }, { icao: "HUEN", city: "Entebbe" }, { icao: "FBMN", city: "Maun" }, { icao: "FBSK", city: "Gaborone" }, { icao: "FAOR", city: "Johannesburg" }, { icao: "FAKN", city: "Mpumalanga" }, { icao: "FASZ", city: "Skukuza" }, { icao: "HTKJ", city: "Kilimanjaro" }, { icao: "HTDA", city: "Dar es Salaam" }, { icao: "HKNW", city: "Nairobi Wilson" }, { icao: "HKJK", city: "Nairobi" }, { icao: "FYWH", city: "Windhoek" }, { icao: "FLLS", city: "Lusaka" }, { icao: "FQMA", city: "Maputo" }, { icao: "FQBR", city: "Beira" }, { icao: "FOOL", city: "Libreville" }], airportPagesPerWeek: 4 } };
}

let cache: Settings | null = null;
export function getSettings(): Settings {
  if (cache) return cache;
  const d = defaults();
  if (existsSync(FILE)) {
    try {
      const saved = JSON.parse(readFileSync(FILE, "utf8")) as Partial<Settings>;
      d.ownerEmail = saved.ownerEmail || d.ownerEmail; d.timezone = saved.timezone || d.timezone;
      for (const id of ALL_AGENT_IDS) { const a = saved.agents?.[id]; if (a) d.agents[id] = { enabled: a.enabled ?? true, emailMode: a.emailMode ?? d.agents[id].emailMode, report: { ...d.agents[id].report, ...a.report } }; }
      d.care = { ...d.care, ...saved.care }; d.sdr = { ...d.sdr, ...saved.sdr }; d.market = { ...d.market, ...saved.market }; d.it = { ...d.it, ...saved.it }; d.procurement = { ...d.procurement, ...saved.procurement }; d.marketing = { ...d.marketing, ...saved.marketing }; d.logistics = { ...d.logistics, ...saved.logistics }; d.priceList = { ...d.priceList, ...saved.priceList }; d.pricing = { ...d.pricing, ...saved.pricing }; d.quotes = { ...d.quotes, ...saved.quotes, template: { ...d.quotes.template, ...saved.quotes?.template } };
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
