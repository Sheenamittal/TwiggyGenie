import "dotenv/config";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export const config = {
  port: num("PORT", 3000),
  databaseUrl: process.env.DATABASE_URL ?? "",
  geminiApiKey: process.env.GEMINI_API_KEY ?? "",
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-2.5-flash",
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
