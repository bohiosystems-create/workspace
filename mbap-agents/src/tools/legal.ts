import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

/** Standing playbook the legal agent must check contracts against. Counsel owns and edits this. */
export const PLAYBOOK = [
  { clause: "payment_terms", standard: "Max 30 days from invoice; late interest allowed", redFlag: "> 60 days or no late-payment remedy" },
  { clause: "liability", standard: "Capped at fees paid in prior 12 months; no consequential loss", redFlag: "Unlimited liability or consequential loss included" },
  { clause: "product_quality", standard: "Spec per agreed standard; claims within 48h of delivery with samples", redFlag: "Open-ended quality warranty or no claim window" },
  { clause: "force_majeure", standard: "Includes supply disruption, regulatory price changes, port/terminal closure", redFlag: "Missing or one-sided" },
  { clause: "termination", standard: "30-day notice for convenience; immediate for breach/insolvency", redFlag: "No exit for MBAP" },
  { clause: "governing_law", standard: "Home-jurisdiction law and forum (TODO counsel: confirm)", redFlag: "Foreign law/forum without approval" },
  { clause: "fuel_quality", standard: "Jet A-1 to the agreed international spec with certificate of quality per batch; back-to-back warranty from partner/depot", redFlag: "MBAP warrants quality without back-to-back recourse to partner/depot" },
  { clause: "price_mechanism", standard: "Price per litre fixed or formula against a named benchmark with clear adjustment dates", redFlag: "Price fixed while MBAP buy cost can move, or unclear benchmark" },
  { clause: "sanctions_kyc", standard: "Customer warrants sanctions compliance and end-use; MBAP may suspend supply", redFlag: "No sanctions/KYC rights, esp. NGO and mining customers" },
  { clause: "hse", standard: "Customer/partner complies with HSE & civil-defence requirements at sites", redFlag: "MBAP bears site safety liability" },
  { clause: "exclusivity", standard: "None, or limited term with volume commitments both sides", redFlag: "One-way exclusivity binding MBAP" },
];

export const playbookLookup = betaZodTool({
  name: "legal_playbook",
  description: "Return MBAP's standard position and red flags for contract clauses. Use to review any agreement.",
  inputSchema: z.object({ clause: z.string().optional().describe("Filter, e.g. 'liability'; omit for all") }),
  run: async ({ clause }) => JSON.stringify(clause ? PLAYBOOK.filter((p) => p.clause.includes(clause.toLowerCase())) : PLAYBOOK),
});
