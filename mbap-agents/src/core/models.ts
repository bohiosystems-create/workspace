/**
 * LLM provider. Default: OpenRouter (one key, hundreds of models, per-request fallbacks).
 * LLM_PROVIDER=anthropic keeps the direct Anthropic Messages API path.
 * OpenRouter model ids look like "anthropic/claude-opus-5.5" (check https://openrouter.ai/models); Anthropic ids like "claude-opus-5-5".
 */
export type Provider = "openrouter" | "anthropic";
export const provider = (): Provider => (process.env.LLM_PROVIDER === "anthropic" ? "anthropic" : "openrouter");
/**
 * RULE: on OpenRouter the Auto Router ALWAYS chooses the model, for every call. No setting (MODEL_*, EXTRACT_MODELS, OR_FALLBACKS) can pin one.
 * The model OpenRouter actually used and its real charge are recorded (Token spend). Enforced again where requests leave (openrouter.ts, phoneAgent.ts).
 */
export const AUTO_MODEL = "openrouter/auto";
/** The model to send: always the Auto Router on OpenRouter; `direct` is used only on the direct Anthropic API. */
export const routed = (direct: string): string => (provider() === "openrouter" ? AUTO_MODEL : direct);
export const DEFAULT_MODEL = () => routed("claude-opus-5-5");
/** The fastest model: used where a customer is waiting (quotation intake and review). The safety is in code, not in the model. */
export const FAST_MODEL = () => routed(process.env.MODEL_FAST ?? "claude-haiku-5-5");
export const ROUTER_MODEL = () => routed(process.env.MODEL_ROUTER ?? "claude-haiku-5-5");
export const llmConfigured = () => (provider() === "anthropic" ? !!process.env.ANTHROPIC_API_KEY : !!process.env.OPENROUTER_API_KEY);
