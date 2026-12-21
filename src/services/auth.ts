import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { query } from "../db.js";
import { AppError } from "../errors.js";
import { canonicalAllergens } from "../domain/rules.js";
import { DIETS, type Diet, type User } from "../types.js";
import { cityCentroid, normalizeCity } from "./catalog.js";

const scrypt = promisify(scryptCallback) as (password: string, salt: string, length: number) => Promise<Buffer>;

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = await scrypt(password, salt, 64);
  return `${salt}:${derived.toString("hex")}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const derived = await scrypt(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export type ProfileInput = {
  name?: string;
  diet?: string;
  allergens?: string[];
  city?: string;
  budget?: number;
  address_text?: string;
  lat?: number;
  lng?: number;
};

function rowToUser(row: any): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    diet: row.diet,
    allergens: row.allergens,
    city: row.city,
    budget: row.budget,
    addressText: row.address_text,
    lat: row.lat,
    lng: row.lng,
  };
}

function cleanProfile(input: ProfileInput, base?: User) {
  const diet = (input.diet ?? base?.diet ?? "veg").toString().toLowerCase().replace("non-veg", "nonveg").replace("non_veg", "nonveg").replace("non-vegetarian", "nonveg").replace("vegetarian", "veg") as Diet;
  if (!DIETS.includes(diet)) throw new AppError("INVALID_PROFILE", `diet must be one of ${DIETS.join(", ")}`);
  const cityName = input.city ?? base?.city ?? "Bengaluru";
  const city = normalizeCity(cityName);
  if (!city) throw new AppError("INVALID_PROFILE", `city must be one of Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune`);
  const budget = input.budget ?? base?.budget ?? 500;
  if (!Number.isFinite(budget) || budget < 0 || budget > 100000) throw new AppError("INVALID_PROFILE", "budget must be a number between 0 and 100000");
  const allergens = canonicalAllergens(input.allergens ?? base?.allergens ?? []);
  const centre = cityCentroid(city);
  const cityChanged = base && base.city !== city;
  const lat = input.lat ?? (cityChanged || !base ? centre?.lat : base.lat) ?? 12.97;
  const lng = input.lng ?? (cityChanged || !base ? centre?.lng : base.lng) ?? 77.59;
  return {
    name: (input.name ?? base?.name ?? "").slice(0, 80),
    diet,
    allergens,
    city,
    budget: Math.round(budget),
    addressText: (input.address_text ?? base?.addressText ?? `Home, ${city}`).slice(0, 200),
    lat,
    lng,
  };
}

async function issueToken(userId: string, days: number): Promise<string> {
  const token = `tg_${randomBytes(32).toString("base64url")}`;
  await query("insert into sessions (token_hash, user_id, expires_at) values ($1,$2, now() + ($3 || ' days')::interval)", [hashToken(token), userId, String(days)]);
  return token;
}

async function createUser(email: string, password: string, profile: ProfileInput, isEval: boolean): Promise<User> {
  const clean = cleanProfile(profile);
  const id = `usr_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const rows = await query(
    `insert into users (id,email,password_hash,name,diet,allergens,city,budget,address_text,lat,lng,is_eval)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
    [id, email, await hashPassword(password), clean.name, clean.diet, clean.allergens, clean.city, clean.budget, clean.addressText, clean.lat, clean.lng, isEval],
  );
  return rowToUser(rows[0]);
}

export async function signup(email: string, password: string, profile: ProfileInput) {
  email = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError("INVALID_EMAIL", "enter a valid email address");
  if (password.length < 8) throw new AppError("WEAK_PASSWORD", "password must be at least 8 characters");
  const existing = await query("select 1 from users where email = $1", [email]);
  if (existing.length) throw new AppError("EMAIL_TAKEN", "an account with this email already exists", { status: 409 });
  const user = await createUser(email, password, profile, false);
  return { user, token: await issueToken(user.id, 30) };
}

export async function login(email: string, password: string) {
  const rows = await query("select * from users where email = $1", [email.trim().toLowerCase()]);
  const row = rows[0];
  // Same answer for unknown email and wrong password, so emails cannot be probed.
  if (!row || !(await verifyPassword(password, row.password_hash))) throw new AppError("BAD_CREDENTIALS", "email or password is wrong", { status: 401 });
  return { user: rowToUser(row), token: await issueToken(row.id, 30) };
}

export async function createEvalUser(profile: ProfileInput) {
  const email = `eval-${randomBytes(6).toString("hex")}@eval.twiggy.test`;
  const user = await createUser(email, randomBytes(18).toString("base64url"), profile, true);
  return { user, token: await issueToken(user.id, 7) };
}

export async function userFromToken(token: string | undefined): Promise<User> {
  if (!token) throw new AppError("UNAUTHENTICATED", "missing bearer token", { status: 401 });
  const rows = await query(
    `select u.* from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now()`,
    [hashToken(token)],
  );
  if (!rows[0]) throw new AppError("UNAUTHENTICATED", "token is invalid or expired", { status: 401 });
  return rowToUser(rows[0]);
}

export async function updateProfile(user: User, input: ProfileInput): Promise<User> {
  const clean = cleanProfile(input, user);
  const rows = await query(
    `update users set name=$2, diet=$3, allergens=$4, city=$5, budget=$6, address_text=$7, lat=$8, lng=$9 where id=$1 returning *`,
    [user.id, clean.name, clean.diet, clean.allergens, clean.city, clean.budget, clean.addressText, clean.lat, clean.lng],
  );
  return rowToUser(rows[0]);
}

export function bearerFrom(header: string | undefined): string | undefined {
  const match = header?.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim();
}
