# MBAP AI agents

Six agents for MBAP, a Dubai-based, AI-operated jet fuel marketing business (supply partner -> airport depot -> charter/cargo/NGO/mining operators). Unit economics from the business-model diagram live in `src/knowledge/pricing.ts`. Built, built on the **Claude Messages API + tool use** (TypeScript SDK, tool runner).

| Agent | Audience | Job |
|---|---|---|
| `sdr-ae` | external | Finds new clients in Africa & Central Asia (web research + FullEnrich MCP contacts), keeps a persistent prospect list, emails on your behalf when you ask, qualifies and books meetings |
| `fuel-desk` | external | 24/7 order intake, status, availability, incident escalation |
| `partners` | external | Station/transporter/supplier tickets, renewal risk |
| `customer-care` | external | Asks customers for feedback by WhatsApp/email, analyses replies, keeps a persistent memory per customer, weekly-style insights |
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

## Control panel, morning reports, voice
`npm run serve` serves a control panel (see CHECKLIST.md):
- **Pick your agents**: switch any agent on/off; off agents can't be chatted with or routed to, and send no report.
- **Morning report**: each agent emails you daily (default 07:00 Asia/Dubai, per-agent time) from its own read-only tools. Reports can't send customer email, create orders or queue approvals.
- **Change the format in plain language**: tell the agent "shorter, overdue first, in Arabic" by typing or by voice; it rewrites its own format instructions (kept with undo). You can also edit the text in the panel, or press "Send report now".
- **Voice**: mic button -> ElevenLabs speech-to-text -> agent; optional spoken replies via ElevenLabs text-to-speech.
- **Email**: Microsoft 365 via Graph (`src/core/mail.ts`), outbox file when not configured. Report emails are HTML rendered from escaped Markdown.
- **Airports**: 7,706 airports (ICAO/IATA/name, from OpenNav) via `lookup_airport`; fuel requests require a valid airport code.

## Sales prospecting, email on your behalf, customer care
- **Prospecting**: `web_search` + `lookup_airport` (by ICAO prefix) + FullEnrich over MCP (`src/core/fullenrich.ts`, in-process client so credit caps and audit are enforced in code) -> `save_prospect` (`data-out/prospects.json`).
- **Email on your behalf**: `send_email`, only when you (the authenticated owner) instruct the agent; per-agent mode "send when I ask" or "draft, I approve"; daily cap, per-recipient cooldown, opt-out footer, suppression list, cost/margin leak block (`src/core/outreach.ts`).
- **Customer care**: outreach job + inbound WhatsApp/email replies; every reply is analysed into a structured `record_feedback` (sentiment, themes, issues, rating) and a maintained per-customer profile in `data-out/care-memory.json`; customers can only ever read or write their own record (enforced in code).

## Sales daily scan (SDR)
Every morning (Prospects tab: time, new per day, follow-ups per day; off by default) the sales agent runs three phases with separate toolsets (`src/core/sdrJobs.ts`):
1. **Research**: web search for new airports, jet-fuel market news, operator news and new operators in Africa and Central Asia; findings saved with source links (`market-intel.json`).
2. **Discovery**: FullEnrich search for new companies and decision-makers (credit cap enforced); saved as prospects.
3. **Outreach**: personalised first messages and the day's follow-ups (follow-up 1 after 4 days, follow-up 2 nine days later, then stop) by email and WhatsApp, anchored to a market item only when it is genuinely relevant.
The phases are isolated on purpose: the phase that reads untrusted web pages has no messaging tools, and the phase that queues messages has no web access. Recipients can only be contacts saved on a prospect. Emails wait in Drafts unless "Send emails automatically" is on. WhatsApp to prospects is never sent by API (Meta requires prior opt-in and approved templates): it is a draft with a click-to-chat link you send from your own phone. A reply or an opt-out from a prospect stops all follow-ups immediately.
Customer-facing agents (WhatsApp, public API) cannot read prospects, CRM leads, other customers' orders, partner accounts, stock levels or MBAP's cost and margin: enforced in code per tool.

