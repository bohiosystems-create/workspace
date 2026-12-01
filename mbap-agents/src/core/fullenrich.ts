import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { mcpTool } from "@anthropic-ai/sdk/helpers/beta/mcp";
import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { recordUsage } from "./usage.js";
import type { AgentDef } from "./types.js";

/**
 * FullEnrich over MCP (https://mcp.fullenrich.com/mcp). MBAP runs the MCP client in-process, so every call goes through code:
 *  - only an allowlist of tools is exposed (no bulk CSV exports),
 *  - credit-spending tools are capped per day (FULLENRICH_DAILY_CAP, default 25 contacts) and audited.
 * Auth: one-time browser login (`npm run fullenrich:login`), tokens stored in data-out/fullenrich-oauth.json; or set FULLENRICH_MCP_TOKEN.
 */
export const FULLENRICH_URL = () => process.env.FULLENRICH_MCP_URL ?? "https://mcp.fullenrich.com/mcp";
const ALLOWED = new Set(["search_companies", "search_people", "list_industries", "list_seniorities", "list_functions_subfunctions", "get_credits", "enrich_search_contact", "enrich_bulk", "get_enrichment_results", "search_contact_by_email"]);
const SPENDS_CREDITS = new Set(["enrich_search_contact", "enrich_bulk"]);
const DAILY_CAP = () => Number(process.env.FULLENRICH_DAILY_CAP ?? 25);

interface OAuthFile { clientInformation?: unknown; tokens?: unknown; codeVerifier?: string }
export const OAUTH_REDIRECT = "http://localhost:3334/callback";

export function oauthProvider(onRedirect: (u: URL) => void = () => {}): OAuthClientProvider {
  const file = () => loadJson<OAuthFile>("fullenrich-oauth", {});
  const patch = (p: OAuthFile) => saveJson("fullenrich-oauth", { ...file(), ...p }, 0o600);
  return {
    get redirectUrl() { return OAUTH_REDIRECT; },
    get clientMetadata() { return { client_name: "MBAP agents", redirect_uris: [OAUTH_REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }; },
    clientInformation: () => file().clientInformation as never,
    saveClientInformation: (i) => patch({ clientInformation: i }),
    tokens: () => file().tokens as never,
    saveTokens: (t) => patch({ tokens: t }),
    redirectToAuthorization: (u) => onRedirect(u),
    saveCodeVerifier: (v) => patch({ codeVerifier: v }),
    codeVerifier: () => file().codeVerifier ?? "",
  };
}

export function makeTransport(onRedirect?: (u: URL) => void) {
  const token = process.env.FULLENRICH_MCP_TOKEN;
  return new StreamableHTTPClientTransport(new URL(FULLENRICH_URL()), token ? { requestInit: { headers: { authorization: `Bearer ${token}` } } } : { authProvider: oauthProvider(onRedirect) });
}

export const fullenrichStatus = { connected: false, error: "not attempted", tools: [] as string[] };

function usageToday() { const d = new Date().toISOString().slice(0, 10); const u = loadJson<{ date: string; count: number }>("fullenrich-usage", { date: d, count: 0 }); return u.date === d ? u : { date: d, count: 0 }; }
const countContacts = (input: Record<string, unknown>) => Math.max(1, ...Object.values(input).filter(Array.isArray).map((a) => (a as unknown[]).length));

export async function attachFullEnrich(agents: AgentDef[], forAgents = ["sdr-ae"], transport: Transport = makeTransport()) {
  try {
    const client = new Client({ name: "mbap-agents", version: "0.1.0" }, { capabilities: {} });
    await client.connect(transport);
    const { tools } = await client.listTools();
    const wrapped = tools.filter((t) => ALLOWED.has(t.name)).map((t) => {
      const base = mcpTool(t as never, client as never);
      const run = base.run.bind(base);
      return {
        ...base, name: `fullenrich_${t.name}`,
        run: async (input: Record<string, unknown>) => {
          if (SPENDS_CREDITS.has(t.name)) {
            const n = countContacts(input), u = usageToday();
            if (u.count + n > DAILY_CAP()) return `REFUSED: daily enrichment cap (${DAILY_CAP()} contacts) would be exceeded (${u.count} used today). Ask the owner to raise FULLENRICH_DAILY_CAP or wait until tomorrow.`;
            saveJson("fullenrich-usage", { date: u.date, count: u.count + n });
            audit({ type: "fullenrich_spend", tool: t.name, contacts: n }); recordUsage({ type: "fullenrich_contacts", agent: "sdr-ae", qty: n });
          } else audit({ type: "fullenrich_call", tool: t.name });
          return run(input as never);
        },
      };
    });
    for (const a of agents) if (forAgents.includes(a.id)) a.tools.push(...(wrapped as never[]));
    Object.assign(fullenrichStatus, { connected: true, error: "", tools: wrapped.map((w) => w.name) });
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    Object.assign(fullenrichStatus, { connected: false, error: /unauthor|401/i.test(msg) ? "Not signed in to FullEnrich: run `npm run fullenrich:login`" : msg.slice(0, 200) });
    console.warn("FullEnrich MCP unavailable:", fullenrichStatus.error);
  }
}
