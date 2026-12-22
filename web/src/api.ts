export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
export const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"];

export function loadToken(): string {
  try { return localStorage.getItem("twiggy_token") ?? ""; } catch { return ""; }
}
export function saveToken(token: string) {
  try { token ? localStorage.setItem("twiggy_token", token) : localStorage.removeItem("twiggy_token"); } catch { /* storage can be unavailable */ }
}

export async function api<T = any>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `Request failed (${res.status})`);
  return body;
}

// Reads a server-sent-event stream from a fetch response.
async function readEvents(res: Response, onEvent: (event: any) => void) {
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error?.message ?? `Request failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index: number;
    while ((index = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const line = chunk.split("\n").find((l) => l.startsWith("data:"));
      if (line) onEvent(JSON.parse(line.slice(5)));
    }
  }
}

export async function streamChat(token: string, message: string, onEvent: (event: any) => void) {
  const res = await fetch("/api/genie/chat", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ message }) });
  await readEvents(res, onEvent);
}

export async function streamOrder(token: string, orderId: string, onEvent: (event: any) => void, signal: AbortSignal) {
  const res = await fetch(`/api/orders/${orderId}/stream`, { headers: { authorization: `Bearer ${token}` }, signal });
  await readEvents(res, onEvent);
}
