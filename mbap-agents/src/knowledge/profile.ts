/**
 * MBAP company profile — injected into EVERY agent's system prompt (and cached).
 *
 * TODO(owner): replace the bracketed placeholders with the facts from the business-model
 * diagram: segments, products, depots/stations, pricing basis, credit terms, partner types,
 * regulators, escalation contacts. Until then agents are instructed NOT to guess them.
 */
export const companyProfile = `# About MBAP
MBAP is an oil marketing company: it buys, stores, distributes and sells fuels and related products.

## Business model (from the model diagram) — fill in
- Customer segments: [e.g. fleet / industrial / commercial / retail stations / government]
- Products: [e.g. diesel, gasoline 91/95, jet, lubricants, bitumen]
- Supply chain: [sources -> terminals/depots -> trucks -> customer sites / partner stations]
- Revenue model: [margin per litre, supply contracts, station network fees, services]
- Pricing basis: [regulated / formula + margin / spot]
- Credit & payment terms: [standard days, limits, who approves]
- Partner types: [station operators, transporters, suppliers, distributors]
- Regulators & key licences: [e.g. national fuel regulator, civil defence, customs]
- Escalation contacts: [on-duty duty manager, safety officer, GM, legal counsel, CFO]

If a fact above is still in [brackets], it is UNKNOWN: say so and hand off, never guess.`;
