import "dotenv/config";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export const config = {
  port: num("PORT", 3000),
  databaseUrl: process.env.DATABASE_URL ?? "",
  // One key, or several separated by commas. Each Google project has its own quota, so extra keys add capacity.
  geminiApiKeys: (process.env.GEMINI_API_KEYS ?? process.env.GEMINI_API_KEY ?? "").split(",").map((k) => k.trim()).filter(Boolean),
  // Tried in order. If one is overloaded or unavailable, the next one is used.
  geminiModels: (process.env.GEMINI_MODELS ?? "gemini-3.5-flash,gemini-3-flash-preview,gemini-3.5-flash-lite,gemini-3.1-flash-lite").split(",").map((m) => m.trim()).filter(Boolean),
  // How long a preview_order confirmation id stays valid.
  confirmationTtlSeconds: num("CONFIRMATION_TTL_SECONDS", 600),
  // Orders above this need a second, explicit acknowledgement.
  highValueThreshold: num("HIGH_VALUE_THRESHOLD", 2000),
  // Order simulator speed: real seconds per simulated minute.
  simSecondsPerMinute: num("SIM_SECONDS_PER_MINUTE", 2),
  // Average city speed used for travel time: minutes per km.
  minutesPerKm: num("MINUTES_PER_KM", 3),
  maxQuantityPerLine: 20,
};
