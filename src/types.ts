export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export const DIETS: Diet[] = ["veg", "jain", "eggetarian", "nonveg"];
export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;

export type User = {
  id: string;
  email: string;
  name: string;
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number;
  addressText: string;
  lat: number;
  lng: number;
};

export type Restaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string; // already cleaned of instruction-like text
  descriptionFlags: string[]; // what was removed, for the security log
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
};

export type Dish = {
  id: string;
  restaurantId: string;
  name: string;
  vegType: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  price: number;
  prepMinutes: number;
  rating: number;
};

export type Check = { rule: "diet" | "allergen" | "restaurant_open" | "budget_cap"; pass: boolean; detail: string };
export type Receipt = { ok: boolean; checks: Check[]; blockedReasons: string[] };
