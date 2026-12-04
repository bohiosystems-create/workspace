import type { BetaRunnableTool } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";

export type AgentId = "sdr-ae" | "fuel-desk" | "partners" | "cmo" | "cfo" | "legal" | "customer-care" | "travel-pa" | "market-researcher" | "it-manager" | "procurement" | "marketing" | "logistics";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AgentDef {
  id: AgentId;
  name: string;
  /** One line used by the router to decide who handles an inbound message. */
  routing: string;
  model: string;
  effort: Effort;
  /** Agent-specific instructions. Company profile + shared rules are prepended automatically. */
  instructions: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools: BetaRunnableTool<any>[];
  /** Enable Anthropic-hosted web search (market intel, competitor prices, regulation updates). */
  webSearch?: boolean;
  /** Max web searches per run (default 5). The daily scan needs more. */
  webSearchUses?: number;
  /** Customer-facing agents get a shorter reply budget and a handoff-first posture. */
  customerFacing: boolean;
}

export interface Session {
  /** Stable id of the conversation / thread (WhatsApp number, email thread, ticket id...). */
  id: string;
  /** external = a customer/prospect; internal = the authenticated owner; system = a scheduled job. */
  actor: { kind: "external" | "internal" | "system"; name?: string; contactId?: string };
  history: { role: "user" | "assistant"; content: string }[];
}
