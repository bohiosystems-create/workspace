# Setup

## 1. Run it
```bash
npm install && cp .env.example .env     # fill in ANTHROPIC_API_KEY and MBAP_API_TOKEN
set -a; . ./.env; set +a
npm run serve                           # open http://localhost:8787 and sign in with MBAP_API_TOKEN
```
The mic needs `localhost` or HTTPS. Put the server behind HTTPS (Caddy/nginx/Cloudflare) before using it from anywhere else. The process must stay running: the 07:00 reports are sent by its built-in scheduler. If you host it where processes sleep, call `POST /api/cron/reports` (with the bearer token) every 5 minutes from any scheduler instead.

## 2. Microsoft 365 email (Microsoft Graph, app-only)
1. Entra admin center -> App registrations -> New registration (single tenant). Copy **Application (client) ID** and **Directory (tenant) ID**.
2. Certificates & secrets -> New client secret. Copy the **Value** (shown once).
3. API permissions -> Add -> Microsoft Graph -> **Application permissions** -> `Mail.Send` and `Mail.ReadWrite` (the latter lets customer-care read and mark-read replies in the care mailbox) -> **Grant admin consent**.
4. **Restrict the app to one mailbox.** By default `Mail.Send` lets the app send as ANYONE in your tenant. In Exchange Online PowerShell, scope it to the sender mailbox (RBAC for Applications, or the older Application Access Policy):
   ```powershell
   New-ApplicationAccessPolicy -AppId <client-id> -PolicyScopeGroupId accounts@yourcompany.com -AccessRight RestrictAccess -Description "MBAP agents"
   Test-ApplicationAccessPolicy -Identity accounts@yourcompany.com -AppId <client-id>
   ```
   Include BOTH mailboxes in the policy group: the shared sender (`MAIL_SENDER`) and your own mailbox (`OWNER_MAILBOX`), because "email on my behalf" is sent from your mailbox with you BCC'd.
5. Set `OWNER_NAME`, `OWNER_MAILBOX`, `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, `MAIL_SENDER` (use a shared mailbox such as accounts@ so replies reach a human) and `REPORT_TO`.
6. Test: open the control panel -> pick an agent -> Morning report -> **Send report now**.

## 3. Voice (ElevenLabs)
Set `ELEVENLABS_API_KEY` (and optionally `ELEVENLABS_VOICE_ID`). The key stays on the server; the browser only calls `/api/stt` and `/api/tts`. The mic button transcribes with ElevenLabs Speech-to-Text; "Read replies aloud" uses Text-to-Speech (multilingual, so Arabic works).

## 4. Airports
`src/data/airports.json` is built from https://opennav.com/airportcodes/icao (A-Z). Refresh: `npm run airports:refresh`.

## 5. Email on your behalf
Tell the sales agent (or partners / marketing) in Chat: "email the head of flight ops at X about a 15-minute call". Per agent, the header of the Chat tab sets the mode: **send when I ask** (default for sales) or **draft, I approve** (drafts appear in the Drafts tab). Guardrails enforced in code: only you (the signed-in owner) can trigger a send, never a prospect's reply or a web page; MBAP's cost/margin figures are blocked from outgoing mail; cold outreach is capped (`OUTREACH_DAILY_CAP`, default 30/day), limited to one email per recipient per 14 days, carries an opt-out line, and unsubscribed addresses are blocked for every agent.

## 6. Finding prospects with FullEnrich (MCP)
1. `npm run fullenrich:login`, open the printed link, approve. Tokens are saved to `data-out/fullenrich-oauth.json` (mode 600). Alternative: set `FULLENRICH_MCP_TOKEN`.
2. Start the server; the "FullEnrich" chip in the header turns on. Only search/enrich tools are exposed (no bulk exports). Enrichment spends credits: capped per day by `FULLENRICH_DAILY_CAP` (default 25 contacts) and audited.
3. Ask the sales agent: "find 10 charter or mining operators in Kazakhstan and get me contacts". Results land in the Prospects tab.

## 7. Customer care on WhatsApp
1. Meta Business -> WhatsApp Cloud API. Create a **message template** for the feedback request (e.g. "Hi {{1}}, how was your latest fuel uplift with MBAP? Reply with a 0-10 score and any comment.") and get it approved. WhatsApp only allows business-initiated messages as approved templates.
2. Set `WHATSAPP_TOKEN` (permanent system-user token), `WHATSAPP_PHONE_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` (any string you choose), `WHATSAPP_FEEDBACK_TEMPLATE`, `WHATSAPP_TEMPLATE_LANG`.
3. In the app's WhatsApp configuration set the webhook to `https://YOUR-HOST/webhooks/whatsapp` with your verify token, and subscribe to `messages`. Every POST is rejected unless its `X-Hub-Signature-256` matches your app secret.
4. Customers (name, WhatsApp number, contact email) live in `src/data/store.ts` for now: replace with your CRM. Switch outreach on in the **Customer memory** tab. Email replies to feedback requests are picked up from the `MAIL_SENDER` inbox every 30 seconds.