## Outlook, calendar, travel, WhatsApp lines
- **Own mailbox per agent** (`AGENT_MAILBOXES`): each agent reads its own inbox (`read_inbox`, `read_email`), replies in thread to the sender (`reply_to_email`), and sends from its own address (`send_email`). Invoices and chasing come from the CFO's mailbox, feedback requests from Customer Care, reports from the reporting agent. Email text is untrusted: reading it never changes what an agent may do, and sending, replying and booking work only when the signed-in owner asks (not a scheduled job, not an email). Reports can read the inbox, never send.
- **Calendar** (`book_meeting`, `list_calendar`, `calendar_free_busy`): events are booked on the OWNER's calendar after a free/busy check, with a Teams link and invitations. A prospect asking for a meeting creates an approval request instead of an event.
- **Travel Assistant** (`src/travel`, Duffel): searches real flights and hotels, plans from your saved preferences, books from a prepaid Duffel balance (no card numbers). Booking is off by default (`PA_BOOKINGS=1`), limited per booking and per day, and needs two steps: it prepares a summary and a one-time code, and only YOUR message containing `CONFIRM <code>` completes it (the model can't, even if a web page tells it to). Prices are re-checked right before paying. Passport numbers are never typed into chat: they go into an AES-256-GCM encrypted vault with `npm run travel:passport` and are added to bookings by code. No daily email: chat only.
- **WhatsApp line per agent** (`WHATSAPP_LINES`, `OWNER_WHATSAPP`): each agent is its own chat with its own number, like a separate colleague. The owner talks to any agent with full powers (text or voice notes); private agents (CMO, CFO, Legal, Travel) ignore everyone else; customer-facing agents treat strangers as customers with restricted tools.
- **Control panel**: "Hide menu" collapses the agent list to give the chat the full width (an agent picker stays at the top); the choice is remembered.

## CFO: P&L, sensitivity, cost cuts

**P&Ls are issued only as Excel.** `generate_pnl` builds an `.xlsx` (`src/core/pnlExcel.ts`, sheets P&L, Monthly, Invoices, Ledger, Assumptions, Notes) where every P&L figure is a live formula over the Invoices and Ledger sheets, so it can be audited and the standard-cost rates changed in the file. COGS is decided month by month: actual purchase entries where the month has any, otherwise standard cost on that month's litres. There is no text version: the panel offers a download button, `send_pnl_excel` emails the file (owner by default, others only if listed in `PNL_RECIPIENTS`, owner BCC'd), the CFO's morning report attaches the month-to-date file, and on WhatsApp the file arrives as a document. A guard (`src/core/pnlGuard.ts`) removes P&L-looking lines from agent replies, reports and outgoing emails as a backstop; it is a heuristic, the structural protection is that no tool returns P&L lines. Tests: `tests/pnl_excel.ts` (recalculated independently with LibreOffice).
`src/core/ledger.ts` computes everything in code, in USD: **P&L** for any month, quarter, YTD or last 12 months, against the prior equal period (revenue and litres from issued invoices, COGS from recorded purchase invoices or else standard cost, opex from the expense ledger plus the measured cost of the agents), with data-quality notes. **Sensitivity**: monthly EBITDA and net-after-financing for changes in sell price, buy cost (partner or depot fee), volume, credit days and operating cost, a price x buy-cost grid, break-even price and volume, and an elasticity assumption you can set. **Cost analysis**: categories, growth versus the prior period, cost per litre, vendors, recurring commitments, automatic flags; **cost-cut impact**: exact EBITDA effect, cents per litre and payback of any proposed cut. The CFO reasons from these numbers and suggests cuts, the owner decides. Invoices now persist across restarts. The ledger is entered in the Finance tab or by telling the CFO. This is management reporting, not a replacement for your accountant or a connection to your accounting system.

