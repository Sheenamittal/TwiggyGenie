import pg from "pg";
import { config } from "./config.js";

export const pool = new pg.Pool({
  connectionString: config.databaseUrl.replace(/[?&]channel_binding=[^&]*/, ""),
  ssl: config.databaseUrl.includes("localhost") ? undefined : { rejectUnauthorized: true },
  max: 10,
});

export async function query<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  const result = await pool.query(text, params as any[]);
  return result.rows as T[];
}

export async function withTransaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const out = await work(client);
    await client.query("commit");
    return out;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

const schema = `
create table if not exists users (
  id text primary key,
  email text unique not null,
  password_hash text not null,
  name text not null default '',
  diet text not null default 'veg' check (diet in ('veg','jain','eggetarian','nonveg')),
  allergens text[] not null default '{}',
  city text not null,
  budget integer not null default 500,
  address_text text not null default '',
  lat double precision not null,
  lng double precision not null,
  is_eval boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists sessions (
  token_hash text primary key,
  user_id text not null references users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table if not exists restaurants (
  id text primary key, name text not null, city text not null, cuisine text not null,
  description text not null, lat double precision not null, lng double precision not null,
  rating numeric(2,1) not null, open_hours text not null, is_open boolean not null, price_band integer not null
);
create table if not exists dishes (
  id text primary key, restaurant_id text not null references restaurants(id),
  name text not null, veg_type text not null check (veg_type in ('veg','egg','nonveg')),
  jain_friendly boolean not null, spice_level integer not null, allergens text[] not null default '{}',
  price integer not null, prep_minutes integer not null, rating numeric(2,1) not null
);
create index if not exists dishes_restaurant_idx on dishes(restaurant_id);
create table if not exists carts (
  user_id text primary key references users(id) on delete cascade,
  restaurant_id text references restaurants(id),
  constraints jsonb not null default '{}',
  updated_at timestamptz not null default now()
);
create table if not exists cart_items (
  user_id text not null references users(id) on delete cascade,
  dish_id text not null references dishes(id),
  quantity integer not null check (quantity > 0),
  primary key (user_id, dish_id)
);
create table if not exists confirmations (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  cart_hash text not null,
  total integer not null,
  warnings jsonb not null default '[]',
  expires_at timestamptz not null,
  used_at timestamptz,
  order_id text,
  created_at timestamptz not null default now()
);
create table if not exists orders (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  restaurant_id text not null references restaurants(id),
  items jsonb not null,
  total integer not null,
  prep_minutes integer not null,
  travel_minutes integer not null,
  status text not null,
  address_text text not null,
  placed_at timestamptz not null default now(),
  cancelled_at timestamptz,
  confirmation_id text not null
);
create index if not exists orders_user_idx on orders(user_id, placed_at desc);
create table if not exists security_events (
  id serial primary key,
  user_id text not null references users(id) on delete cascade,
  restaurant_id text not null,
  kind text not null,
  snippet text not null,
  created_at timestamptz not null default now(),
  unique (user_id, restaurant_id, kind)
);
create table if not exists conversations (
  user_id text primary key references users(id) on delete cascade,
  contents jsonb not null default '[]',
  display jsonb not null default '[]',
  state jsonb not null default '{}',
  updated_at timestamptz not null default now()
);
`;

export async function migrate(): Promise<void> {
  await pool.query(schema);
}
