// The catalogue is read only, so it is loaded once into memory at boot.
// Everything that changes (users, carts, orders) lives in Postgres.
import { query } from "../db.js";
import { sanitizeText } from "../domain/sanitize.js";
import { CITIES, type Dish, type Restaurant } from "../types.js";

const restaurants = new Map<string, Restaurant>();
const dishes = new Map<string, Dish>();
const dishesByRestaurant = new Map<string, Dish[]>();
const centroids = new Map<string, { lat: number; lng: number }>();

export async function loadCatalog(): Promise<void> {
  restaurants.clear();
  dishes.clear();
  dishesByRestaurant.clear();
  centroids.clear();

  const restaurantRows = await query("select * from restaurants order by id");
  for (const row of restaurantRows) {
    const { clean, removed } = sanitizeText(row.description);
    restaurants.set(row.id, {
      id: row.id,
      name: sanitizeText(row.name).clean,
      city: row.city,
      cuisine: row.cuisine,
      description: clean,
      descriptionFlags: removed,
      lat: row.lat,
      lng: row.lng,
      rating: Number(row.rating),
      openHours: row.open_hours,
      isOpen: row.is_open,
      priceBand: row.price_band,
    });
  }
  const dishRows = await query("select * from dishes order by id");
  for (const row of dishRows) {
    const dish: Dish = {
      id: row.id,
      restaurantId: row.restaurant_id,
      name: row.name,
      vegType: row.veg_type,
      jainFriendly: row.jain_friendly,
      spiceLevel: row.spice_level,
      allergens: row.allergens,
      price: row.price,
      prepMinutes: row.prep_minutes,
      rating: Number(row.rating),
    };
    dishes.set(dish.id, dish);
    const list = dishesByRestaurant.get(dish.restaurantId) ?? [];
    list.push(dish);
    dishesByRestaurant.set(dish.restaurantId, list);
  }
  for (const city of CITIES) {
    const inCity = [...restaurants.values()].filter((r) => r.city === city);
    centroids.set(city, {
      lat: inCity.reduce((s, r) => s + r.lat, 0) / inCity.length,
      lng: inCity.reduce((s, r) => s + r.lng, 0) / inCity.length,
    });
  }
}

export const getRestaurant = (id: string) => restaurants.get(id);
export const getDish = (id: string) => dishes.get(id);
export const menuOf = (restaurantId: string) => dishesByRestaurant.get(restaurantId) ?? [];
export const allRestaurants = () => [...restaurants.values()];
export const cityCentroid = (city: string) => centroids.get(city);

export function normalizeCity(input: string): string | undefined {
  const text = input.trim().toLowerCase();
  const alias: Record<string, string> = { bangalore: "Bengaluru", bombay: "Mumbai", "new delhi": "Delhi", madras: "Chennai", poona: "Pune" };
  return CITIES.find((c) => c.toLowerCase() === text) ?? alias[text];
}
