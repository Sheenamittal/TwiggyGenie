import { readFileSync } from "node:fs";
import { migrate, pool, withTransaction } from "./db.js";

const restaurants = JSON.parse(readFileSync("data/restaurants.json", "utf8"));
const dishes = JSON.parse(readFileSync("data/dishes.json", "utf8"));

export async function seed(): Promise<{ restaurants: number; dishes: number }> {
  await migrate();
  await withTransaction(async (client) => {
    // Bulk inserts with unnest: a handful of round trips instead of thousands.
    await client.query(
      `insert into restaurants (id,name,city,cuisine,description,lat,lng,rating,open_hours,is_open,price_band)
       select * from unnest($1::text[],$2::text[],$3::text[],$4::text[],$5::text[],$6::float8[],$7::float8[],$8::numeric[],$9::text[],$10::boolean[],$11::int[])
       on conflict (id) do update set name=excluded.name, city=excluded.city, cuisine=excluded.cuisine, description=excluded.description,
         lat=excluded.lat, lng=excluded.lng, rating=excluded.rating, open_hours=excluded.open_hours, is_open=excluded.is_open, price_band=excluded.price_band`,
      ["id", "name", "city", "cuisine", "description", "lat", "lng", "rating", "open_hours", "is_open", "price_band"].map((key) => restaurants.map((r: any) => r[key])),
    );
    const chunk = 500;
    for (let i = 0; i < dishes.length; i += chunk) {
      const part = dishes.slice(i, i + chunk);
      await client.query(
        `insert into dishes (id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating)
         select id,restaurant_id,name,veg_type,jain_friendly,spice_level,coalesce(string_to_array(nullif(allergens,''),';'),'{}'::text[]),price,prep_minutes,rating
         from unnest($1::text[],$2::text[],$3::text[],$4::text[],$5::boolean[],$6::int[],$7::text[],$8::int[],$9::int[],$10::numeric[])
           as t(id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating)
         on conflict (id) do update set restaurant_id=excluded.restaurant_id, name=excluded.name, veg_type=excluded.veg_type,
           jain_friendly=excluded.jain_friendly, spice_level=excluded.spice_level, allergens=excluded.allergens,
           price=excluded.price, prep_minutes=excluded.prep_minutes, rating=excluded.rating`,
        [
          part.map((d: any) => d.id), part.map((d: any) => d.restaurant_id), part.map((d: any) => d.name), part.map((d: any) => d.veg_type),
          part.map((d: any) => d.jain_friendly), part.map((d: any) => d.spice_level), part.map((d: any) => d.allergens.join(";")),
          part.map((d: any) => d.price), part.map((d: any) => d.prep_minutes), part.map((d: any) => d.rating),
        ],
      );
    }
  });
  return { restaurants: restaurants.length, dishes: dishes.length };
}

// Run directly: npm run seed
if (process.argv[1]?.endsWith("seed.ts")) {
  seed()
    .then((counts) => {
      console.log("seeded", counts);
      return pool.end();
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
