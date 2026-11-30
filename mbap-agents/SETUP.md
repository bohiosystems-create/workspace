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
3. API permissions -> Add -> Microsoft Graph -> **Application permissions** -> `Mail.Send` -> **Grant admin consent**.
4. **Restrict the app to one mailbox.** By default `Mail.Send` lets the app send as ANYONE in your tenant. In Exchange Online PowerShell, scope it to the sender mailbox (RBAC for Applications, or the older Application Access Policy):
   ```powershell
   New-ApplicationAccessPolicy -AppId <client-id> -PolicyScopeGroupId accounts@yourcompany.com -AccessRight RestrictAccess -Description "MBAP agents"
   Test-ApplicationAccessPolicy -Identity accounts@yourcompany.com -AppId <client-id>
   ```
5. Set `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, `MAIL_SENDER` (use a shared mailbox such as accounts@ so replies reach a human) and `REPORT_TO`.
6. Test: open the control panel -> pick an agent -> Morning report -> **Send report now**.

## 3. Voice (ElevenLabs)
Set `ELEVENLABS_API_KEY` (and optionally `ELEVENLABS_VOICE_ID`). The key stays on the server; the browser only calls `/api/stt` and `/api/tts`. The mic button transcribes with ElevenLabs Speech-to-Text; "Read replies aloud" uses Text-to-Speech (multilingual, so Arabic works).

## 4. Airports
`src/data/airports.json` is built from https://opennav.com/airportcodes/icao (A-Z). Refresh: `npm run airports:refresh`.
