import { agents, byId } from "./agents/index.js";
import { route, runAgent } from "./core/agent.js";
import type { Session } from "./core/types.js";
import { createInterface } from "node:readline/promises";

// usage: npm run chat -- [agent-id|auto]
const want = process.argv[2] ?? "auto";
const session: Session = { id: `cli-${Date.now()}`, actor: { kind: "internal" }, history: [] };
const rl = createInterface({ input: process.stdin, output: process.stdout });
console.log(`Agents: ${agents.map((a) => a.id).join(", ")} | using: ${want}. Ctrl-C to exit.`);
for (;;) {
  const msg = await rl.question("\nyou> ");
  const agent = want === "auto" ? await route(agents, msg) : byId(want);
  if (!agent) { console.log("unknown agent"); process.exit(1); }
  const r = await runAgent(agent, session, msg);
  console.log(`\n[${r.agent} · ${r.model} · cache_read=${r.usage.cacheRead}]\n${r.text}`);
}
