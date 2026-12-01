/**
 * P&Ls are issued ONLY as Excel files. This is the backstop that keeps them out of every text channel (chat, WhatsApp, email bodies, reports):
 * text that lists several P&L line items with amounts (revenue, COGS, gross profit, operating costs, EBITDA...) is treated as a P&L.
 * A sentence that mentions one or two figures is not a P&L and passes.
 */
const KEYS: [string, RegExp][] = [
  ["revenue", /\b(revenue|turnover|net sales|total sales)\b/i], ["cogs", /\b(cogs|cost of (goods|sales|fuel))\b/i], ["gross", /\bgross (profit|margin)\b/i],
  ["opex", /\b(opex|operating (costs?|expenses?)|overheads?)\b/i], ["profit", /\b(ebitda|ebit|operating profit|net (profit|income|loss))\b/i],
];
const HAS_AMOUNT = /(?:[$€£]\s?\(?-?\d|\d[\d,]*(?:\.\d+)?\s?(?:%|usd|k\b|m\b)|\b\d{1,3}(?:,\d{3})+\b)/i;
export const PNL_NOTICE = "(P&L lines removed: P&Ls are issued only as Excel files. Ask for the P&L and you will get the workbook.)";

const keyed = (line: string) => (HAS_AMOUNT.test(line) ? KEYS.filter(([, re]) => re.test(line)).map(([k]) => k) : []);
export function looksLikePnl(text: string): boolean {
  const found = new Set<string>(); let lines = 0;
  for (const l of text.split("\n")) { const k = keyed(l); if (k.length) { lines++; k.forEach((x) => found.add(x)); } }
  return found.size >= 4 && lines >= 3;
}
const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
/** Remove the P&L lines (and any markdown table rows) from a text that looks like a P&L; everything else is kept. */
export function stripPnl(text: string): string {
  if (!looksLikePnl(text)) return text;
  const kept = text.split("\n").filter((l) => !keyed(l).length && !isTableRow(l));
  const out = kept.filter((l, i, a) => !(l.trim() === "" && (i === 0 || a[i - 1].trim() === ""))).join("\n").trim();
  return (out ? out + "\n\n" : "") + PNL_NOTICE;
}
