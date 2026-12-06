import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentId, Session } from "./types.js";

/** Who is running the current agent call. Tools read this so SECURITY decisions are made by code, not by the model. */
export const runCtx = new AsyncLocalStorage<{ session: Session; agentId: AgentId; /** the exact text of the message being answered, as typed by the sender */ userMessage?: string; /** set by code when a tool put text written by an outsider into this turn: changes are refused until the next message */ tainted?: string }>();
export const ctx = () => runCtx.getStore();

/** True when the person talking is a customer/prospect (WhatsApp, email, public API), not the signed-in owner or a scheduled job. */
export const isExternal = () => ctx()?.session.actor.kind === "external";
export const NOT_FOR_CUSTOMERS = "REFUSED: not available in customer conversations.";
