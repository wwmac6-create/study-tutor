export const MODEL = "claude-opus-5-5";

// If a safety classifier declines, the API retries on a fallback model in the same call.
export const FALLBACK_OPTIONS = {
  betas: ["server-side-fallback-2026-07-01"],
  fallbacks: "default",
};

// Claude Opus 5.5 list prices, USD per million tokens. Used only for the cost estimate in the UI and logs.
// Cache writes are priced at 1.25x input (5-minute cache). Turns served by a fallback model are billed
// at that model's rates, so the estimate can be slightly off for those.
export const PRICES = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
