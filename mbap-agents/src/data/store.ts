/**
 * DEMO DATA ONLY. Everything here stands in for MBAP's real systems (CRM, ERP/billing,
 * depot/supplier feeds, ticketing). Each tool in src/tools reads/writes through this module,
 * so going live = replacing these with real API/DB calls, nothing else changes.
 */
export const leads = new Map<string, { id: string; company: string; contact: string; segment: string; volumeLitresMonth?: number; stage: string; notes: string[] }>([
  ["L-1001", { id: "L-1001", company: "Demo Charter Ltd", contact: "Omar", segment: "charter", volumeLitresMonth: 250000, stage: "qualified", notes: [] }],
]);
export const orders = new Map<string, { id: string; customer: string; product: string; litres: number; site: string; window: string; status: string }>([
  ["FO-2001", { id: "FO-2001", customer: "Demo Charter Ltd", product: "jet-a1", litres: 20000, site: "Airport X, apron 3", window: "tomorrow 08-12", status: "dispatched" }],
]);
export const depotStock: Record<string, Record<string, number>> = {
  "Airport-X depot": { "jet-a1": 450000 },
  "Airport-Y depot": { "jet-a1": 80000 },
};
export const partners = new Map<string, { id: string; name: string; type: string; openTickets: number; salesLitresMonth: number; contractEnd: string }>([
  ["P-3001", { id: "P-3001", name: "Demo Supply Partner", type: "fuel-supplier", openTickets: 1, salesLitresMonth: 410000, contractEnd: "2027-06-30" }],
  ["P-3002", { id: "P-3002", name: "Demo Airport Depot", type: "depot-into-plane", openTickets: 0, salesLitresMonth: 410000, contractEnd: "2027-12-31" }],
]);
import { loadJson, saveJson } from "../core/persist.js";
const daysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
export interface Customer { name: string; billingEmail: string; segment: string; contactName?: string; email?: string; whatsapp?: string; language?: string }
export const customers = new Map<string, Customer>([
  ["Demo Charter Ltd", { name: "Demo Charter Ltd", billingEmail: "ap@demo-charter.example", segment: "charter", contactName: "Omar", email: "omar@demo-charter.example", whatsapp: "+10000000001", language: "en" }],
  ["Demo Mining Co", { name: "Demo Mining Co", billingEmail: "accounts@demo-mining.example", segment: "mining", contactName: "Grace", email: "grace@demo-mining.example", whatsapp: "+10000000002", language: "en" }],
]);
export interface Invoice {
  id: string; customer: string; billingEmail: string; orderId?: string; litres: number; pricePerLitre: number;
  amount: number; currency: string; termsDays: number; issued?: string; due?: string;
  status: "draft" | "issued" | "paid" | "disputed"; promisedPayDate?: string; lastChased?: string; stageSent?: string; notes: string[];
}
export const invoices = new Map<string, Invoice>([
  ["INV-0001", { id: "INV-0001", customer: "Demo Charter Ltd", billingEmail: "ap@demo-charter.example", litres: 150000, pricePerLitre: 1.139, amount: 170850, currency: "USD", termsDays: 30, issued: daysAgo(42), due: daysAgo(12), status: "issued", notes: [] }],
  ["INV-0002", { id: "INV-0002", customer: "Demo Mining Co", billingEmail: "accounts@demo-mining.example", litres: 50000, pricePerLitre: 1.166, amount: 58300, currency: "USD", termsDays: 30, issued: daysAgo(77), due: daysAgo(47), status: "issued", notes: [] }],
]);
/** Invoices persist across restarts (they are the revenue side of the P&L). Demo invoices are only the starting seed. */
const savedInvoices = loadJson<Invoice[] | null>("invoices", null);
if (savedInvoices) { invoices.clear(); for (const v of savedInvoices) invoices.set(v.id, v); }
export const saveInvoices = () => saveJson("invoices", [...invoices.values()]);
export const finance = { revenueMonth: 9_800_000, cogsMonth: 9_150_000, opexMonth: 310_000, cash: 2_400_000, currency: "USD" };
export const campaigns = [
  { name: "Charter operators outreach", spend: 40000, leads: 52, won: 4 },
  { name: "NGO & mining LinkedIn", spend: 25000, leads: 18, won: 1 },
];
export const tickets: { id: string; kind: string; ref: string; summary: string }[] = [];
export const escalations: { id: string; priority: string; reason: string; contact?: string }[] = [];

export function nextId(prefix: string, n: number) { return `${prefix}-${String(n + 1).padStart(4, "0")}`; }
