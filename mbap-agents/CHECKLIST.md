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
- [ ] API permissions, Application: `Mail.Send` and `Mail.ReadWrite`, grant admin consent
- [ ] Shared mailbox for `MAIL_SENDER` (for example accounts@)
- [ ] Restrict the app to the sender mailbox and your own mailbox:
  ```powershell
  New-ApplicationAccessPolicy -AppId <client-id> -PolicyScopeGroupId <group-with-both-mailboxes> -AccessRight RestrictAccess -Description "MBAP agents"
  Test-ApplicationAccessPolicy -Identity accounts@yourcompany.com -AppId <client-id>
  ```
- [ ] `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, `MAIL_SENDER` set
- [ ] Panel, CFO, Report tab, Send now: the email arrives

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
