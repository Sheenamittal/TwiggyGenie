import { existsSync, readFileSync } from "node:fs";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { query } from "./db.js";
import { AppError } from "./errors.js";
import type { User } from "./types.js";
import { bearerFrom, createEvalUser, login, signup, updateProfile, userFromToken } from "./services/auth.js";
import { addToCart, viewCart } from "./services/cart.js";
import { cancelOrder, listOrders, placeOrder, previewOrder, trackOrder, usuals } from "./services/orders.js";
import { getRestaurant } from "./services/catalog.js";
import { getMenu, listRestaurants, searchRestaurants } from "./services/search.js";
import { getHistory, resetConversation, runGenie } from "./agent/genie.js";

declare module "express-serve-static-core" {
  interface Request {
    user?: User;
  }
}

export const apiRouter = Router();

// Small in-memory rate limit for the public auth endpoints.
const hits = new Map<string, { count: number; resetAt: number }>();
function limit(max: number) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt < now) hits.set(key, { count: 1, resetAt: now + 60_000 });
    else if (++entry.count > max) throw new AppError("RATE_LIMITED", "too many requests, try again in a minute", { status: 429 });
    next();
  };
}

async function auth(req: Request, _res: Response, next: NextFunction) {
  req.user = await userFromToken(bearerFrom(req.headers.authorization));
  next();
}

function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) throw new AppError("INVALID_INPUT", result.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  return result.data;
}

const profileShape = {
  name: z.string().optional(),
  diet: z.string().optional(),
  allergens: z.array(z.string()).optional(),
  city: z.string().optional(),
  budget: z.number().optional(),
  address_text: z.string().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
};

// ---- auth and profile ----
apiRouter.post("/auth/signup", limit(30), async (req, res) => {
  const body = parse(z.object({ email: z.string(), password: z.string(), ...profileShape }), req.body);
  const { email, password, ...profile } = body;
  res.status(201).json(await signup(email, password, profile));
});
apiRouter.post("/auth/login", limit(30), async (req, res) => {
  const body = parse(z.object({ email: z.string(), password: z.string() }), req.body);
  res.json(await login(body.email, body.password));
});
// Test hook: makes a fresh user with the given profile and returns a bearer token for /mcp.
apiRouter.post("/eval/token", limit(300), async (req, res) => {
  const body = parse(z.object(profileShape), req.body ?? {});
  const { token } = await createEvalUser(body);
  res.json({ token });
});
apiRouter.get("/profile", auth, (req, res) => void res.json({ user: req.user }));
apiRouter.put("/profile", auth, async (req, res) => {
  res.json({ user: await updateProfile(req.user!, parse(z.object(profileShape), req.body)) });
});

// ---- catalogue ----
const searchSchema = z.object({
  query: z.string().optional(), city: z.string().optional(), cuisine: z.string().optional(), veg_only: z.boolean().optional(),
  min_rating: z.number().optional(), max_price: z.number().optional(), max_eta_minutes: z.number().optional(),
  min_spice: z.number().optional(), max_spice: z.number().optional(), avoid_allergens: z.array(z.string()).optional(),
  include_closed: z.boolean().optional(), sort_by: z.enum(["relevance", "rating", "eta", "price"]).optional(), limit: z.number().optional(),
});
apiRouter.get("/restaurants", auth, (req, res) => void res.json(listRestaurants(req.user!)));
apiRouter.post("/restaurants/search", auth, (req, res) => void res.json(searchRestaurants(req.user!, parse(searchSchema, req.body ?? {}))));
apiRouter.get("/restaurants/:id/menu", auth, (req, res) => void res.json(getMenu(req.user!, String(req.params.id), { veg_only: req.query.veg_only === "true", hide_blocked: req.query.hide_blocked === "true" })));

// ---- cart and orders (same service functions the MCP tools use) ----
apiRouter.get("/cart", auth, async (req, res) => void res.json(await viewCart(req.user!)));
apiRouter.post("/cart/items", auth, async (req, res) => {
  const body = parse(z.object({
    dish_id: z.string(), quantity: z.number().optional(), mode: z.enum(["add", "set"]).optional(),
    replace_cart: z.boolean().optional(), avoid_allergens: z.array(z.string()).optional(), budget_cap: z.number().optional(),
  }), req.body);
  res.json(await addToCart(req.user!, body));
});
apiRouter.post("/orders/preview", auth, async (req, res) => void res.json(await previewOrder(req.user!)));
apiRouter.post("/orders", auth, async (req, res) => {
  const body = parse(z.object({ confirmation_id: z.string(), acknowledge_warnings: z.boolean().optional() }), req.body);
  res.status(201).json(await placeOrder(req.user!, body));
});
apiRouter.get("/orders", auth, async (req, res) => void res.json({ orders: await listOrders(req.user!) }));
apiRouter.get("/orders/:id", auth, async (req, res) => void res.json(await trackOrder(req.user!, String(req.params.id))));
apiRouter.post("/orders/:id/cancel", auth, async (req, res) => void res.json(await cancelOrder(req.user!, String(req.params.id))));

// ---- extras for the web app ----
apiRouter.get("/me/usuals", auth, async (req, res) => void res.json(await usuals(req.user!)));
apiRouter.get("/me/security-events", auth, async (req, res) => {
  const rows = await query("select restaurant_id, kind, snippet, created_at from security_events where user_id = $1 order by created_at desc limit 20", [req.user!.id]);
  res.json({ events: rows.map((r: any) => ({ ...r, restaurant_name: getRestaurant(r.restaurant_id)?.name ?? r.restaurant_id })) });
});

// ---- Genie chat (server sent events) ----
apiRouter.post("/genie/chat", limit(60), auth, async (req, res) => {
  const { message } = parse(z.object({ message: z.string().min(1).max(1000) }), req.body);
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  const send = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);
  try {
    const token = bearerFrom(req.headers.authorization)!;
    await runGenie(req.user!, token, `http://127.0.0.1:${req.socket.localPort}/mcp`, message, send);
  } catch (error) {
    console.error("genie failure", error);
    send({ type: "error", message: error instanceof Error ? error.message : "Genie hit a problem." });
  }
  res.end();
});
apiRouter.get("/genie/history", auth, async (req, res) => void res.json({ messages: await getHistory(req.user!) }));
apiRouter.delete("/genie/conversation", auth, async (req, res) => {
  await resetConversation(req.user!);
  res.json({ ok: true });
});

// Live order tracking: pushes a status event whenever it changes, until delivery.
apiRouter.get("/orders/:id/stream", auth, async (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  let last = "";
  let open = true;
  req.on("close", () => { open = false; });
  while (open) {
    try {
      const order = await trackOrder(req.user!, String(req.params.id));
      if (order.status !== last) { last = order.status; res.write(`data: ${JSON.stringify(order)}\n\n`); }
      if (order.status === "DELIVERED" || order.status === "CANCELLED") break;
    } catch (error) {
      res.write(`data: ${JSON.stringify(error instanceof AppError ? error.toBody() : { error: { code: "INTERNAL_ERROR" } })}\n\n`);
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  res.end();
});

// Latest eval results, shown on the public /#/evals page.
apiRouter.get("/evals/latest", (_req, res) => {
  const file = "evals/results/latest.json";
  if (!existsSync(file)) return void res.status(404).json({ error: { code: "NO_RESULTS", message: "No eval run has been saved yet." } });
  res.type("json").send(readFileSync(file, "utf8"));
});
