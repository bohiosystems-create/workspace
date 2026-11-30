# MBAP AI agents

Six agents for MBAP, a Dubai-based, AI-operated jet fuel marketing business (supply partner -> airport depot -> charter/cargo/NGO/mining operators). Unit economics from the business-model diagram live in `src/knowledge/pricing.ts`. Built, built on the **Claude Messages API + tool use** (TypeScript SDK, tool runner).

| Agent | Audience | Job |
|---|---|---|
| `sdr-ae` | external | Qualify inbound/outbound leads, score, book meetings, move to proposal |
| `fuel-desk` | external | 24/7 order intake, status, availability, incident escalation |
| `partners` | external | Station/transporter/supplier tickets, renewal risk |
| `cmo` | internal | Campaign performance, content, market intel (web search) |
| `cfo` | internal | **Owns invoicing, collections and payment-chasing emails**; deal margins, credit exposure, cash |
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

## CFO: invoicing & collections
`create_invoice` (price-validated, drafts only) -> `issue_invoice` (emails the billing contact) -> daily `get_overdue_invoices` -> `send_collection_email`.
Chasing schedule (`src/core/dunning.ts`, **assumed defaults, CFO to confirm**): friendly 1-6 days overdue, firm 7-20, final 21-44, escalation 45+. Enforced in code, not just the prompt:
- the model can't skip stages, can't email twice within 5 days, and can't pick the recipient (always the billing contact on file);
- amounts and due dates in every email are appended by code, so they can't be misstated;
- `escalation` (supply hold, formal demand, legal) is never sent: it queues a human approval;
- disputes (`flag_dispute`) and payment promises (`log_payment_promise`) pause chasing.
Emails go to `data-out/outbox.jsonl` until a real provider is wired into `src/core/mail.ts`.

## Pricing guardrails (from the diagram)
Buy cost $1.120/L flat; list $1.205. Never at or below cost; below the contract-year average sell price (Y1 1.139 / Y2 1.166 / Y3 1.165) needs approval. Enforced by `price_check` and by invoice creation.

## Open questions for the owner
1. The diagram's "discount 100% / 50% / 50% of EBITDA" doesn't reconcile with its own numbers: list minus buy cost is $0.085/L, but Y1 discount vs list is $0.066 (~78%), and Y2/Y3 ~$0.04 (~46-47%). Y1 keep $0.018 vs sell minus cost $0.019 is a rounding gap. Which is the rule?
2. Payment terms, credit limits, KYC/sanctions screening (NGO, mining), airports served, partner/depot identities.
3. Confirm the dunning schedule and cooldown above.

## Status: what's real vs. stubbed
- Real: agent prompts, tool schemas, routing, approval/escalation/audit flow, price and dunning rules, API loop. Offline smoke test covers the rules.
- **Demo/stub**: `src/data/store.ts` (CRM, ERP, invoices, depot/supplier data) and `src/core/mail.ts` (outbox file). Replace with real integrations; tools don't change.
- **Not yet done**: channel adapters, inbound-email handling (customer replies to a dunning email are not routed to the CFO yet; external senders can't reach it by design), bank reconciliation (agents cannot mark invoices paid), persistent sessions, approval UI, evals. Live API calls have not been run (no key in this environment).
