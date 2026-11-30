import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { airportMeta, regionOf, searchAirports, airportsByPrefix } from "../data/airports.js";

export const lookupAirport = betaZodTool({
  name: "lookup_airport",
  description: `Look up airports by ICAO code (e.g. OMDB), IATA code (DXB) or name words. Directory of ${airportMeta.count.toLocaleString("en-US")} airports (source: OpenNav, fetched ${airportMeta.fetched}); it covers major/commercial airports, not every airstrip, and says NOTHING about whether MBAP can supply fuel there. Use it to confirm the exact ICAO code before taking an order or quoting.`,
  inputSchema: z.object({ query: z.string().optional().describe("ICAO, IATA, or part of the airport name/city"), icaoPrefix: z.string().max(3).optional().describe("List airports whose ICAO starts with this, e.g. UA (Kazakhstan), UT (Uzbekistan/Tajikistan/Turkmenistan), HK (Kenya), or a region letter like H/F/D/G for Africa. Max 60 returned.") }),
  run: async ({ query, icaoPrefix }) => {
    if (icaoPrefix) return JSON.stringify(airportsByPrefix(icaoPrefix, 60));
    if (!query) return JSON.stringify({ error: "give query or icaoPrefix" });
    const hits = searchAirports(query);
    return JSON.stringify(hits.length ? hits.map((a) => ({ ...a, icaoRegion: regionOf(a.icao) })) : { found: false, hint: "Ask the customer for the ICAO or IATA code. If it is a private strip not in the directory, escalate to a human." });
  },
});
