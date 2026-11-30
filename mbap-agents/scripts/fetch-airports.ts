/**
 * Builds src/data/airports.json from https://opennav.com/airportcodes/icao?A .. ?Z
 * (26 requests, ~1s apart; robots.txt allows crawling). Re-run to refresh: `npm run airports:refresh`.
 * Behind a proxy run with: NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=/path/to/ca.crt npm run airports:refresh
 */
import { writeFileSync } from "node:fs";

const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).trim();

// Names that opennav serves double-encoded (verified by hand against the airports concerned).
const NAME_FIXES: Record<string, string> = { "Ã\u008dsafjörður": "Ísafjörður", "Ãžingeyri": "Þingeyri", "KÃ¶ln": "Köln" };
const fixName = (n: string) => Object.entries(NAME_FIXES).reduce((acc, [bad, good]) => acc.replaceAll(bad, good), n);

const ROW = /<tr><td>([^<]{1,8})<\/td><td[^>]*>([^<]*)<\/td><td><a href="\/airport\/[^"]*">([^<]*)<\/a><\/td><\/tr>/g;

const skipped: string[] = [];
const out: { icao: string; iata: string | null; name: string }[] = [];
for (const L of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
  const res = await fetch(`https://opennav.com/airportcodes/icao?${L}`, { headers: { "user-agent": "mbap-airport-sync/1.0" } });
  if (!res.ok) throw new Error(`letter ${L}: HTTP ${res.status}`);
  const html = await res.text();
  let n = 0;
  for (const m of html.matchAll(ROW)) {
    n++;
    const icao = decode(m[1]), iata = decode(m[2]);
    if (!/^[A-Z]{4}$/.test(icao)) { skipped.push(`${icao} (${decode(m[3])})`); continue; } // placeholder codes like "EK_4" / "N/A"
    out.push({ icao, iata: /^[A-Z]{3}$/.test(iata) ? iata : null, name: fixName(decode(m[3])) });
  }
  const links = (html.match(/href="\/airport\//g) ?? []).length;
  console.log(`${L}: ${n} rows (${links} airport links)`);
  if (n !== links) console.warn(`  WARNING ${L}: parsed ${n} of ${links} links, layout may have changed`);
  await new Promise((r) => setTimeout(r, 1000));
}
const seen = new Set<string>();
const unique = out.filter((a) => (seen.has(a.icao) ? false : (seen.add(a.icao), true))).sort((a, b) => a.icao.localeCompare(b.icao));
writeFileSync("src/data/airports.json", JSON.stringify({ source: "https://opennav.com/airportcodes/icao", fetched: new Date().toISOString().slice(0, 10), count: unique.length, airports: unique }));
console.log(`wrote ${unique.length} airports; skipped ${skipped.length} rows without a valid ICAO code: ${skipped.join(", ")}`);
