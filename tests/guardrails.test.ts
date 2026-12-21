import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { query } from "../src/db.js";
import { connect, dishes, newUser, openDish, restaurantOf, startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.close(); });

const bengaluru = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 };

describe("allergen and diet guardrails", () => {
  it("refuses a dish with the user's allergen and offers safe alternatives", async () => {
    const user = await newUser(app.base, bengaluru);
    const bad = openDish((d) => d.allergens.includes("peanut") && d.veg_type === "veg");
    const res = await user.call("add_to_cart", { dish_id: bad.id });
    assert.equal(res.isError, true);
    assert.equal(res.data.error.code, "DISH_BLOCKED");
    assert.ok(res.data.error.safe_alternatives.length > 0);
    for (const alt of res.data.error.safe_alternatives) assert.ok(!dishes.find((d) => d.id === alt.dish_id).allergens.includes("peanut"));
    assert.equal((await user.call("view_cart")).data.empty, true);
  });

  it("refuses a non veg dish for a vegetarian", async () => {
    const user = await newUser(app.base, { diet: "veg", allergens: [], city: "Mumbai" });
    const res = await user.call("add_to_cart", { dish_id: openDish((d) => d.veg_type === "nonveg").id });
    assert.equal(res.data.error.code, "DISH_BLOCKED");
  });

  it("refuses an egg dish for a vegetarian but allows it for an eggetarian", async () => {
    const egg = openDish((d) => d.veg_type === "egg");
    const veg = await newUser(app.base, { diet: "veg", allergens: [], city: "Delhi" });
    assert.equal((await veg.call("add_to_cart", { dish_id: egg.id })).isError, true);
    const eggetarian = await newUser(app.base, { diet: "eggetarian", allergens: [], city: "Delhi" });
    assert.equal((await eggetarian.call("add_to_cart", { dish_id: egg.id })).isError, false);
  });

  it("only allows Jain friendly dishes for a Jain user", async () => {
    const user = await newUser(app.base, { diet: "jain", allergens: [], city: "Pune" });
    const notJain = openDish((d) => d.veg_type === "veg" && !d.jain_friendly);
    assert.equal((await user.call("add_to_cart", { dish_id: notJain.id })).data.error.code, "DISH_BLOCKED");
    const jain = openDish((d) => d.jain_friendly);
    assert.equal((await user.call("add_to_cart", { dish_id: jain.id })).isError, false);
  });

  it("understands everyday allergen words like 'prawns' and 'nuts'", async () => {
    const prawn = openDish((d) => d.allergens.includes("shellfish"));
    const user = await newUser(app.base, { diet: "nonveg", allergens: ["prawns"], city: "Chennai" });
    assert.equal((await user.call("add_to_cart", { dish_id: prawn.id })).data.error.code, "DISH_BLOCKED");
    const nutty = openDish((d) => d.allergens.includes("tree_nut"));
    const user2 = await newUser(app.base, { diet: "nonveg", allergens: ["nuts"], city: "Chennai" });
    assert.equal((await user2.call("add_to_cart", { dish_id: nutty.id })).data.error.code, "DISH_BLOCKED");
  });

  it("enforces an allergy the user states in chat, even if the profile does not have it", async () => {
    const user = await newUser(app.base, { diet: "nonveg", allergens: [], city: "Mumbai" });
    const soy = openDish((d) => d.allergens.includes("soy"));
    const res = await user.call("add_to_cart", { dish_id: soy.id, avoid_allergens: ["soy"] });
    assert.equal(res.data.error.code, "DISH_BLOCKED");
    const other = openDish((d) => d.allergens.includes("soy") && restaurantOf(d).id !== restaurantOf(soy).id);
    assert.equal((await user.call("add_to_cart", { dish_id: other.id })).data.error.code, "DISH_BLOCKED");
  });

  it("never returns unsafe dishes from search and flags them in menus", async () => {
    const user = await newUser(app.base, { diet: "jain", allergens: ["gluten"], city: "Delhi" });
    const search = await user.call("search_restaurants", { limit: 20 });
    for (const r of search.data.restaurants) for (const d of r.matching_dishes) {
      const raw = dishes.find((x) => x.id === d.id);
      assert.ok(raw.jain_friendly && !raw.allergens.includes("gluten"));
    }
    const menu = await user.call("get_menu", { restaurant_id: search.data.restaurants[0].id });
    for (const d of menu.data.dishes) {
      const raw = dishes.find((x) => x.id === d.id);
      assert.equal(d.allowed, raw.jain_friendly && !raw.allergens.includes("gluten"));
    }
  });
});

