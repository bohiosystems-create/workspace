import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { escalations, nextId } from "../data/store.js";
import { audit } from "../core/audit.js";
import { requestApproval } from "../core/approval.js";

export const escalateToHuman = betaZodTool({
  name: "escalate_to_human",
  description: "Hand the conversation to an on-duty human. Use for safety incidents (critical), angry customers, anything outside your authority, or when you lack the data to answer.",
  inputSchema: z.object({
    priority: z.enum(["critical", "high", "normal"]),
    reason: z.string().describe("What happened and what the human must do"),
    contact: z.string().optional().describe("Phone/email/name of the person to call back"),
  }),
  run: async (i) => {
    const id = nextId("ESC", escalations.length);
    escalations.push({ id, ...i });
    audit({ type: "escalation", id, ...i });
    return `Escalated as ${id} (${i.priority}). A human on duty has been notified.`;
  },
});

export const requestHumanApproval = betaZodTool({
  name: "request_approval",
  description: "Ask a manager to approve a consequential action (non-standard price, credit extension, contract commitment, payment). The action is NOT executed until a human confirms.",
  inputSchema: z.object({
    action: z.string().describe("Short name, e.g. 'credit_extension', 'price_override', 'sign_contract'"),
    details: z.string().describe("Everything the approver needs: who, how much, why"),
  }),
  run: async (i) => requestApproval(i.action, i.details),
});
