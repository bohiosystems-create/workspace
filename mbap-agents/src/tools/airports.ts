import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { airportMeta, regionOf, searchAirports } from "../data/airports.js";

export const lookupAirport = betaZodTool({
  name: "lookup_airport",
  description: `Look up airports by ICAO code (e.g. OMDB), IATA code (DXB) or name words. Directory of ${airportMeta.count.toLocaleString("en-US")} airports (source: OpenNav, fetched ${airportMeta.fetched}); it covers major/commercial airports, not every airstrip, and says NOTHING about whether MBAP can supply fuel there. Use it to confirm the exact ICAO code before taking an order or quoting.`,
  inputSchema: z.object({ query: z.string().describe("ICAO, IATA, or part of the airport name/city") }),
  run: async ({ query }) => {
    const hits = searchAirports(query);
    return JSON.stringify(hits.length ? hits.map((a) => ({ ...a, icaoRegion: regionOf(a.icao) })) : { found: false, hint: "Ask the customer for the ICAO or IATA code. If it is a private strip not in the directory, escalate to a human." });
  },
});
