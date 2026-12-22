import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export const restaurants: any[] = JSON.parse(readFileSync("data/restaurants.json", "utf8"));
export const dishes: any[] = JSON.parse(readFileSync("data/dishes.json", "utf8"));
export const restaurantOf = (dish: any) => restaurants.find((r) => r.id === dish.restaurant_id);
export const openDish = (filter: (d: any) => boolean) => dishes.find((d) => restaurantOf(d).is_open && filter(d))!;

export async function startApp() {
  const { createApp } = await import("../src/server.js");
  const { pool } = await import("../src/db.js");
  const app = await createApp();
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, close: async () => { server.close(); await pool.end(); } };
}

export async function evalToken(base: string, profile: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
  return (await res.json()).token;
}

export type Call = (name: string, args?: Record<string, unknown>) => Promise<{ isError: boolean; data: any }>;

export async function connect(base: string, token: string): Promise<{ call: Call; close: () => Promise<void> }> {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  // Listing the tools first makes the client check every reply against the declared output schema,
  // the same as Claude Desktop or Cursor would.
  await client.listTools();
  const call: Call = async (name, args = {}) => {
    const result: any = await client.callTool({ name, arguments: args });
    const data = result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? "{}");
    return { isError: Boolean(result.isError), data };
  };
  return { call, close: () => client.close() };
}

export async function newUser(base: string, profile: Record<string, unknown>) {
  return connect(base, await evalToken(base, profile));
}
