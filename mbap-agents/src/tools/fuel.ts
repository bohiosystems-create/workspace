import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { depotStock, orders, nextId } from "../data/store.js";
import { getAirport } from "../data/airports.js";
import { ctx, isExternal } from "../core/context.js";

export const checkAvailability = betaZodTool({
  name: "check_depot_availability",
  description: "Check stock of a product across depots against a requested volume.",
  inputSchema: z.object({ product: z.string(), litres: z.number() }),
  run: async ({ product, litres }) => JSON.stringify(
    Object.entries(depotStock).map(([depot, s]) => (isExternal() ? { depot, covers: (s[product] ?? 0) >= litres } : { depot, available: s[product] ?? 0, covers: (s[product] ?? 0) >= litres }))), // stock levels are internal
});

export const orderStatus = betaZodTool({
  name: "get_order_status",
  description: "Look up a fuel order by id.",
  inputSchema: z.object({ orderId: z.string() }),
  run: async ({ orderId }) => {
    const o = orders.get(orderId);
    if (o && isExternal() && o.customer !== ctx()!.session.actor.contactId) return JSON.stringify({ found: false }); // customers see only their own orders
    return JSON.stringify(o ?? { found: false });
  },
});

export const createFuelRequest = betaZodTool({
  name: "create_fuel_request",
  description: "Log a delivery request for the dispatch team. This creates a REQUEST (status 'requested'); dispatch confirms the slot and price. Confirm product, litres, site and window with the customer before calling.",
  inputSchema: z.object({
    customer: z.string(), product: z.string(), litres: z.number().positive(),
    airport: z.string().describe("ICAO or IATA code of the uplift airport, verified with lookup_airport"), apron: z.string().optional().describe("Apron/stand/tail number if known"),
    window: z.string(), urgent: z.boolean().default(false),
  }),
  run: async (i) => {
    if (isExternal()) { const who = ctx()!.session.actor.contactId; if (!who) return "REFUSED: we could not identify you as a customer on this channel; a colleague will contact you to confirm the order."; i = { ...i, customer: who }; }
    const ap = getAirport(i.airport);
    if (!ap) return `REFUSED: "${i.airport}" is not a known airport code. Use lookup_airport and confirm the ICAO code with the customer.`;
    const id = nextId("FO", orders.size + 2000);
    orders.set(id, { id, customer: i.customer, product: i.product, litres: i.litres, site: `${ap.icao} ${ap.name}${i.apron ? ", " + i.apron : ""}`, window: i.window, status: i.urgent ? "requested-urgent" : "requested" });
    return `Request ${id} logged for ${ap.icao} (${ap.name}). Dispatch will confirm slot and price.`;
  },
});
