import { createHash } from "node:crypto";
import type pg from "pg";
import { config } from "../config.js";
import { pool, query, withTransaction } from "../db.js";
import { distanceKm, travelMinutes } from "../domain/geo.js";
import { canonicalAllergens, checkDish } from "../domain/rules.js";
import { AppError } from "../errors.js";
import type { Dish, Restaurant, User } from "../types.js";
import { allRestaurants, getDish, getRestaurant, menuOf } from "./catalog.js";

export type CartConstraints = { avoid_allergens?: string[]; budget_cap?: number };
type Executor = Pick<pg.Pool | pg.PoolClient, "query">;

export type AddArgs = {
  dish_id: string;
  quantity?: number;
  mode?: "add" | "set";
  replace_cart?: boolean;
  avoid_allergens?: string[];
  budget_cap?: number;
};

export async function loadCart(exec: Executor, user: User) {
  const cartRows = (await exec.query("select restaurant_id, constraints from carts where user_id = $1", [user.id])).rows;
  const itemRows = (await exec.query("select dish_id, quantity from cart_items where user_id = $1 order by dish_id", [user.id])).rows;
  const constraints: CartConstraints = cartRows[0]?.constraints ?? {};
  const restaurant = cartRows[0]?.restaurant_id ? getRestaurant(cartRows[0].restaurant_id) : undefined;
  const lines = itemRows
    .map((row: any) => ({ dish: getDish(row.dish_id) as Dish, quantity: row.quantity as number }))
    .filter((line) => line.dish);
  return { restaurant, constraints, lines };
}

export type CartView = Awaited<ReturnType<typeof buildView>>;

function buildView(user: User, cart: Awaited<ReturnType<typeof loadCart>>) {
  const { restaurant, constraints, lines } = cart;
  const avoid = constraints.avoid_allergens ?? [];
  const items = lines.map(({ dish, quantity }) => {
    const receipt = restaurant ? checkDish(user, avoid, dish, restaurant) : { ok: true, checks: [], blockedReasons: [] };
    return {
      dish_id: dish.id,
      name: dish.name,
      quantity,
      unit_price: dish.price,
      line_total: dish.price * quantity,
      veg_type: dish.vegType,
      spice_level: dish.spiceLevel,
      allergens: dish.allergens,
      prep_minutes: dish.prepMinutes,
      safety_receipt: receipt,
    };
  });
  const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
  const prep = items.length ? Math.max(...items.map((i) => i.prep_minutes)) : 0;
  const km = restaurant ? distanceKm(user.lat, user.lng, restaurant.lat, restaurant.lng) : 0;
  const travel = restaurant ? travelMinutes(km) : 0;
  const warnings: { code: string; message: string }[] = [];
  if (subtotal > user.budget) warnings.push({ code: "over_budget", message: `Total ₹${subtotal} is above the user's default budget of ₹${user.budget}.` });
  if (subtotal > config.highValueThreshold) warnings.push({ code: "high_value", message: `Total ₹${subtotal} is above ₹${config.highValueThreshold}. Ask the user to confirm this amount again.` });
  if (restaurant && !restaurant.isOpen) warnings.push({ code: "restaurant_closed", message: `${restaurant.name} is closed and cannot take orders.` });
  return {
    empty: items.length === 0,
    restaurant: restaurant ? { id: restaurant.id, name: restaurant.name, cuisine: restaurant.cuisine, is_open: restaurant.isOpen } : null,
    items,
    subtotal,
    delivery_fee: 0,
    total: subtotal,
    currency: "INR",
    eta: restaurant && items.length ? { prep_minutes: prep, travel_minutes: travel, total_minutes: prep + travel } : null,
    delivery_address: user.addressText,
    constraints: { avoid_allergens: avoid, budget_cap: constraints.budget_cap ?? null, profile_budget: user.budget },
    warnings,
    all_items_safe: items.every((i) => i.safety_receipt.ok),
  };
}

export async function viewCart(user: User, exec: Executor = pool) {
  return buildView(user, await loadCart(exec, user));
}