### Opex and capex planning (CFO)
`src/core/planning.ts`, all arithmetic in code. **Opex forecast** (monthly, by category, up to 36 months): committed recurring contracts from the ledger + run-rate of non-recurring spend over the last six complete months + planned additions you specify (a hire, a campaign, a new tool) + inflation on run-rate; agents and infrastructure use the measured cost; compared with the trailing 12 months, with a likely range once there is history. **Capex register**: items with category, amount, date, useful life, salvage and status; anything below the capitalisation threshold is refused as an operating expense; items at or above the approval limit need the owner's approval; straight-line depreciation from the month after purchase, net book value, and cash timing. **Integrated plan**: litres, revenue, COGS, gross profit, opex, EBITDA, depreciation, EBIT, financing cost, tax, capex, working capital, free cash flow and cash by month, with up to six scenarios compared side by side (volume and growth, sell and buy prices, credit and payable days, inflation, extra costs, capex delay or scale). **Budgets**: save a forecast as a versioned budget; budget versus actual with over-budget flags and two year-end outlooks. Working capital is modelled explicitly: a volume fall releases cash, growth and slower payers absorb it, so profit and cash can move in opposite directions and both are shown. The CFO must state its assumptions and ask for the ones it lacks (opening cash, growth, planned hires and projects); budgets and the register are owner-only.

## IT manager
Tracks what it costs to run the agents (`src/core/itcosts.ts`): every model call is logged with the provider's own reported cost (OpenRouter returns real cost per request, including web searches), plus metered services (WhatsApp messages, ElevenLabs, FullEnrich) and an inventory of fixed subscriptions. Anything without a price is listed as unpriced, never guessed, and the same numbers feed the P&L. Daily (code only, no model cost) it refreshes the live OpenRouter model catalogue, diffs prices, and emails the owner about budget overruns, spend spikes and price changes on models in use, once each. It computes savings findings with estimated USD per month and how to verify them: cheaper models that meet the same hard requirements (price only: quality must be tested), weak prompt caching, search-heavy agents, idle or unpriced subscriptions, renewals, concentration. Weekly it researches the market for cheaper or better tools, models, gateways, voice, messaging and hosting, recording findings with source links and noting privacy and migration risks. It advises only: it cannot change settings, models or subscriptions. Note: for multi-step calls the provider reports token counts for the last step only, so cost (exact) is the source of truth, not tokens.

## Marketing: SEO, AI-engine visibility, content
`src/core/marketing.ts`, `src/tools/marketing.ts`, `src/core/marketingJobs.ts`. The CMO sets strategy; this agent measures, writes and recommends. Everything measurable is measured in code, and the agent interprets it:
- **Search (SEO):** rankings come from Search Console (a service account, `GSC_SITE_URL` + `GOOGLE_SERVICE_ACCOUNT_JSON`) or from a pasted "Queries" export in the Marketing tab. Code computes each query's average position and its 7 and 30 day change, queries in striking distance (positions 8-20), top-10 queries with weak click-through, and tracked queries with no data.
- **AI engines:** buyer questions (that never name MBAP) are put to the engines in `AI_VISIBILITY_MODELS` through OpenRouter every few days; code reads each answer for MBAP and tracked competitors, and for the domains cited. It reports how often each engine names MBAP, the change, share of voice, the sources the engines cite most (placement targets) and the questions where MBAP is absent. These are API answers, not the consumer apps, and they vary run to run: watch the trend. Cost is capped (per run and 60 calls a day) and logged for the IT manager.
- **Site audit:** robots.txt (are AI crawlers allowed?), sitemap, llms.txt, structured data, and per page title, description, h1, canonical, noindex, alt text, length. Only `SITE_URL`'s own host is ever fetched; redirects off-host are refused.
- **Content and campaigns:** blog posts, LinkedIn/X posts, newsletters, FAQs and landing pages are saved as drafts with code-run SEO checks (title and meta length, keyword placement, headings, question headings for answer engines, internal links, sources). Campaign recommendations carry audience, message, budget, KPI and rationale.
- **Airports (demand capture):** the owner lists the airports MBAP supplies (ICAO code plus the city buyers search for, e.g. `HKJK:Nairobi`) in the Marketing tab. For each, code tracks the searches a buyer types (`jet a1 fuel <city>`, `<IATA> jet fuel supplier`, `<ICAO> aviation fuel`, `private jet fuel <city>`, `fuel prices <city> airport`) and two neutral AI-engine questions, and reports per airport: page or no page, best ranking, clicks, whether AI engines name MBAP. The agent writes one landing page per airport (own weekly limit), only for listed airports; any fact about the service it was not given must be written `[OWNER TO CONFIRM: ...]`, and the owner cannot approve the page until each is replaced. Content that implies supply at an unlisted airport is flagged. A page counts as live when a sitemap URL contains the airport's code, city or name.
- **Guardrails in code:** the agent never publishes, posts, sends or spends. The owner approves content and campaigns in the Marketing tab and marks content published after posting it. Text that mentions MBAP's costs or margins or contains P&L lines is refused; absolute claims (cheapest, guaranteed, #1) are flagged in content and refused in campaigns; at most 3 new drafts a week and 12 open recommendations; only the owner can approve, import data or decide; customers and the unattended job cannot.
Tests: `tests/marketing.ts`.

