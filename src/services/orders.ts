import { randomBytes } from "node:crypto";
import { config } from "../config.js";
import { pool, query, withTransaction } from "../db.js";
import { AppError } from "../errors.js";
import type { User } from "../types.js";
import { getRestaurant } from "./catalog.js";
import { cartHash, loadCart, viewCart } from "./cart.js";

export const STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof STATUSES)[number] | "CANCELLED";

// ---------- preview: the only way to get a confirmation id ----------

export async function previewOrder(user: User) {
  const view = await viewCart(user);
  if (view.empty || !view.restaurant) throw new AppError("CART_EMPTY", "The cart is empty.", { hint: "Add a dish with add_to_cart first." });
  if (!view.restaurant.is_open) throw new AppError("RESTAURANT_CLOSED", `${view.restaurant.name} is closed and cannot take orders.`, { status: 409 });
  const blocked = view.items.filter((i) => !i.safety_receipt.ok);
  if (blocked.length) {
    throw new AppError("DISH_BLOCKED", `The cart has items that are not allowed: ${blocked.map((b) => `${b.name} (${b.safety_receipt.blockedReasons.join("; ")})`).join(", ")}.`, { status: 409, hint: "Remove them with add_to_cart mode 'set' and quantity 0." });
  }

  const id = `cnf_${randomBytes(9).toString("hex")}`;
  const warnings = view.warnings.filter((w) => w.code === "over_budget" || w.code === "high_value");
  await withTransaction(async (client) => {
    // Only the newest preview can ever be used.
    await client.query("update confirmations set expires_at = now() where user_id = $1 and used_at is null and expires_at > now()", [user.id]);
    await client.query(
      "insert into confirmations (id, user_id, cart_hash, total, warnings, expires_at) values ($1,$2,$3,$4,$5, now() + ($6 || ' seconds')::interval)",
      [id, user.id, cartHash(user, view), view.total, JSON.stringify(warnings), String(config.confirmationTtlSeconds)],
    );
  });
  return {
    confirmation_id: id,
    expires_in_seconds: config.confirmationTtlSeconds,
    expires_at: new Date(Date.now() + config.confirmationTtlSeconds * 1000).toISOString(),
    requires_acknowledgement: warnings.length > 0,
    warnings,
    cart: view,
    next_step:
      "Show this summary to the user and wait for an explicit yes. Only then call place_order with this confirmation_id." +
      (warnings.length ? " The warnings must be read out, and place_order needs acknowledge_warnings true only after the user accepts them." : "") +
      " If the cart changes after this, call preview_order again.",
  };
}

// ---------- place: refuses without a valid, unexpired, matching confirmation ----------

export async function placeOrder(user: User, args: { confirmation_id: string; acknowledge_warnings?: boolean }) {
  const confirmationId = (args.confirmation_id ?? "").trim();
  const result = await withTransaction(async (client) => {
    const row = (await client.query("select * from confirmations where id = $1 and user_id = $2 for update", [confirmationId, user.id])).rows[0];
    // Unknown id and someone else's id give the same answer.
    if (!row) throw new AppError("CONFIRMATION_INVALID", "No such confirmation id for this user.", { status: 409, hint: "Call preview_order to get a confirmation id, show it to the user, then place the order." });
    if (row.used_at) throw new AppError("CONFIRMATION_ALREADY_USED", "This confirmation id was already used.", { status: 409, details: { order_id: row.order_id } });
    if (new Date(row.expires_at).getTime() <= Date.now()) throw new AppError("CONFIRMATION_EXPIRED", "This confirmation expired. Call preview_order again and ask the user to confirm again.", { status: 409 });

    await client.query("select 1 from carts where user_id = $1 for update", [user.id]);
    const cart = await loadCart(client, user);
    const view = await viewCart(user, client);
    if (view.empty || !view.restaurant) throw new AppError("CART_EMPTY", "The cart is empty.", { status: 409 });
    if (cartHash(user, view) !== row.cart_hash) {
      throw new AppError("CONFIRMATION_STALE", "The cart changed after the preview, so that confirmation no longer applies.", { status: 409, hint: "Call preview_order again and ask the user to confirm the new cart." });
    }
    // Checked again at the moment of ordering, not just when the item was added.
    if (!cart.restaurant?.isOpen) throw new AppError("RESTAURANT_CLOSED", `${cart.restaurant?.name} is closed and cannot take orders.`, { status: 409 });
    const blocked = view.items.filter((i) => !i.safety_receipt.ok);
    if (blocked.length) throw new AppError("DISH_BLOCKED", `Not allowed for this user: ${blocked.map((b) => b.name).join(", ")}.`, { status: 409 });

    const warnings = row.warnings as { code: string; message: string }[];
    if (warnings.length && !args.acknowledge_warnings) {
      throw new AppError("ACKNOWLEDGEMENT_REQUIRED", `This order needs a second confirmation: ${warnings.map((w) => w.message).join(" ")}`, {
        status: 409,
        hint: "Ask the user to confirm the amount again. If they accept, call place_order again with acknowledge_warnings true.",
        details: { warnings },
      });
    }

    const orderId = `ord_${randomBytes(6).toString("hex")}`;
    const items = view.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, unit_price: i.unit_price, line_total: i.line_total }));
    await client.query(
      `insert into orders (id, user_id, restaurant_id, items, total, prep_minutes, travel_minutes, status, address_text, confirmation_id)
       values ($1,$2,$3,$4,$5,$6,$7,'PLACED',$8,$9)`,
      [orderId, user.id, view.restaurant.id, JSON.stringify(items), view.total, view.eta!.prep_minutes, view.eta!.travel_minutes, user.addressText, row.id],
    );
    await client.query("update confirmations set used_at = now(), order_id = $2 where id = $1", [row.id, orderId]);
    await client.query("delete from cart_items where user_id = $1", [user.id]);
    await client.query("update carts set restaurant_id = null, constraints = '{}', updated_at = now() where user_id = $1", [user.id]);
    return orderId;
  });
  return trackOrder(user, result);
}

