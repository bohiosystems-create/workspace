/**
 * DEMO DATA ONLY. Everything here stands in for MBAP's real systems (CRM, ERP/billing,
 * depot management, ticketing). Each tool in src/tools reads/writes through this module,
 * so going live = replacing these functions with real API/DB calls, nothing else changes.
 */
export const leads = new Map<string, { id: string; company: string; contact: string; segment: string; volumeLitresMonth?: number; stage: string; notes: string[] }>([
  ["L-1001", { id: "L-1001", company: "Demo Logistics Co", contact: "Omar", segment: "fleet", volumeLitresMonth: 250000, stage: "qualified", notes: [] }],
]);
export const orders = new Map<string, { id: string; customer: string; product: string; litres: number; site: string; window: string; status: string }>([
  ["FO-2001", { id: "FO-2001", customer: "Demo Logistics Co", product: "diesel", litres: 20000, site: "Yard 3", window: "tomorrow 08-12", status: "dispatched" }],
]);
export const depotStock: Record<string, Record<string, number>> = {
  "Depot-A": { diesel: 450000, gasoline95: 120000 },
  "Depot-B": { diesel: 80000, gasoline95: 300000 },
};
export const partners = new Map<string, { id: string; name: string; type: string; openTickets: number; salesLitresMonth: number; contractEnd: string }>([
  ["P-3001", { id: "P-3001", name: "Demo Station Operator", type: "station", openTickets: 1, salesLitresMonth: 410000, contractEnd: "2027-06-30" }],
]);
export const receivables = [
  { customer: "Demo Logistics Co", amount: 182000, daysOverdue: 12 },
  { customer: "Other Client", amount: 64000, daysOverdue: 47 },
];
export const finance = { revenueMonth: 9_800_000, cogsMonth: 9_150_000, opexMonth: 310_000, cash: 2_400_000, currency: "LCY" };
export const campaigns = [
  { name: "Fleet cards Q4", spend: 40000, leads: 52, won: 4 },
  { name: "Station network LinkedIn", spend: 25000, leads: 18, won: 1 },
];
export const tickets: { id: string; kind: string; ref: string; summary: string }[] = [];
export const escalations: { id: string; priority: string; reason: string; contact?: string }[] = [];

export function nextId(prefix: string, n: number) { return `${prefix}-${String(n + 1).padStart(4, "0")}`; }