## Procurement
`src/core/procurement.ts`, `src/tools/procurement.ts`, `src/core/procurementJobs.ts`. The Procurement agent's job is that MBAP pays the best market price for fuel, depot/into-plane and logistics. It keeps suppliers, contracts (what we pay now, USD per litre), quotes (normalised to USD per litre from USD/L, gal, bbl or MT, range-checked), negotiations and a decision queue. `price_gaps` compares what we pay with the best live quote and sizes the yearly saving on the last 90 days of invoiced litres, in code. A daily unattended review (off until enabled in the Procurement tab) reads supplier replies in the agent's mailbox, records quotes, challenges incumbents (default every 30 days), requests quotes from cleared suppliers (every 60 days), chases, and recommends awards; once a week it searches the web for new suppliers.

The agent cannot commit MBAP or reach strangers; the code enforces it, not the prompt:
- **New suppliers are prospects** and are never written to until you clear them (sanctions, KYC and reputation are your call). Only you can clear, block, or change a cleared supplier's address.
- **No commitments:** accepting, awarding, ordering and signing are refused in supplier messages. A better quote becomes a decision for you (`recommend_award`); only your approval records the new price, and only after it can the agent send an acceptance (once per approval).
- **Nothing confidential leaves:** MBAP's costs, margins, the negotiation target and other suppliers' names are blocked in outgoing messages.
- **Human gates created by code:** an incumbent asking for a higher price, contracts ending within 90 days with nothing under negotiation, awards above the savings threshold (high priority, emailed at once), new suppliers, quotes in other currencies.
- **Limits:** one challenge and one quote request per supplier per period, 3 days between chasers, 10 messages a day. Messages wait for your approval in the Procurement tab unless you switch on sending automatically (cleared suppliers only).
- Customers, prospects and the unattended job cannot change statuses or contracts or record your decisions.
Tests: `tests/procurement.ts`.

## Market researcher
A daily scan (Market tab, off by default) records fuel prices at the watched airports, industry benchmarks (IATA Jet Fuel Price Monitor by region, regulator-published prices) and commodities (Brent, WTI, ULSD/gasoil, jet crack spread, FX), each with source link, unit, currency and the date the price applies to (`market-data.json`). The model finds and records numbers; CODE does everything else: it rejects implausible values (wrong unit or currency), flags jumps above 40% for re-checking, converts units exactly, computes 7/30/90-day changes only over windows the data really covers, compares MBAP's buy cost and list price with the market, and detects big moves. Moves above the thresholds are emailed to the owner immediately from the researcher's own mailbox; a daily brief follows with the report. The scan reads the open web in a separate phase with no email, calendar or CRM tools. Other agents (CFO, sales, marketing, partners) can read the trends but not write them; customers never see them. It emails anyone else only when asked. Limits: public pages only (paid price services are not readable), and many airports publish no price.

## Regulatory waves
The sales agent watches oil & gas and aviation-fuel regulation worldwide (import/export and licensing, liberalisation, taxes and subsidies, price caps, sanctions, stock obligations, airport fuel concessions, fuel specs, SAF and carbon rules, operator licensing). A dedicated watch runs every N hours (Prospects tab, default 4) and records each real change with jurisdiction, effective date, impact and urgency for MBAP, who is affected and a concrete opportunity or threat. Anything urgent and credible is emailed to you straight away, and outreach drafts anchored to the wave are queued for the prospects it affects (still subject to your approval and the daily caps). Low-confidence rumours never trigger alerts. The agent is told it is not giving legal advice, and the alert says to have the Legal agent confirm.

