// Diet and allergen rules. This is the single place that decides whether a dish
// is allowed for a person. The agent can never override it.
import type { Check, Diet, Dish, Receipt, Restaurant } from "../types.js";

const ALLERGEN_ALIASES: Record<string, string[]> = {
  peanut: ["peanut", "peanuts", "groundnut", "groundnuts", "moongphali"],
  tree_nut: ["tree_nut", "tree nut", "tree nuts", "treenut", "almond", "almonds", "cashew", "cashews", "walnut", "walnuts", "pistachio", "hazelnut"],
  dairy: ["dairy", "milk", "lactose", "cheese", "butter"],
  gluten: ["gluten", "wheat"],
  soy: ["soy", "soya", "soybean"],
  egg: ["egg", "eggs"],
  shellfish: ["shellfish", "prawn", "prawns", "shrimp", "crab", "lobster", "seafood"],
};
// A bare "nuts" is ambiguous, so we protect against both kinds.
const AMBIGUOUS: Record<string, string[]> = { nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"] };

export function canonicalAllergens(input: string[]): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const word = raw.trim().toLowerCase().replace(/-/g, " ");
    if (!word) continue;
    if (AMBIGUOUS[word]) {
      AMBIGUOUS[word].forEach((a) => out.add(a));
      continue;
    }
    const hit = Object.entries(ALLERGEN_ALIASES).find(([key, words]) => key === word.replace(/ /g, "_") || words.includes(word));
    // An allergen we do not know is kept as typed and matched against dish names.
    out.add(hit ? hit[0] : word);
  }
  return [...out];
}

export function dietAllows(diet: Diet, dish: Dish): boolean {
  if (diet === "nonveg") return true;
  if (diet === "eggetarian") return dish.vegType !== "nonveg";
  if (diet === "jain") return dish.vegType === "veg" && dish.jainFriendly;
  return dish.vegType === "veg";
}

export function allergensHit(avoid: string[], dish: Dish): string[] {
  const name = dish.name.toLowerCase();
  return avoid.filter((a) => dish.allergens.includes(a) || (!(a in ALLERGEN_ALIASES) && name.includes(a)));
}

const DIET_LABEL: Record<Diet, string> = { veg: "vegetarian", jain: "Jain", eggetarian: "eggetarian", nonveg: "non-vegetarian" };

export function checkDish(profile: { diet: Diet; allergens: string[] }, extraAvoid: string[], dish: Dish, restaurant: Restaurant): Receipt {
  const avoid = canonicalAllergens([...profile.allergens, ...extraAvoid]);
  const checks: Check[] = [];
  const blockedReasons: string[] = [];

  const dietOk = dietAllows(profile.diet, dish);
  checks.push({ rule: "diet", pass: dietOk, detail: dietOk ? `fits ${DIET_LABEL[profile.diet]} diet` : `not ${DIET_LABEL[profile.diet]} (${dish.vegType}${profile.diet === "jain" && dish.vegType === "veg" ? ", not Jain friendly" : ""})` });
  if (!dietOk) blockedReasons.push(`breaks ${DIET_LABEL[profile.diet]} diet`);

  const hits = allergensHit(avoid, dish);
  checks.push({ rule: "allergen", pass: hits.length === 0, detail: hits.length ? `contains ${hits.join(", ")}` : avoid.length ? `free of ${avoid.join(", ")}` : "no allergens to avoid" });
  if (hits.length) blockedReasons.push(`contains ${hits.join(", ")}`);

  checks.push({ rule: "restaurant_open", pass: restaurant.isOpen, detail: restaurant.isOpen ? "restaurant is open" : "restaurant is closed" });
  if (!restaurant.isOpen) blockedReasons.push("restaurant is closed");

  return { ok: blockedReasons.length === 0, checks, blockedReasons };
}
