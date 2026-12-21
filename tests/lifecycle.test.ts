import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

// Fast simulator for this file: 1 simulated minute = 0.2 real seconds.
process.env.SIM_SECONDS_PER_MINUTE = "0.2";

import { newUser, openDish, restaurantOf, startApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.close(); });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mumbaiDish = () => openDish((d) => restaurantOf(d).city === "Mumbai" && d.price < 300);

describe("order lifecycle", () => {
  it("moves PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED", async () => {
    const user = await newUser(app.base, { diet: "nonveg", allergens: [], city: "Mumbai", budget: 5000 });
    await user.call("add_to_cart", { dish_id: mumbaiDish().id });
    const preview = (await user.call("preview_order")).data;
    const placed = (await user.call("place_order", { confirmation_id: preview.confirmation_id })).data;
    const seen = new Set<string>([placed.status]);
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const status = (await user.call("track_order", { order_id: placed.order_id })).data.status;
      seen.add(status);
      if (status === "DELIVERED") break;
      await sleep(300);
    }
    // PLACED is checked at normal speed in guardrails.test.ts; here the simulator is sped up.
    for (const s of ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]) assert.ok(seen.has(s), `never saw ${s}`);
    const late = await user.call("cancel_order", { order_id: placed.order_id });
    assert.equal(late.data.error.code, "CANNOT_CANCEL");
  });

  it("can be cancelled early, and cancelling twice is safe", async () => {
    const user = await newUser(app.base, { diet: "nonveg", allergens: [], city: "Mumbai", budget: 5000 });
    await user.call("add_to_cart", { dish_id: mumbaiDish().id });
    const preview = (await user.call("preview_order")).data;
    const placed = (await user.call("place_order", { confirmation_id: preview.confirmation_id })).data;
    const cancelled = await user.call("cancel_order", { order_id: placed.order_id });
    assert.equal(cancelled.data.status, "CANCELLED");
    assert.equal((await user.call("cancel_order", { order_id: placed.order_id })).data.status, "CANCELLED");
    assert.equal((await user.call("track_order", { order_id: placed.order_id })).data.status, "CANCELLED");
  });

  it("make it two: set mode changes the quantity", async () => {
    const user = await newUser(app.base, { diet: "nonveg", allergens: [], city: "Mumbai", budget: 5000 });
    const dish = openDish((d) => restaurantOf(d).city === "Mumbai");
    await user.call("add_to_cart", { dish_id: dish.id });
    const two = await user.call("add_to_cart", { dish_id: dish.id, quantity: 2, mode: "set" });
    assert.equal(two.data.items[0].quantity, 2);
    const none = await user.call("add_to_cart", { dish_id: dish.id, quantity: 0, mode: "set" });
    assert.equal(none.data.empty, true);
  });
});