## Model provider
All agents call models through **OpenRouter** (`src/core/openrouter.ts`): our own tool loop over its chat-completions API, so every tool's security rules and audit work for any model. Requests ask OpenRouter for providers that do not store prompts (`data_collection: deny`) and that support every parameter sent; `OR_ZDR=1` restricts to zero-data-retention endpoints; `OR_FALLBACKS` lists fallback models. Web search is OpenRouter's `openrouter:web_search` server tool (beta), so it works with any model. Default model: `anthropic/claude-opus-5.5` (router: `anthropic/claude-haiku-5.5`). Override per agent (`MODEL_<AGENT>`) or per SDR phase (`MODEL_SDR_RESEARCH|DISCOVERY|OUTREACH|REGWATCH`). `LLM_PROVIDER=anthropic` switches back to the direct Anthropic API.
Catalogue prices per million tokens (input/output), read from OpenRouter on 2026-12-01: Claude Opus 5.5 $4/$20, Sonnet 5.5 $2/$10, Haiku 5.5 $0.10/$0.50, Gemini 4 Hydrogen $1.50/$7.50, DeepSeek V4.1 Flash $0.05/$0.57. The daily scan is very roughly 0.75M input and 0.1M output tokens (an estimate, plus web-search fees): about $5 a day on Opus 5.5. Compare models on your own prospects before changing defaults.

## CFO: invoicing & collections
`create_invoice` (price-validated, drafts only) -> `issue_invoice` (emails the billing contact) -> daily `get_overdue_invoices` -> `send_collection_email`.
Chasing schedule (`src/core/dunning.ts`, **assumed defaults, CFO to confirm**): friendly 1-6 days overdue, firm 7-20, final 21-44, escalation 45+. Enforced in code, not just the prompt:
- the model can't skip stages, can't email twice within 5 days, and can't pick the recipient (always the billing contact on file);
- amounts and due dates in every email are appended by code, so they can't be misstated;
- `escalation` (supply hold, formal demand, legal) is never sent: it queues a human approval;
- disputes (`flag_dispute`) and payment promises (`log_payment_promise`) pause chasing.
Emails go through Microsoft 365 once configured (CHECKLIST.md), else to `data-out/outbox.jsonl`.

## Pricing guardrails (from the diagram)
Buy cost $1.120/L flat; list $1.205. Never at or below cost; below the contract-year average sell price (Y1 1.139 / Y2 1.166 / Y3 1.165) needs approval. Enforced by `price_check` and by invoice creation.

## Open questions for the owner
1. The diagram's "discount 100% / 50% / 50% of EBITDA" doesn't reconcile with its own numbers: list minus buy cost is $0.085/L, but Y1 discount vs list is $0.066 (~78%), and Y2/Y3 ~$0.04 (~46-47%). Y1 keep $0.018 vs sell minus cost $0.019 is a rounding gap. Which is the rule?
2. Payment terms, credit limits, KYC/sanctions screening (NGO, mining), airports served, partner/depot identities.
3. Confirm the dunning schedule and cooldown above.

## Status: what's real vs. stubbed
- Real: agent prompts, tool schemas, routing, approval/escalation/audit flow, price and dunning rules, API loop. Offline smoke test covers the rules.
- **Demo/stub**: `src/data/store.ts` (CRM, ERP, invoices, depot/supplier data). Replace with real integrations; tools don't change.
- **Not verified live**: the FullEnrich OAuth login and tool names (mock MCP server only), WhatsApp Cloud API calls, Graph inbox reading, Microsoft Graph and ElevenLabs calls (tested only against mocks here), the Claude calls, and the morning-report run. First run: use "Send report now" per agent.
- **Not yet done**: channel adapters, inbound-email handling (customer replies to a dunning email are not routed to the CFO yet; external senders can't reach it by design), bank reconciliation (agents cannot mark invoices paid), persistent sessions, approval UI, evals. Live API calls have not been run (no key in this environment).