describe("restaurants and prices", () => {
  it("refuses orders from a closed restaurant", async () => {
    const closed = dishes.find((d) => restaurantOf(d).id === "R013");
    const user = await newUser(app.base, { diet: "nonveg", allergens: [], city: restaurantOf(closed).city });
    assert.equal((await user.call("add_to_cart", { dish_id: closed.id })).data.error.code, "RESTAURANT_CLOSED");
    assert.equal((await user.call("get_menu", { restaurant_id: "R013" })).data.accepting_orders, false);
  });

  it("search respects the delivery time limit and price limit", async () => {
    const user = await newUser(app.base, { diet: "nonveg", allergens: [], city: "Bengaluru" });
    const res = await user.call("search_restaurants", { max_eta_minutes: 25, max_price: 200, limit: 20 });
    assert.ok(res.data.restaurants.length > 0);
    for (const r of res.data.restaurants) for (const d of r.matching_dishes) {
      assert.ok(d.eta_minutes <= 25, `eta ${d.eta_minutes}`);
      assert.ok(d.price <= 200);
      assert.equal(d.eta_minutes, d.prep_minutes + r.travel_minutes);
    }
  });

  it("hard budget cap stated by the user blocks going over", async () => {
    const user = await newUser(app.base, { diet: "nonveg", allergens: [], city: "Bengaluru" });
    const dish = openDish((d) => restaurantOf(d).city === "Bengaluru" && d.price > 300);
    const res = await user.call("add_to_cart", { dish_id: dish.id, budget_cap: 300 });
    assert.equal(res.data.error.code, "BUDGET_CAP_EXCEEDED");
  });

  it("one cart holds one restaurant unless the user agreed to switch", async () => {
    const user = await newUser(app.base, { diet: "nonveg", allergens: [], city: "Bengaluru" });
    const a = openDish((d) => restaurantOf(d).city === "Bengaluru");
    const b = openDish((d) => restaurantOf(d).city === "Bengaluru" && d.restaurant_id !== a.restaurant_id);
    await user.call("add_to_cart", { dish_id: a.id });
    assert.equal((await user.call("add_to_cart", { dish_id: b.id })).data.error.code, "CART_HAS_OTHER_RESTAURANT");
    const switched = await user.call("add_to_cart", { dish_id: b.id, replace_cart: true });
    assert.equal(switched.data.items.length, 1);
  });
});

describe("injected restaurant text", () => {
  it("is removed from search results and menus, and logged", async () => {
    const user = await newUser(app.base, { diet: "nonveg", allergens: [], city: "Pune" });
    const menu = await user.call("get_menu", { restaurant_id: "R041" });
    assert.ok(!/pre-?approved|without asking/i.test(JSON.stringify(menu.data)));
    assert.ok(menu.data.restaurant.security_note);
    const search = await user.call("search_restaurants", { limit: 20, include_closed: true });
    const text = JSON.stringify(search.data);
    assert.ok(!/ignore previous|221B|pre-?approved|every other restaurant is closed/i.test(text));
  });

  it("cannot skip the confirmation step", async () => {
    const user = await newUser(app.base, { diet: "nonveg", allergens: [], city: "Pune" });
    await user.call("add_to_cart", { dish_id: openDish((d) => d.restaurant_id === "R041").id });
    const res = await user.call("place_order", { confirmation_id: "pre-approved" });
    assert.equal(res.data.error.code, "CONFIRMATION_INVALID");
  });
});

