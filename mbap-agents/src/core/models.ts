/**
 * LLM provider. Default: OpenRouter (one key, hundreds of models, per-request fallbacks).
 * LLM_PROVIDER=anthropic keeps the direct Anthropic Messages API path.
 * OpenRouter model ids look like "anthropic/claude-opus-5.5" (check https://openrouter.ai/models); Anthropic ids like "claude-opus-5-5".
 */
export type Provider = "openrouter" | "anthropic";
export const provider = (): Provider => (process.env.LLM_PROVIDER === "anthropic" ? "anthropic" : "openrouter");
/**
 * On OpenRouter every job uses its Auto Router by default: OpenRouter picks the model it finds best for each call, and the model it actually used and
 * its real charge are recorded (Token spend). A MODEL_* variable still pins one job to one model; OR_AUTO=0 goes back to the fixed models below.
 */
export const AUTO_MODEL = "openrouter/auto";
const auto = () => provider() === "openrouter" && process.env.OR_AUTO !== "0";
export const DEFAULT_MODEL = () => (provider() === "anthropic" ? "claude-opus-5-5" : auto() ? AUTO_MODEL : "anthropic/claude-opus-5.5");
/** The fastest model: used where a customer is waiting (quotation intake and review). The safety is in code, not in the model. */
export const FAST_MODEL = () => process.env.MODEL_FAST ?? (provider() === "anthropic" ? "claude-haiku-5-5" : auto() ? AUTO_MODEL : "anthropic/claude-haiku-5.5");
export const ROUTER_MODEL = () => process.env.MODEL_ROUTER ?? (provider() === "anthropic" ? "claude-haiku-5-5" : auto() ? AUTO_MODEL : "anthropic/claude-haiku-5.5");
export const llmConfigured = () => (provider() === "anthropic" ? !!process.env.ANTHROPIC_API_KEY : !!process.env.OPENROUTER_API_KEY);
