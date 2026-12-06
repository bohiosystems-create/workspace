/**
 * Exact money arithmetic. Prices per litre are held to at most 4 decimals and litres are whole numbers, so every total is
 * computed in integers (ten-thousandths of a dollar times litres) and rounded half-up to the cent once, in one place.
 * Never multiply a float price by litres and call toFixed: 1.145 is stored as 1.14499999..., and toFixed(2) then rounds the wrong way.
 */
export const GAL_L = 3.785411784; // one US gallon in litres (exact by definition)
const SCALE = 10_000; // ten-thousandths of a dollar per litre
/** The price as an integer number of ten-thousandths: 1.143 -> 11430. Rejects more than 4 decimals instead of silently rounding. */
export function priceUnits(usdPerL: number): number {
  const u = Math.round(usdPerL * SCALE);
  if (!Number.isFinite(usdPerL) || Math.abs(u / SCALE - usdPerL) > 1e-9) throw new Error(`price ${usdPerL} has more than 4 decimals`);
  return u;
}
/** price x litres, rounded half-up to the cent, as a number with at most 2 decimals. */
export function lineTotalUsd(usdPerL: number, litres: number): number {
  if (!Number.isInteger(litres) || litres < 0) throw new Error(`litres must be a whole number, got ${litres}`);
  const tenThousandths = priceUnits(usdPerL) * litres; // exact integer up to 2^53 (> 900 billion USD)
  if (!Number.isSafeInteger(tenThousandths)) throw new Error("amount too large");
  const cents = Math.floor((tenThousandths + 50) / 100); // half-up: 1.145 -> 1.15
  return cents / 100;
}
/** US gallons to whole litres, rounded half-up. */
export const litresFromUsg = (usg: number): number => Math.floor(usg * GAL_L + 0.5);
/** Whole litres to US gallons for display, 1 decimal. */
export const usgFromLitres = (litres: number): number => Math.round((litres / GAL_L) * 10) / 10;
/** Cent-exact sum of amounts that each have at most 2 decimals. */
export const sumUsd = (xs: number[]): number => xs.reduce((a, x) => a + Math.round(x * 100), 0) / 100;
