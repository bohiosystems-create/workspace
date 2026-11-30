/** Key target geographies for prospecting. ICAO prefixes let the sales agent list airports for a region via lookup_airport. */
export const GEOGRAPHIES = {
  africa: { label: "Africa", icaoPrefixes: ["D", "F", "G", "H"], note: "All African countries; prioritise mining regions, UN/NGO operating hubs and cargo/charter corridors." },
  centralAsia: { label: "Central Asia", countries: ["Kazakhstan", "Uzbekistan", "Kyrgyzstan", "Tajikistan", "Turkmenistan"], icaoPrefixes: ["UA", "UC", "UT"], note: "UA = Kazakhstan, UC = Kyrgyzstan, UT = Uzbekistan/Tajikistan/Turkmenistan." },
} as const;
export const PROSPECT_SEGMENTS = ["charter", "cargo", "ngo", "mining", "other"] as const;
