/**
 * Country and continent of an airport from its ICAO code. ICAO location indicators are assigned by country: the first one or two letters
 * name the State (HK = Kenya, FZ = DR Congo, OM = UAE). One-letter blocks (K, C, Y, Z, U...) cover a whole country or region.
 */
export type Continent = "Africa" | "Middle East" | "Europe" | "Asia" | "North America" | "South America" | "Oceania" | "Other";
type C = [string, Continent];
const TWO: Record<string, C> = {
  // Africa
  DA: ["Algeria", "Africa"], DB: ["Benin", "Africa"], DF: ["Burkina Faso", "Africa"], DG: ["Ghana", "Africa"], DI: ["Côte d'Ivoire", "Africa"], DN: ["Nigeria", "Africa"], DR: ["Niger", "Africa"], DT: ["Tunisia", "Africa"], DX: ["Togo", "Africa"],
  FA: ["South Africa", "Africa"], FB: ["Botswana", "Africa"], FC: ["Republic of the Congo", "Africa"], FD: ["Eswatini", "Africa"], FE: ["Central African Republic", "Africa"], FG: ["Equatorial Guinea", "Africa"], FH: ["Saint Helena", "Africa"], FI: ["Mauritius", "Africa"], FJ: ["British Indian Ocean Territory", "Asia"], FK: ["Cameroon", "Africa"], FL: ["Zambia", "Africa"], FM: ["Madagascar / Comoros / Réunion", "Africa"], FN: ["Angola", "Africa"], FO: ["Gabon", "Africa"], FP: ["São Tomé and Príncipe", "Africa"], FQ: ["Mozambique", "Africa"], FS: ["Seychelles", "Africa"], FT: ["Chad", "Africa"], FV: ["Zimbabwe", "Africa"], FW: ["Malawi", "Africa"], FX: ["Lesotho", "Africa"], FY: ["Namibia", "Africa"], FZ: ["DR Congo", "Africa"],
  GA: ["Mali", "Africa"], GB: ["Gambia", "Africa"], GC: ["Canary Islands (Spain)", "Africa"], GE: ["Ceuta and Melilla (Spain)", "Africa"], GF: ["Sierra Leone", "Africa"], GG: ["Guinea-Bissau", "Africa"], GL: ["Liberia", "Africa"], GM: ["Morocco", "Africa"], GO: ["Senegal", "Africa"], GQ: ["Mauritania", "Africa"], GS: ["Western Sahara", "Africa"], GU: ["Guinea", "Africa"], GV: ["Cabo Verde", "Africa"],
  HA: ["Ethiopia", "Africa"], HB: ["Burundi", "Africa"], HC: ["Somalia", "Africa"], HD: ["Djibouti", "Africa"], HE: ["Egypt", "Africa"], HH: ["Eritrea", "Africa"], HK: ["Kenya", "Africa"], HL: ["Libya", "Africa"], HR: ["Rwanda", "Africa"], HS: ["Sudan", "Africa"], HJ: ["South Sudan", "Africa"], HT: ["Tanzania", "Africa"], HU: ["Uganda", "Africa"],
  // Middle East
  OA: ["Afghanistan", "Asia"], OB: ["Bahrain", "Middle East"], OE: ["Saudi Arabia", "Middle East"], OI: ["Iran", "Middle East"], OJ: ["Jordan", "Middle East"], OK: ["Kuwait", "Middle East"], OL: ["Lebanon", "Middle East"], OM: ["United Arab Emirates", "Middle East"], OO: ["Oman", "Middle East"], OP: ["Pakistan", "Asia"], OR: ["Iraq", "Middle East"], OS: ["Syria", "Middle East"], OT: ["Qatar", "Middle East"], OY: ["Yemen", "Middle East"], LL: ["Israel", "Middle East"], LV: ["Palestine", "Middle East"],
  // Europe
  EB: ["Belgium", "Europe"], ED: ["Germany", "Europe"], ET: ["Germany", "Europe"], EE: ["Estonia", "Europe"], EF: ["Finland", "Europe"], EG: ["United Kingdom", "Europe"], EH: ["Netherlands", "Europe"], EI: ["Ireland", "Europe"], EK: ["Denmark", "Europe"], EL: ["Luxembourg", "Europe"], EN: ["Norway", "Europe"], EP: ["Poland", "Europe"], ES: ["Sweden", "Europe"], EV: ["Latvia", "Europe"], EY: ["Lithuania", "Europe"],
  LA: ["Albania", "Europe"], LB: ["Bulgaria", "Europe"], LC: ["Cyprus", "Europe"], LD: ["Croatia", "Europe"], LE: ["Spain", "Europe"], LF: ["France", "Europe"], LG: ["Greece", "Europe"], LH: ["Hungary", "Europe"], LI: ["Italy", "Europe"], LJ: ["Slovenia", "Europe"], LK: ["Czechia", "Europe"], LM: ["Malta", "Europe"], LN: ["Monaco", "Europe"], LO: ["Austria", "Europe"], LP: ["Portugal", "Europe"], LQ: ["Bosnia and Herzegovina", "Europe"], LR: ["Romania", "Europe"], LS: ["Switzerland", "Europe"], LT: ["Türkiye", "Europe"], LU: ["Moldova", "Europe"], LW: ["North Macedonia", "Europe"], LX: ["Gibraltar", "Europe"], LY: ["Serbia / Montenegro", "Europe"], LZ: ["Slovakia", "Europe"], BI: ["Iceland", "Europe"], BK: ["Kosovo", "Europe"], UK: ["Ukraine", "Europe"], UM: ["Belarus / Kaliningrad", "Europe"], UG: ["Georgia / Armenia", "Asia"], UB: ["Azerbaijan", "Asia"], UA: ["Kazakhstan / Kyrgyzstan", "Asia"], UT: ["Central Asia", "Asia"],
  // Asia
  VA: ["India", "Asia"], VE: ["India", "Asia"], VI: ["India", "Asia"], VO: ["India", "Asia"], VC: ["Sri Lanka", "Asia"], VD: ["Cambodia", "Asia"], VG: ["Bangladesh", "Asia"], VH: ["Hong Kong", "Asia"], VL: ["Laos", "Asia"], VM: ["Macau", "Asia"], VN: ["Nepal", "Asia"], VQ: ["Bhutan", "Asia"], VR: ["Maldives", "Asia"], VT: ["Thailand", "Asia"], VV: ["Vietnam", "Asia"], VY: ["Myanmar", "Asia"],
  WA: ["Indonesia", "Asia"], WI: ["Indonesia", "Asia"], WB: ["Malaysia / Brunei", "Asia"], WM: ["Malaysia", "Asia"], WS: ["Singapore", "Asia"], RJ: ["Japan", "Asia"], RO: ["Japan", "Asia"], RK: ["South Korea", "Asia"], RC: ["Taiwan", "Asia"], RP: ["Philippines", "Asia"], ZK: ["North Korea", "Asia"], ZM: ["Mongolia", "Asia"],
  // Americas
  MM: ["Mexico", "North America"], MG: ["Guatemala", "North America"], MH: ["Honduras", "North America"], MN: ["Nicaragua", "North America"], MR: ["Costa Rica", "North America"], MP: ["Panama", "North America"], MS: ["El Salvador", "North America"], MZ: ["Belize", "North America"], MK: ["Jamaica", "North America"], MD: ["Dominican Republic", "North America"], MU: ["Cuba", "North America"], MY: ["Bahamas", "North America"], TJ: ["Puerto Rico", "North America"],
  SA: ["Argentina", "South America"], SB: ["Brazil", "South America"], SD: ["Brazil", "South America"], SN: ["Brazil", "South America"], SS: ["Brazil", "South America"], SW: ["Brazil", "South America"], SC: ["Chile", "South America"], SE: ["Ecuador", "South America"], SG: ["Paraguay", "South America"], SK: ["Colombia", "South America"], SL: ["Bolivia", "South America"], SM: ["Suriname", "South America"], SO: ["French Guiana", "South America"], SP: ["Peru", "South America"], SU: ["Uruguay", "South America"], SV: ["Venezuela", "South America"], SY: ["Guyana", "South America"],
  // Oceania
  NZ: ["New Zealand", "Oceania"], NF: ["Fiji / Tonga", "Oceania"], NT: ["French Polynesia", "Oceania"], AY: ["Papua New Guinea", "Oceania"], PH: ["United States (Hawaii)", "Oceania"], PA: ["United States (Alaska)", "North America"],
};
const ONE: Record<string, C> = { K: ["United States", "North America"], C: ["Canada", "North America"], Y: ["Australia", "Oceania"], Z: ["China", "Asia"], U: ["Russia", "Europe"], T: ["Caribbean", "North America"], M: ["Central America", "North America"], S: ["South America", "South America"], N: ["South Pacific", "Oceania"], P: ["North Pacific", "Oceania"], W: ["South-East Asia", "Asia"], V: ["South Asia", "Asia"], R: ["East Asia", "Asia"], O: ["Middle East", "Middle East"], L: ["Southern Europe", "Europe"], E: ["Northern Europe", "Europe"], D: ["West Africa", "Africa"], F: ["Southern Africa", "Africa"], G: ["West Africa", "Africa"], H: ["East Africa", "Africa"], A: ["South-West Pacific", "Oceania"], B: ["North Atlantic", "Europe"] };

