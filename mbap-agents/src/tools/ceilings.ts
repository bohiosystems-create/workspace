import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { ctx } from "../core/context.js";
import { ceilings, removeCeiling, setCeiling } from "../data/ceilings.js";
import { densityAt, recordDensity } from "../data/density.js";

const kind = () => ctx()?.session.actor.kind ?? "external";
export const priceCeilingsTool = betaZodTool({
  name: "price_ceilings", description: "Government-set Jet A-1 prices and ceilings (USD per litre) by airport. With an ICAO code, that airport only. A binding ceiling caps the quote; an advisory one only warns.",
  inputSchema: z.object({ airport: z.string().optional() }),
  run: async (i: any) => JSON.stringify(ceilings().filter((c) => !i.airport || c.icao === i.airport.toUpperCase())),
});
export const setPriceCeilingTool = betaZodTool({
  name: "set_price_ceiling", description: "OWNER ONLY. Set, change or remove (remove: true) the regulated Jet A-1 ceiling at an airport, in USD per litre. binding false = advisory only.",
  inputSchema: z.object({ airport: z.string(), usdPerLitre: z.number().optional(), binding: z.boolean().optional(), note: z.string().optional(), remove: z.boolean().optional() }),
  run: async (i: any) => (kind() !== "internal" ? "REFUSED: only the owner can change a regulated ceiling." : i.remove ? removeCeiling(i.airport) : i.usdPerLitre === undefined ? "REFUSED: give the ceiling in USD per litre" : setCeiling(i.airport, i.usdPerLitre, i.binding ?? true, i.note ?? "set by the owner")),
});
export const recordDensityTool = betaZodTool({
  name: "record_density", description: "Record the Jet A-1 density the supplier at an airport gave (kg per litre, 0.775 to 0.840). Needed before anything is quoted by kg or lb.",
  inputSchema: z.object({ airport: z.string(), kgPerLitre: z.number(), supplier: z.string() }),
  run: async (i: any) => (kind() === "external" ? "REFUSED: not for customers." : recordDensity(i.airport, i.kgPerLitre, i.supplier)),
});
export const densityTool = betaZodTool({ name: "airport_density", description: "The supplier density on file for an airport, or none.", inputSchema: z.object({ airport: z.string() }), run: async (i: any) => (kind() === "external" ? "REFUSED: not for customers." : JSON.stringify(densityAt(i.airport) ?? "none on file")) });
export const ceilingTools = [priceCeilingsTool, setPriceCeilingTool, recordDensityTool, densityTool];
