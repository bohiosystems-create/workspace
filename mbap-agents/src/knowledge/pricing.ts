/** Source of truth for deal economics, from the "m.b.a.p. jet fuel partner model" diagram. USD per litre.
 *  IATA Africa benchmark: week ending 20 Nov 2026. Sell prices are AVERAGE yearly prices. */
export const PRICING = {
  currency: "USD",
  refineryBenchmark: 1.019,
  partner: { fuel: 1.019, logisticsFee: 0.071, price: 1.090 }, // MBAP pays partner
  depotIntoPlane: 0.030, // MBAP pays airport depot + into-plane
  buyCost: 1.120, // 1.090 + 0.030, flat every year
  listPrice: 1.205,
  schedule: {
    Y1: { sellAvg: 1.139, keep: 0.018, discountOfEbitda: 1.0 },
    Y2: { sellAvg: 1.166, keep: 0.046, discountOfEbitda: 0.5 },
    Y3: { sellAvg: 1.165, keep: 0.045, discountOfEbitda: 0.5 },
  },
} as const;
export type ContractYear = keyof typeof PRICING.schedule;