// Fingerprint of exactly what the user was shown. A preview is only valid for this cart.
export function cartHash(user: User, view: CartView): string {
  const payload = {
    restaurant: view.restaurant?.id,
    items: view.items.map((i) => [i.dish_id, i.quantity]),
    total: view.total,
    address: [user.addressText, user.lat, user.lng],
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function suggestAlternatives(user: User, avoid: string[], dish: Dish, restaurant: Restaurant, wantLessSpicy: boolean) {
  const scored: { dish: Dish; restaurant: Restaurant; score: number }[] = [];
  const consider = (candidate: Dish, owner: Restaurant, bonus: number) => {
    if (candidate.id === dish.id || !checkDish(user, avoid, candidate, owner).ok) return;
    const priceGap = Math.abs(candidate.price - dish.price) / Math.max(dish.price, 1);
    const spiceGap = wantLessSpicy ? Math.max(0, candidate.spiceLevel - dish.spiceLevel + 1) : Math.abs(candidate.spiceLevel - dish.spiceLevel) * 0.3;
    const sameType = candidate.vegType === dish.vegType ? 0 : 0.5;
    scored.push({ dish: candidate, restaurant: owner, score: priceGap + spiceGap + sameType + bonus - candidate.rating * 0.05 });
  };
  for (const candidate of menuOf(restaurant.id)) consider(candidate, restaurant, 0);
  if (scored.length < 3) {
    for (const owner of allRestaurants()) {
      if (owner.id === restaurant.id || owner.city !== restaurant.city || !owner.isOpen) continue;
      for (const candidate of menuOf(owner.id)) consider(candidate, owner, 1);
    }
  }
  const baseName = (n: string) => n.replace(/\s*\(.*\)$/, "");
  const seen = new Set<string>();
  return scored
    .sort((a, b) => a.score - b.score)
    .filter((s) => {
      const key = `${s.restaurant.id}:${baseName(s.dish.name)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 3)
    .map((s) => ({ dish_id: s.dish.id, name: s.dish.name, restaurant: s.restaurant.name, restaurant_id: s.restaurant.id, price: s.dish.price, spice_level: s.dish.spiceLevel }));
}

export function alternativesFor(user: User, avoid: string[], dishId: string, lessSpicy = false) {
  const dish = getDish(dishId.toUpperCase());
  const restaurant = dish && getRestaurant(dish.restaurantId);
  return dish && restaurant ? suggestAlternatives(user, avoid, dish, restaurant, lessSpicy) : [];
}

export async function addToCart(user: User, args: AddArgs) {
  const dish = getDish(args.dish_id.trim().toUpperCase());
  if (!dish) throw new AppError("DISH_NOT_FOUND", `no dish with id ${args.dish_id}`, { status: 404, hint: "Use a dish id returned by search_restaurants or get_menu." });
  const restaurant = getRestaurant(dish.restaurantId)!;
  const mode = args.mode ?? "add";
  const quantity = Math.floor(args.quantity ?? 1);
  if (!Number.isFinite(quantity) || quantity < 0 || (quantity === 0 && mode === "add")) throw new AppError("INVALID_QUANTITY", "quantity must be 1 or more (use mode 'set' with 0 to remove an item)");
  if (quantity > config.maxQuantityPerLine) throw new AppError("INVALID_QUANTITY", `at most ${config.maxQuantityPerLine} of one dish per order`, { hint: "Ask the user whether to split the order." });

  // Things the user states in chat ("no soy", "under 300") are saved first, in their own
  // committed step. Even if this add is refused, the next add is still protected.
  if (args.budget_cap !== undefined && (!Number.isFinite(args.budget_cap) || args.budget_cap <= 0)) throw new AppError("INVALID_BUDGET", "budget_cap must be a positive number of rupees");
  await withTransaction(async (client) => {
    await client.query("insert into carts (user_id) values ($1) on conflict do nothing", [user.id]);
    const row = (await client.query("select constraints from carts where user_id = $1 for update", [user.id])).rows[0];
    const saved: CartConstraints = { ...(row.constraints ?? {}) };
    if (args.avoid_allergens?.length) saved.avoid_allergens = canonicalAllergens([...(saved.avoid_allergens ?? []), ...args.avoid_allergens]);
    if (args.budget_cap !== undefined) saved.budget_cap = Math.round(args.budget_cap);
    await client.query("update carts set constraints = $2 where user_id = $1", [user.id, JSON.stringify(saved)]);
  });

  return withTransaction(async (client) => {
    const cartRow = (await client.query("select restaurant_id, constraints from carts where user_id = $1 for update", [user.id])).rows[0];
    const constraints: CartConstraints = { ...(cartRow.constraints ?? {}) };

    if (quantity > 0) {
      if (!restaurant.isOpen) throw new AppError("RESTAURANT_CLOSED", `${restaurant.name} is closed and cannot take orders right now.`, { status: 409, hint: "Suggest an open restaurant from search_restaurants." });
      const receipt = checkDish(user, constraints.avoid_allergens ?? [], dish, restaurant);
      if (!receipt.ok) {
        throw new AppError("DISH_BLOCKED", `${dish.name} cannot be added: ${receipt.blockedReasons.join("; ")}.`, {
          status: 409,
          hint: "Do not retry this dish. Offer one of the safe alternatives.",
          details: { safety_receipt: receipt, safe_alternatives: suggestAlternatives(user, constraints.avoid_allergens ?? [], dish, restaurant, false) },
        });
      }
    }

    const hasOther = cartRow.restaurant_id && cartRow.restaurant_id !== restaurant.id;
    if (quantity > 0 && hasOther) {
      if (!args.replace_cart) {
        const other = getRestaurant(cartRow.restaurant_id);
        throw new AppError("CART_HAS_OTHER_RESTAURANT", `Your cart has items from ${other?.name}. A cart can hold one restaurant.`, {
          status: 409,
          hint: "Ask the user if they want to clear the cart and switch. If yes, call add_to_cart again with replace_cart true.",
        });
      }
      await client.query("delete from cart_items where user_id = $1", [user.id]);
    }

    if (quantity > 0) {
      const existing = (await client.query("select quantity from cart_items where user_id = $1 and dish_id = $2", [user.id, dish.id])).rows[0];
      const next = mode === "set" ? quantity : (existing?.quantity ?? 0) + quantity;
      if (next > config.maxQuantityPerLine) throw new AppError("INVALID_QUANTITY", `at most ${config.maxQuantityPerLine} of one dish per order`);
      if (constraints.budget_cap) {
        const others = (await client.query("select dish_id, quantity from cart_items where user_id = $1 and dish_id <> $2", [user.id, dish.id])).rows;
        const total = others.reduce((s: number, r: any) => s + (getDish(r.dish_id)?.price ?? 0) * r.quantity, 0) + dish.price * next;
        if (total > constraints.budget_cap) {
          throw new AppError("BUDGET_CAP_EXCEEDED", `Adding this makes the total ₹${total}, above the user's limit of ₹${constraints.budget_cap}.`, {
            status: 409,
            hint: "Tell the user the total would be over their limit. Offer a cheaper dish or a smaller quantity.",
            details: { would_be_total: total, budget_cap: constraints.budget_cap },
          });
        }
      }
      await client.query(
        `insert into cart_items (user_id, dish_id, quantity) values ($1,$2,$3)
         on conflict (user_id, dish_id) do update set quantity = excluded.quantity`,
        [user.id, dish.id, next],
      );
    } else {
      await client.query("delete from cart_items where user_id = $1 and dish_id = $2", [user.id, dish.id]);
    }

    const remaining = (await client.query("select count(*)::int as n from cart_items where user_id = $1", [user.id])).rows[0].n;
    await client.query("update carts set restaurant_id = $2, constraints = $3, updated_at = now() where user_id = $1", [
      user.id,
      remaining ? (quantity > 0 ? restaurant.id : cartRow.restaurant_id) : null,
      JSON.stringify(constraints),
    ]);
    return viewCart(user, client);
  });
}

export async function clearCart(user: User): Promise<void> {
  await query("delete from cart_items where user_id = $1", [user.id]);
  await query("update carts set restaurant_id = null, constraints = '{}', updated_at = now() where user_id = $1", [user.id]);
}
