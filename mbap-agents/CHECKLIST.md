# Setup checklist

## 1. Decide first
- [ ] Payment terms and credit limits per customer type
- [ ] Meaning of "discount 100% / 50% / 50% of EBITDA" (the diagram's numbers do not reconcile)
- [ ] Airports MBAP actually serves
- [ ] Partner and depot operator names, contract terms, SLAs
- [ ] Sanctions and KYC screening rules (NGO, mining, Central Asia)
- [ ] Collections schedule: friendly 1-6 days overdue, firm 7-20, final 21-44, escalation 45+
- [ ] Escalation contacts: duty manager, safety officer, GM, counsel, finance approver
- [ ] Put the answers in `src/knowledge/profile.ts` (OPEN section) and `src/knowledge/pricing.ts`

## 2. Accounts and keys
- [ ] OpenRouter account, API key, and a spend limit set on that key
- [ ] OpenRouter privacy settings checked (the app already asks for providers that do not store prompts)
- [ ] Microsoft 365 admin access (Entra + Exchange Online)
- [ ] ElevenLabs API key
- [ ] FullEnrich account with credits
- [ ] Meta Business account with WhatsApp Cloud API

## 3. Server
- [ ] Linux host, Node 20+, always on, HTTPS in front (needed for the mic and the WhatsApp webhook)
- [ ] `npm install`
- [ ] `cp .env.example .env`, then fill it in as you complete the steps below
- [ ] `MBAP_API_TOKEN` set to a long random string
- [ ] `REPORT_TO`, `OWNER_NAME`, `OWNER_MAILBOX`, `REPORT_TZ` set
- [ ] `npm test` passes
- [ ] `npm run serve` running under a process manager (systemd, pm2)

## 4. Microsoft 365 mail
- [ ] Entra: new app registration, copy tenant ID and client ID
- [ ] New client secret, copy the value (note its expiry date)
- [ ] API permissions, Application: `Mail.Send`, `Mail.ReadWrite` and `Calendars.ReadWrite`, grant admin consent
- [ ] Shared mailbox for `MAIL_SENDER` (for example accounts@)
- [ ] One shared mailbox per agent (sales@, cfo@, care@, legal@, trips@ ...): no licence needed. Set `AGENT_MAILBOXES=sdr-ae=sales@...,cfo=cfo@...`
- [ ] `OWNER_MAILBOX` set: meetings are booked on this calendar
- [ ] Restrict the app to ONLY these mailboxes (sender, every agent mailbox, your own) with one mail-enabled security group:
  ```powershell
  New-ApplicationAccessPolicy -AppId <client-id> -PolicyScopeGroupId <group-with-both-mailboxes> -AccessRight RestrictAccess -Description "MBAP agents"
  Test-ApplicationAccessPolicy -Identity accounts@yourcompany.com -AppId <client-id>
  ```
- [ ] `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, `MAIL_SENDER` set
- [ ] Panel, CFO, Report tab, Send now: the email arrives from cfo@ (the agent's own address)
- [ ] Chat with the CFO: "what is in your inbox?" lists its unread mail; "reply to the first one: ..." replies in the thread (or drafts it, depending on the Email setting)
- [ ] Chat with sales: "book a 30-minute call with test@yourdomain.com next Tuesday at 15:00": the event appears on your calendar with a Teams link and the invitation arrives
- [ ] Try a time you are busy: it refuses and proposes another

## 5. Voice
- [ ] `ELEVENLABS_API_KEY` (and `ELEVENLABS_VOICE_ID` if you want a specific voice)
- [ ] Panel, Chat, Mic: speak, text appears and the agent answers

## 6. FullEnrich
- [ ] `npm run fullenrich:login`, open the link, approve (or set `FULLENRICH_MCP_TOKEN`)
- [ ] Restart the server: header no longer lists FullEnrich as not connected
- [ ] `FULLENRICH_DAILY_CAP` set (default 25 contacts per day)
- [ ] Sales agent: "find 3 cargo operators in Kazakhstan and get me contacts": they appear in Prospects

## 6b. Sales daily scan
- [ ] Sales agent switched on; Prospects tab: set the time (before the daily report), new per day and follow-ups per day
- [ ] "Send emails automatically" left OFF for the first week: every message waits in Drafts
- [ ] Run now once; after a few minutes reopen the tab: market findings with links, new prospects, drafts
- [ ] Open 10 drafts and read them as the prospect would: specific, true, no invented facts, no prices
- [ ] Every market finding link opens and says what the summary says
- [ ] WhatsApp drafts: click "Open WhatsApp", send from your own phone, press "Mark as sent"
- [ ] Reply to one email from a test prospect address: follow-ups for that prospect stop
- [ ] Decide the sanctions screening rule before any prospect gets a quote

## 6a. CFO: P&L, sensitivity, cost cuts
- [ ] Finance tab: add your real expenses (payroll, rent, insurance, travel, marketing, professional fees) with category and recurring (monthly or annual). Remove the demo invoices (see section 8) or the P&L will include them
- [ ] Add your actual partner and depot invoices as `cogs_fuel`, `cogs_logistics`, `cogs_depot` entries: without them COGS is standard cost ($1.120/L) and margins are only approximate
- [ ] Compare the P&L for a month you know (revenue, litres, gross profit) with your accounting: differences mean invoices or expenses are missing
- [ ] P&Ls come only as Excel: open the downloaded workbook for that month, check the Invoices and Ledger sheets against your accounting and the Assumptions sheet (standard cost per litre)
- [ ] Set `PNL_RECIPIENTS` (comma-separated emails) if the CFO may send the workbook to anyone besides you, then ask "email me the P&L for November" and confirm the attachment arrives (email and WhatsApp document delivery are tested only against mocks)
- [ ] Chat with the CFO: "P&L for November against October", "what if we cut our price by 2 cents and lose 5% volume?", "what happens if the partner raises its fee by 1 cent?", "where can we cut costs?": answers come from the tools and show the numbers
- [ ] Give the CFO your volume-response assumption (price elasticity). Default is zero (volume ignores price), which flatters price cuts
- [ ] Decide whether to connect your accounting system (Xero, QuickBooks, Zoho): until then the ledger is only as complete as what is entered

## 6a1. CFO: opex and capex planning
- [ ] Decide the capitalisation threshold (default $2,000) and the capex approval limit (default $10,000): `CAPEX_THRESHOLD_USD`, `CAPEX_APPROVAL_USD`
- [ ] Plan tab: enter your capex (assets bought once and used for years: vehicles, ground equipment, fuel infrastructure, IT equipment, software development, office fit-out) with date, amount and status. Confirm the useful lives match your accounting policy
- [ ] Enter your opening cash in the Plan tab: without it the plan shows only the change in cash
- [ ] Chat with the CFO: "forecast opex for 2027 with two hires in March and a $15,000 campaign in February", "plan next year's cash with 3% monthly volume growth", "what if customers pay in 60 days?": it lists its assumptions and asks for the ones it lacks
- [ ] Check the downside scenario makes sense, and read EBITDA and cash together: a volume fall releases working capital, so cash can look better than profit
- [ ] Save the approved forecast as a budget (Plan tab), then each month ask "budget versus actual year to date" and read the flags and the year-end outlook (rest of budget as planned, or the actual run-rate)
- [ ] Check the opex forecast against your own expectation for three categories. History needs about three months of ledger entries before a likely range appears

## 6a2. IT manager
- [ ] IT costs tab: set a monthly budget, the check time and the weekday for the market scan, tick "Daily cost check", Save
- [ ] Enter the real cost of every unpriced line (hosting, domain, Microsoft licences, ElevenLabs plan, WhatsApp and FullEnrich unit prices, Duffel fees): totals and the P&L exclude what is unpriced
- [ ] Set a spending limit on the OpenRouter key itself as a hard backstop
- [ ] After a week of usage: read the savings list. Treat model swaps as price-only until a test on 20 real tasks passes
- [ ] Scan market now; open three findings' links and check the pricing they quote
- [ ] A budget overrun, a spend spike or a price change on a model in use arrives by email from itmgr@

## 6a4. Marketing: SEO and AI visibility
- [ ] Set `SITE_URL` (your website) and, if the brand has other spellings, `BRAND_NAMES`
- [ ] Marketing tab, "Airports we supply": enter each airport as `ICAO:City` (for example `HKJK:Nairobi, OMDB:Dubai`), save, then "Track their searches". Only these airports get pages and claims
- [ ] Review each airport landing page: answer or replace every `[OWNER TO CONFIRM]` (lead times, payment terms, minimums) before approving; name the page URL with the airport code or city so it is detected as live
- [ ] Search Console: add a Google service account as a user (read only) on your property, then set `GSC_SITE_URL` (for example `sc-domain:yourdomain.com`) and `GOOGLE_SERVICE_ACCOUNT_JSON`. Or paste a "Queries" export in the Marketing tab
- [ ] Set `AI_VISIBILITY_MODELS` to the engines whose answers matter (OpenRouter model ids, comma separated; search-enabled ones such as `perplexity/sonar`), and check the ids against the model catalogue
- [ ] Tell the agent your competitors and the 10 questions a buyer would ask; check none names MBAP. Watch the cost in the IT tab for a week before raising the probe limits
- [ ] Run the first audit and fix what it lists: AI crawlers blocked in robots.txt, missing sitemap, missing structured data are the usual ones
- [ ] Read every draft before approving: the agent cites sources, but you check facts, price and compliance wording; publish yourself and mark it published
- [ ] Search Console, the engines' API answers and the audit are tested only against mocks: confirm the first real run end to end

## 6a2. Quotations and daily prices
- [ ] Quotes tab, template: legal name, address, sales email, signatory name and title, fuel specification, delivery terms, payment terms, taxes statement (all required); registration number, phone, quality documents, cancellation terms optional
- [ ] Set the margins: selling price = cost + target margin (default 0.085 USD/L), floor = cost + minimum margin (default 0.018: confirm it is the real bottom)
- [ ] Clear the fuel and depot suppliers in Procurement (only cleared suppliers are asked for prices or used in the sheet) and give each a contact email; add the contracts you have
- [ ] Optionally set `QUOTE_MAILBOX` (default: the sales agent's mailbox in `AGENT_MAILBOXES`), switch on "Answer quotation requests", and put your WhatsApp in `OWNER_WHATSAPP` to approve with `approve Q-0001`
- [ ] Leave "Send quotes without asking me" off until the Quotes tab shows the drafts are right
- [ ] Set the promised answer time (Quotes tab, minutes) to one you beat every time; it is quoted to the customer in the instant reply
- [ ] Read the code checks and the sales review line on each draft before approving; `MODEL_FAST` / `MODEL_QUOTES` pick the model (fast one by default)
- [ ] Instinct: collect the API key through a secure link (never in chat), set `INSTINCT_API_KEY` and `INSTINCT_MAILBOX`, give Instinct the `/api/v1` base URL and test against the real API once it has a first version
- [ ] Quotes tab, price list: add the clients' operations contacts (and the airports each flies to), set the time, keep "I approve each day's list first" on at the start; check the market figures behind each comparison (the approval message shows the sources) and record competitors' prices you know of
- [ ] Logistics tab: add the refueller, depot and handler contacts per airport; give the agent a mailbox (`logistics=...` in `AGENT_MAILBOXES`); release jobs with `dispatch U-0001`; try one real sale end to end

## 6a3. Procurement
- [ ] Give the Procurement agent its own mailbox (`procurement=...` in `AGENT_MAILBOXES`) and, if you want it on WhatsApp, a line (`procurement=...` in `WHATSAPP_LINES`)
- [ ] Tell it your suppliers in chat ("our fuel partner is X, contact y@x.com, we pay 1.090 per litre until 2027-06-30"): it saves them, you clear them, and record the contracts (only you can)
- [ ] Procurement tab: leave "send without asking me" off for the first weeks and read every draft; set the cadence, the daily cap and the saving that flags an award as high priority
- [ ] Turn on the daily review and press Run now; check what it asked suppliers for and that replies land in its mailbox
- [ ] Clear (or block) the new suppliers it finds: check each against your sanctions and KYC process first
- [ ] Never approve an award without reading the quote and the supplier's terms yourself: the agent has not verified supply quality or payment security
- [ ] Supplier email and web quotes are tested only against mocks: try one real request for quote end to end

## 6b2. Market researcher
- [ ] Market tab: choose the airports to watch (ICAO codes), set the time (before the 07:00 report), tick "Daily market scan", Save
- [ ] Run now; after a few minutes reopen the tab: prices with date, 7-day and 30-day change and a source link
- [ ] Open five source links and confirm each page shows that number, that unit and that date
- [ ] Expect gaps: many airports publish no price and paid services (Platts, Argus) are not readable. The agent says "not found" instead of guessing; check that it does
- [ ] Chat: "what is jet fuel at Nairobi versus Dubai?", "how has Brent moved this month?", "is our list price competitive?": answers come from recorded data and link their sources
- [ ] Alerts: a move above the thresholds (Brent 4%, benchmarks 3%, airports 5%) arrives by email from market@. Adjust the `MARKET_ALERT_*` values if it is too noisy or too quiet
- [ ] If you already pay for a price feed, tell me and I will connect it: that is more reliable than public pages

## 6c. Regulatory watch
- [ ] Prospects tab: set "h regulation watch" (4 means every four hours, 0 turns it off), Save
- [ ] Check regulation now: after a few minutes, Regulation section shows changes with impact, urgency and the opportunity for MBAP
- [ ] Open three source links and confirm each says what the summary says
- [ ] An "immediate" opportunity arrives by email as a regulatory alert; matching drafts are waiting in Drafts
- [ ] Ask Legal to confirm anything before you act on it or quote it to a customer

## 7. WhatsApp
- [ ] Create a feedback-request message template in Meta and wait for approval
- [ ] `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_FEEDBACK_TEMPLATE`, `WHATSAPP_TEMPLATE_LANG` set
- [ ] Meta webhook URL `https://YOUR-HOST/webhooks/whatsapp`, your verify token, subscribe to `messages`
- [ ] Message the business number from your phone: Customer Care answers

## 7b. One WhatsApp chat per agent
- [ ] Meta allows a limited number of business numbers per account (check the current limit; business verification raises it). Register one number per agent you want in WhatsApp
- [ ] Give each number a clear display name (for example "MBAP CFO") and wait for Meta's approval
- [ ] `WHATSAPP_LINES` maps each agent id to its number's phone_number_id; `OWNER_WHATSAPP` lists your own number(s) (empty = nobody can use private agents)
- [ ] All numbers use the same webhook URL
- [ ] From your phone: message the CFO number, then the sales number: separate chats, separate answers
- [ ] From another phone: message the CFO number: no reply at all (private agents ignore strangers)
- [ ] Send a voice note to an agent (needs ElevenLabs): it answers the transcribed text

## 7c. Travel assistant
- [ ] Duffel account; create a TEST access token first and put it in `DUFFEL_TOKEN`
- [ ] Chat with the Travel Assistant: give it your passport name, date of birth, title, gender, email and phone; tell it your preferences
- [ ] Ask for a round trip to a city: it returns real options. Booking is OFF: it says so
- [ ] `PA_VAULT_KEY` set (16+ characters). Passports: on the server run `npm run travel:passport`. Never type a passport number into a chat
- [ ] In test mode set `PA_BOOKINGS=1`, ask it to book: it shows a summary and "CONFIRM 1234"; reply with exactly that. A reply like "yes" must NOT book
- [ ] Check the limits: `PA_CURRENCY`, `PA_MAX_BOOKING`, `PA_DAILY_CAP`
- [ ] Live money: Duffel live access, a funded Duffel balance, then a `duffel_live_` token. Book one cheap trip yourself first

## 8. Replace demo data (`src/data/store.ts`)
- [ ] Customers: name, billing email, contact email, WhatsApp number, language
- [ ] Invoices and receivables
- [ ] CRM leads, depot stock, partners, orders
- [ ] Remove the demo customers

## 9. First-week trial
- [ ] Every agent: Report tab, Send now, read the result, adjust the format by telling the agent
- [ ] Sales email mode set to draft; approve the first 10 emails by hand
- [ ] CFO: issue one invoice to yourself and run a chase on it
- [ ] Customer care outreach on, cap 3 per day, one channel
- [ ] Read `data-out/audit.jsonl` after each test

## 10. Go live
- [ ] Switch off agents you do not want
- [ ] Set the daily report time for each agent you keep
- [ ] Sales email mode to send, once the drafts look right
- [ ] Raise the care outreach cap
- [ ] Back up `data-out/` daily (memory, prospects, settings, audit)

## 11. Ongoing
- [ ] Rotate the Microsoft client secret before it expires
- [ ] `npm run airports:refresh` twice a year
- [ ] Review the Drafts tab, Prospects, unsubscribes and the audit log weekly