export function countryOf(icao: string): { country: string; continent: Continent } {
  const c = icao.trim().toUpperCase(), hit = TWO[c.slice(0, 2)] ?? ONE[c[0]] ?? ["Unknown", "Other"] as C;
  return { country: hit[0], continent: hit[1] };
}

/** The two-letter ICAO blocks of a country, by the name used above (e.g. "Kenya" -> ["HK"]). Central Asia is split by hand: UT is shared. */
const CENTRAL_ASIA: Record<string, string[]> = { Kazakhstan: ["UA"], Kyrgyzstan: ["UC"], Tajikistan: ["UTD"], Turkmenistan: ["UTA"], Uzbekistan: ["UTT", "UTS", "UTN", "UTF", "UTK"] };
export function icaoPrefixesOf(country: string): string[] { return CENTRAL_ASIA[country] ?? Object.entries(TWO).filter(([, c]) => c[0] === country).map(([k]) => k); }
/** Countries in Africa (single countries only, not regions or territories) and the five Central Asian republics. */
export function africaAndCentralAsia(): string[] {
  const af = [...new Set(Object.values(TWO).filter((c) => c[1] === "Africa").map((c) => c[0]))].filter((n) => !/Africa$|Saint Helena|Spain|Western Sahara|Indian Ocean/.test(n) || n === "South Africa" || n === "Central African Republic");
  return [...af.sort(), ...Object.keys(CENTRAL_ASIA)];
}
