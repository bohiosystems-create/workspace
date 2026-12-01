import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { isExternal, NOT_FOR_CUSTOMERS } from "../core/context.js";
import { KINDS, UNITS, convert, history, mbapPosition, recordPoint, trends } from "../core/marketData.js";

/** Market data is internal: customers and prospects never see it (it reveals MBAP's positioning). */
const staff = <T>(fn: (i: T) => unknown) => async (i: T) => (isExternal() ? NOT_FOR_CUSTOMERS : JSON.stringify(fn(i)));

export const recordPriceTool = betaZodTool({
  name: "record_price",
  description: "Record ONE observed market price with its source: an airport fuel price (Jet A-1 into-plane or posted), an industry benchmark (e.g. IATA Jet Fuel Price Monitor, a regulator's published price), a commodity (Brent, WTI, ULSD/heating oil, jet crack spread, gas) or an FX rate. The value MUST be stated on the source page: never estimate, average, or infer. Use the date the price APPLIES to (not today's date unless it is today's quote). Keep the original unit and currency; do not convert. Rejected if the value is implausible for its unit (likely a unit or currency mistake) or jumps >40% from the previous point (re-read the source, then confirmOutlier if it is really right).",
  inputSchema: z.object({
    kind: z.enum(KINDS), name: z.string().min(3).max(120).describe("Stable series name, e.g. 'Jet A-1 into-plane', 'IATA Jet Fuel Price Monitor: Africa', 'Brent crude', 'Jet crack spread'. Reuse the exact same name every time for the same series."),
    airport: z.string().optional().describe("ICAO or IATA code: required for airport_price"), product: z.string().optional().describe("e.g. Jet A-1, ULSD, Brent"),
    value: z.number(), unit: z.enum(UNITS), currency: z.string().length(3).default("USD"), observedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    sourceName: z.string(), sourceUrl: z.string().url(), note: z.string().max(300).optional().describe("Caveats: taxes included?, delivered or ex-tank?, weekly average?, delayed quote?"), confirmOutlier: z.boolean().optional(),
  }),
  run: async (i) => {
    if (isExternal()) return NOT_FOR_CUSTOMERS;
    const r = recordPoint(i); if (!r.ok) return `REJECTED: ${r.error}`;
    return r.duplicate ? `Already recorded as ${r.id}.` : `Recorded ${r.id}${r.suspect ? " (flagged suspect: excluded from trends until verified)" : ""}.`;
  },
});
export const priceTrendTool = betaZodTool({
  name: "price_trend",
  description: "Computed trends per series (latest value with date and source, change over 7/30/90 days in absolute and %, 90-day min/max, direction). Filter by name text, airport code or kind. ALWAYS use this for any statement about trends or changes: never calculate them yourself.",
  inputSchema: z.object({ name: z.string().optional(), airport: z.string().optional(), kind: z.enum(KINDS).optional() }),
  run: staff((i: any) => trends(i)),
});
export const priceHistoryTool = betaZodTool({
  name: "price_history",
  description: "Raw recorded points for a series over the last N days (date, value, unit, source). Use to check what is already recorded before scanning, so you only add what is new.",
  inputSchema: z.object({ name: z.string(), airport: z.string().optional(), days: z.number().int().min(1).max(400).default(60) }),
  run: staff((i: any) => history(i.name, i.airport, i.days)),
});
export const convertPriceTool = betaZodTool({
  name: "convert_price",
  description: "Exact unit conversion between USD/L, USD/gal, USD/bbl and USD/MT for fuel (default Jet A-1 density 0.80 kg/L: say so when it matters). Use it instead of mental arithmetic, e.g. to compare a $/gallon airport quote with MBAP's $/litre.",
  inputSchema: z.object({ value: z.number(), from: z.enum(["USD/L", "USD/gal", "USD/bbl", "USD/MT"]), to: z.enum(["USD/L", "USD/gal", "USD/bbl", "USD/MT"]), densityKgPerL: z.number().min(0.7).max(0.9).default(0.8) }),
  run: staff((i: any) => ({ value: i.value, from: i.from, to: i.to, result: +(convert(i.value, i.from, i.to, i.densityKgPerL) ?? NaN).toFixed(4), densityKgPerL: i.densityKgPerL })),
});
export const mbapPositionTool = betaZodTool({
  name: "mbap_position",
  description: "MBAP's buy cost and list price against the latest recorded airport and benchmark prices, in USD per litre (internal only). Use to say where MBAP's pricing sits versus the market; never share these numbers outside MBAP.",
  inputSchema: z.object({}),
  run: staff(() => mbapPosition()),
});
export const marketTools = [recordPriceTool, priceTrendTool, priceHistoryTool, convertPriceTool, mbapPositionTool];
export const marketReadTools = [priceTrendTool, mbapPositionTool, convertPriceTool];