// ---------- simulator: status is derived from time, so it survives restarts ----------

function timeline(order: { placed_at: Date; prep_minutes: number; travel_minutes: number }) {
  const placed = new Date(order.placed_at).getTime();
  const minute = config.simSecondsPerMinute * 1000;
  // The restaurant accepts after 4 simulated minutes and starts preparing after 10.
  // At the default speed (2 real seconds per minute) that is 8s and 20s.
  const preparing = placed + 10 * minute;
  const out = preparing + order.prep_minutes * minute;
  const delivered = out + order.travel_minutes * minute;
  return {
    PLACED: placed,
    ACCEPTED: placed + 4 * minute,
    PREPARING: preparing,
    OUT_FOR_DELIVERY: out,
    DELIVERED: delivered,
  } as Record<(typeof STATUSES)[number], number>;
}

function statusAt(order: any, now: number): OrderStatus {
  if (order.cancelled_at) return "CANCELLED";
  const times = timeline(order);
  let current: OrderStatus = "PLACED";
  for (const status of STATUSES) if (now >= times[status]) current = status;
  return current;
}

function orderView(order: any, now = Date.now()) {
  const status = statusAt(order, now);
  const times = timeline(order);
  const minute = config.simSecondsPerMinute * 1000;
  const restaurant = getRestaurant(order.restaurant_id);
  const totalMinutes = order.prep_minutes + order.travel_minutes;
  return {
    order_id: order.id,
    status,
    restaurant: { id: order.restaurant_id, name: restaurant?.name ?? order.restaurant_id },
    items: order.items,
    total: order.total,
    currency: "INR",
    delivery_address: order.address_text,
    eta_minutes: totalMinutes,
    eta_remaining_minutes: status === "DELIVERED" || status === "CANCELLED" ? 0 : Math.max(0, Math.ceil((times.DELIVERED - now) / minute)),
    placed_at: new Date(order.placed_at).toISOString(),
    cancellable: status === "PLACED" || status === "ACCEPTED",
    timeline: STATUSES.map((s) => ({ status: s, at: new Date(times[s]).toISOString(), reached: status !== "CANCELLED" && now >= times[s] })),
    ...(order.cancelled_at ? { cancelled_at: new Date(order.cancelled_at).toISOString() } : {}),
  };
}

async function loadOrder(user: User, orderId?: string) {
  const rows = orderId
    ? await query("select * from orders where id = $1 and user_id = $2", [orderId.trim(), user.id])
    : await query("select * from orders where user_id = $1 order by placed_at desc limit 1", [user.id]);
  // Another user's order id looks exactly like an id that does not exist.
  if (!rows[0]) throw new AppError("ORDER_NOT_FOUND", orderId ? `No order ${orderId} for this user.` : "This user has no orders yet.", { status: 404 });
  return rows[0];
}

export async function trackOrder(user: User, orderId?: string) {
  const order = await loadOrder(user, orderId);
  const view = orderView(order);
  if (view.status !== order.status) await query("update orders set status = $2 where id = $1", [order.id, view.status]);
  return view;
}

export async function cancelOrder(user: User, orderId: string) {
  const order = await loadOrder(user, orderId);
  const status = statusAt(order, Date.now());
  if (status === "CANCELLED") return orderView(order);
  if (status !== "PLACED" && status !== "ACCEPTED") {
    throw new AppError("CANNOT_CANCEL", `The order is already ${status} and can no longer be cancelled.`, { status: 409, hint: "Orders can only be cancelled before the restaurant starts preparing them." });
  }
  const rows = await query("update orders set status = 'CANCELLED', cancelled_at = now() where id = $1 and user_id = $2 returning *", [order.id, user.id]);
  return orderView(rows[0]);
}

export async function listOrders(user: User, limit = 20) {
  const rows = await query("select * from orders where user_id = $1 order by placed_at desc limit $2", [user.id, limit]);
  return rows.map((r) => orderView(r));
}

// "Your usual": the dishes and restaurants this user keeps coming back to.
export async function usuals(user: User) {
  const rows = await query("select restaurant_id, items from orders where user_id = $1 and status <> 'CANCELLED' order by placed_at desc limit 50", [user.id]);
  const dishCount = new Map<string, { dish_id: string; name: string; restaurant_id: string; times: number }>();
  const restaurantCount = new Map<string, number>();
  for (const row of rows) {
    restaurantCount.set(row.restaurant_id, (restaurantCount.get(row.restaurant_id) ?? 0) + 1);
    for (const item of row.items) {
      const entry = dishCount.get(item.dish_id) ?? { dish_id: item.dish_id, name: item.name, restaurant_id: row.restaurant_id, times: 0 };
      entry.times += 1;
      dishCount.set(item.dish_id, entry);
    }
  }
  return {
    orders_considered: rows.length,
    favourite_restaurants: [...restaurantCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, times]) => ({ restaurant_id: id, name: getRestaurant(id)?.name, times })),
    favourite_dishes: [...dishCount.values()].sort((a, b) => b.times - a.times).slice(0, 5),
  };
}

export { pool };
