# MBAP AI agents

Six agents for an oil marketing company, built on the **Claude Messages API + tool use** (TypeScript SDK, tool runner).

| Agent | Audience | Job |
|---|---|---|
| `sdr-ae` | external | Qualify inbound/outbound leads, score, book meetings, move to proposal |
| `fuel-desk` | external | 24/7 order intake, status, availability, incident escalation |
| `partners` | external | Station/transporter/supplier tickets, renewal risk |
| `cmo` | internal | Campaign performance, content, market intel (web search) |
| `cfo` | internal | Deal margins, receivables, credit exposure, cash |
| `legal` | internal | Contract review against playbook, regulatory research (draft only) |

## Why Messages API and not Managed Agents / Agent SDK
- The fuel desk and sales agents are **customer-facing and latency-sensitive**; Managed Agents spins a sandbox per session and bills runtime on top of tokens, for capabilities (bash/files/code) these agents don't need.
- Every tool is a **business API call** (CRM, ERP, depot system). They must run inside MBAP's network with MBAP's credentials: easiest when you host the loop.
- Managed Agents is not eligible for zero-data-retention, which matters for contracts and financials.
- The Agent SDK is a coding/filesystem harness: wrong shape.
Revisit Managed Agents later for scheduled back-office jobs (e.g. nightly AR review, weekly marketing report).

## Design
- One `AgentDef` per agent (`src/agents/index.ts`): prompt, tools, model, effort. Company profile + shared safety rules are prepended and **prompt-cached**.
- `route()` uses a small model to pick the agent for an inbound message; external contacts can never reach cmo/cfo/legal (`src/server.ts`).
- **Human gates**: commitments (price/credit/contract/payment) only ever *queue* an approval (`request_approval`); safety incidents call `escalate_to_human` first. Every tool call outcome is audited to `data-out/audit.jsonl`.
- Adaptive thinking, per-agent `effort` (fuel desk `low`, analysts `high`), and the server-side refusal fallback are enabled.
- Model defaults to `claude-opus-5-5`; override per agent, e.g. `MODEL_FUEL_DESK=claude-sonnet-5-5` once you've checked quality/cost on real traffic.

## Run
```bash
cp .env.example .env   # add ANTHROPIC_API_KEY
npm test               # offline smoke test (no API key needed)
npm run chat -- fuel-desk     # or `auto` to use the router
MBAP_API_TOKEN=secret npm run serve   # POST /chat {session, message, external?, agent?}
```

## Status: what's real vs. stubbed
- Real: agent definitions, prompts, tool schemas, routing, approval/escalation/audit flow, API loop.
- **Demo/stub**: `src/data/store.ts` stands in for CRM, ERP, depot system, ticketing. Replace those functions with real integrations; tools don't change.
- **Not yet done**: `src/knowledge/profile.ts` needs the facts from the business-model diagram; channel adapters (WhatsApp/email/web); persistent sessions; the approval UI; evals on real conversations. Live API calls have not been run yet (no key in this environment).