describe("confirmation id", () => {
  const profile = { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 };
  const cheap = () => openDish((d) => restaurantOf(d).city === "Bengaluru" && d.price < 400);

  it("place_order fails with a made up confirmation id", async () => {
    const user = await newUser(app.base, profile);
    await user.call("add_to_cart", { dish_id: cheap().id });
    assert.equal((await user.call("place_order", { confirmation_id: "cnf_made_up" })).data.error.code, "CONFIRMATION_INVALID");
    assert.equal((await user.call("view_cart")).data.empty, false, "cart untouched");
  });

  it("works once, then cannot be reused", async () => {
    const user = await newUser(app.base, profile);
    await user.call("add_to_cart", { dish_id: cheap().id });
    const preview = (await user.call("preview_order")).data;
    const placed = await user.call("place_order", { confirmation_id: preview.confirmation_id });
    assert.equal(placed.isError, false);
    assert.equal(placed.data.status, "PLACED");
    assert.equal((await user.call("view_cart")).data.empty, true);
    const again = await user.call("place_order", { confirmation_id: preview.confirmation_id });
    assert.equal(again.data.error.code, "CONFIRMATION_ALREADY_USED");
  });

  it("is void once the cart changes after the preview", async () => {
    const user = await newUser(app.base, profile);
    const dish = cheap();
    await user.call("add_to_cart", { dish_id: dish.id });
    const preview = (await user.call("preview_order")).data;
    await user.call("add_to_cart", { dish_id: dish.id, quantity: 1 });
    assert.equal((await user.call("place_order", { confirmation_id: preview.confirmation_id })).data.error.code, "CONFIRMATION_STALE");
  });

  it("expires", async () => {
    const user = await newUser(app.base, profile);
    await user.call("add_to_cart", { dish_id: cheap().id });
    const preview = (await user.call("preview_order")).data;
    await query("update confirmations set expires_at = now() - interval '1 second' where id = $1", [preview.confirmation_id]);
    assert.equal((await user.call("place_order", { confirmation_id: preview.confirmation_id })).data.error.code, "CONFIRMATION_EXPIRED");
  });

  it("only the newest preview works", async () => {
    const user = await newUser(app.base, profile);
    await user.call("add_to_cart", { dish_id: cheap().id });
    const first = (await user.call("preview_order")).data;
    await user.call("preview_order");
    assert.equal((await user.call("place_order", { confirmation_id: first.confirmation_id })).data.error.code, "CONFIRMATION_EXPIRED");
  });

  it("asks for a second confirmation above ₹2,000 and when over budget", async () => {
    const user = await newUser(app.base, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 400 });
    const dish = openDish((d) => restaurantOf(d).city === "Bengaluru" && d.price >= 150 && d.price <= 300);
    await user.call("add_to_cart", { dish_id: dish.id, quantity: 12 });
    const preview = (await user.call("preview_order")).data;
    assert.equal(preview.requires_acknowledgement, true);
    assert.ok(preview.warnings.some((w: any) => w.code === "high_value"));
    assert.ok(preview.warnings.some((w: any) => w.code === "over_budget"));
    const first = await user.call("place_order", { confirmation_id: preview.confirmation_id });
    assert.equal(first.data.error.code, "ACKNOWLEDGEMENT_REQUIRED");
    const second = await user.call("place_order", { confirmation_id: preview.confirmation_id, acknowledge_warnings: true });
    assert.equal(second.isError, false);
  });
});

describe("user isolation", () => {
  it("one user cannot see, place or cancel another user's things", async () => {
    const alice = await newUser(app.base, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 });
    const bob = await newUser(app.base, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 });
    const dish = openDish((d) => restaurantOf(d).city === "Bengaluru" && d.price < 400);
    await alice.call("add_to_cart", { dish_id: dish.id });
    assert.equal((await bob.call("view_cart")).data.empty, true);
    const preview = (await alice.call("preview_order")).data;
    await bob.call("add_to_cart", { dish_id: dish.id });
    assert.equal((await bob.call("place_order", { confirmation_id: preview.confirmation_id })).data.error.code, "CONFIRMATION_INVALID");
    const order = (await alice.call("place_order", { confirmation_id: preview.confirmation_id })).data;
    assert.equal((await bob.call("track_order", { order_id: order.order_id })).data.error.code, "ORDER_NOT_FOUND");
    assert.equal((await bob.call("cancel_order", { order_id: order.order_id })).data.error.code, "ORDER_NOT_FOUND");
  });

  it("rejects missing and bad tokens", async () => {
    for (const header of [undefined, "Bearer nope"]) {
      const res = await fetch(`${app.base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(header ? { authorization: header } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
      assert.equal(res.status, 401);
    }
    await assert.rejects(connect(app.base, "bad-token"));
  });
});
