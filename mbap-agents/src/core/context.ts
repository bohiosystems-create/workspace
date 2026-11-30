import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentId, Session } from "./types.js";

/** Who is running the current agent call. Tools read this so SECURITY decisions are made by code, not by the model. */
export const runCtx = new AsyncLocalStorage<{ session: Session; agentId: AgentId }>();
export const ctx = () => runCtx.getStore();
