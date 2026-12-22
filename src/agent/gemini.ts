import { config } from "../config.js";

export type Part = {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { name: string; args: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string };
};
export type Content = { role: "user" | "model"; parts: Part[] };
export type ToolDeclaration = { name: string; description: string; parametersJsonSchema: unknown };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type Usage = { promptTokens: number; outputTokens: number };

// Streams one model response. Calls onText for every text piece as it arrives
// and returns the full list of parts (text merged, function calls kept in order).
export let lastModelUsed = "";

// A model that just failed is skipped for a while, so one overloaded model does not slow every call.
const coolingUntil = new Map<string, number>(); // key: "<key index>|<model>"
const combos = () => config.geminiModels.flatMap((model) => config.geminiApiKeys.map((apiKey, index) => ({ model, apiKey, id: `${index}|${model}` })));

function thinkingFor(model: string) {
  // Gemini 3 models take a level, older ones a token budget. Low keeps replies fast.
  return model.includes("gemini-3") ? { thinkingLevel: "low" } : { thinkingBudget: 256 };
}

// Streams one model response. Calls onText for every text piece as it arrives
// and returns the full list of parts (text merged, function calls kept in order).
// Overloaded or unavailable models are skipped in favour of the next one in the list.
export async function streamModel(
  system: string,
  contents: Content[],
  tools: ToolDeclaration[],
  onText: (delta: string) => void,
  options: { allowTools: boolean },
): Promise<{ parts: Part[]; usage: Usage; model: string }> {
  let lastError = "";
  for (let round = 0; round < 3; round++) {
    const ready = combos().filter((c) => (coolingUntil.get(c.id) ?? 0) < Date.now());
    if (!ready.length) {
      const soonest = Math.min(...combos().map((c) => coolingUntil.get(c.id) ?? 0)) - Date.now();
      if (soonest > 90_000) throw new Error("The AI model's usage limit is used up for now. Please try again later.");
      await sleep(Math.max(soonest, 500));
      continue;
    }
    for (const { model, apiKey, id } of ready) {
      const body = {
        systemInstruction: { parts: [{ text: system }] },
        contents,
        ...(options.allowTools && tools.length ? { tools: [{ functionDeclarations: tools }] } : {}),
        generationConfig: { temperature: 0.2, thinkingConfig: thinkingFor(model) },
      };
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`;
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": apiKey }, body: JSON.stringify(body) });
      if (!res.ok || !res.body) {
        const text = await res.text();
        lastError = `${model}: ${res.status} ${text.slice(0, 160)}`;
        if ([404, 429, 500, 503].includes(res.status)) {
          // Skip a failing model for a while. A spent daily quota says how long until it resets.
          const hinted = Number(text.match(/"retryDelay":\s*"(\d+(?:\.\d+)?)s"/)?.[1]);
          const wait = res.status === 404 ? 3_600_000 : res.status === 429 ? Math.min((Number.isFinite(hinted) ? hinted : 60) * 1000, 6 * 3_600_000) : 120_000;
          coolingUntil.set(id, Date.now() + wait);
          continue; // try the next model
        }
        throw new Error(`Model error ${lastError}`);
      }

      const parts: Part[] = [];
      const usage: Usage = { promptTokens: 0, outputTokens: 0 };
      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line.startsWith("data:")) continue;
          const json = JSON.parse(line.slice(5));
          usage.promptTokens = json.usageMetadata?.promptTokenCount ?? usage.promptTokens;
          usage.outputTokens = (json.usageMetadata?.candidatesTokenCount ?? 0) + (json.usageMetadata?.thoughtsTokenCount ?? 0) || usage.outputTokens;
          for (const part of json.candidates?.[0]?.content?.parts ?? []) {
            if (part.thought) continue;
            if (part.text !== undefined) {
              onText(part.text);
              const last = parts[parts.length - 1];
              if (last && last.text !== undefined && !last.functionCall) last.text += part.text;
              else parts.push({ text: part.text, ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}) });
            } else if (part.functionCall) {
              parts.push({ functionCall: part.functionCall, ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}) });
            }
          }
        }
      }
      lastModelUsed = model;
      return { parts, usage, model };
    }
    await sleep(1500 * (round + 1));
  }
  throw new Error(`The AI model is busy right now. Please try again in a moment. (${lastError})`);
}
