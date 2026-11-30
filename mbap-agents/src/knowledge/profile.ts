import { PRICING as P } from "./pricing.js";

/** Company profile injected into EVERY agent's system prompt (and prompt-cached).
 *  Facts come from the business-model diagram; items under OPEN are not in it and must not be guessed. */
export const companyProfile = `# About MBAP (m.b.a.p.)
MBAP is a Dubai-based, AI-agent-operated jet fuel marketing business. It does not own refineries, depots or aircraft: it sits between a supply partner and aircraft operators and keeps a thin per-litre margin.

## How the model works (all prices USD per litre)
- Supply chain (fuel flow): Refinery -> Partner -> Airport depot + into-plane -> Operators.
- Refinery reference: IATA Africa jet benchmark $${P.refineryBenchmark.toFixed(3)}/L (week ending 20 Nov 2026).
- Partner supplies fuel and logistics: fuel $${P.partner.fuel.toFixed(3)} + logistics/fee $${P.partner.logisticsFee.toFixed(3)} = $${P.partner.price.toFixed(3)}/L paid by MBAP.
- Airport depot + into-plane (fuels the aircraft): $${P.depotIntoPlane.toFixed(3)}/L paid by MBAP.
- MBAP's buy cost: $${P.buyCost.toFixed(3)}/L, the same every year. MBAP list price: $${P.listPrice.toFixed(3)}/L.
- Customers (operators): charter, cargo, NGOs, mining. They pay MBAP; MBAP pays the partner and the depot.
- Average sell price / MBAP keeps per litre: Y1 $${P.schedule.Y1.sellAvg}/$${P.schedule.Y1.keep}; Y2 $${P.schedule.Y2.sellAvg}/$${P.schedule.Y2.keep}; Y3 $${P.schedule.Y3.sellAvg}/$${P.schedule.Y3.keep}.
- Discount from list is funded from EBITDA: 100% / 50% / 50% of EBITDA in Y1 / Y2 / Y3.

## Pricing rules (agents must follow; the owner can change them in src/knowledge/pricing.ts)
- Never offer a price at or below the buy cost ($${P.buyCost.toFixed(3)}/L).
- Use the price_check tool for every quote or margin question. Never do price arithmetic yourself.
- Anything priced below the contract-year average sell price needs request_approval first.
- Quote in USD per litre; state the contract year and volume the price applies to.

## OPEN (not in the diagram: say "unknown" and hand off, never guess)
- Which airports MBAP actually serves (the airport directory is reference data only: it lists airports, not MBAP's coverage), Jet A-1 spec and certificate-of-quality process, minimum order, delivery lead times.
- Credit terms, payment security, KYC/sanctions screening rules (especially NGOs and mining), contract templates.
- Who the partner and depot operator are, their contract terms and SLAs, regulators and licences.
- The exact meaning of the "Discount 100/50/50 of EBITDA" rule and the contract-year start dates.
- Escalation contacts (duty manager, safety officer, GM, counsel, finance approver).`;
