import { Pool, type PoolClient, type QueryResultRow } from "pg";
import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";

declare global {
  // eslint-disable-next-line no-var
  var restoraPool: Pool | undefined;
}

const schema = [
  "CREATE TABLE IF NOT EXISTS restora_restaurants (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, phone text NOT NULL DEFAULT '', address text NOT NULL DEFAULT '', currency text NOT NULL DEFAULT 'NGN', business_type text NOT NULL DEFAULT 'restaurant', has_tables boolean NOT NULL DEFAULT true, low_stock_threshold numeric(12,2) NOT NULL DEFAULT 5, tax_rate numeric(7,3) NOT NULL DEFAULT 0, service_rate numeric(7,3) NOT NULL DEFAULT 0, receipt_footer text NOT NULL DEFAULT 'Thank you. Please come again.', created_at timestamptz NOT NULL DEFAULT now())",
  "CREATE TABLE IF NOT EXISTS restora_users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid NOT NULL REFERENCES restora_restaurants(id) ON DELETE CASCADE, name text NOT NULL, email text, username text NOT NULL, role text NOT NULL CHECK (role IN ('owner','admin','manager','waiter','kitchen','cashier')), password_hash text, pin_hash text, active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now())",
  "CREATE TABLE IF NOT EXISTS restora_login_attempts (username text PRIMARY KEY, attempts integer NOT NULL DEFAULT 0, window_started_at timestamptz NOT NULL DEFAULT now(), locked_until timestamptz)",
  "CREATE TABLE IF NOT EXISTS restora_nfc_cards (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid NOT NULL REFERENCES restora_restaurants(id) ON DELETE CASCADE, user_id uuid NOT NULL REFERENCES restora_users(id) ON DELETE CASCADE, token_hash text NOT NULL UNIQUE, active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz)",
  "CREATE INDEX IF NOT EXISTS restora_nfc_cards_user_idx ON restora_nfc_cards(restaurant_id,user_id) WHERE active=true",
  "CREATE TABLE IF NOT EXISTS restora_devices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid NOT NULL REFERENCES restora_restaurants(id) ON DELETE CASCADE, device_key_hash text NOT NULL, label text NOT NULL, device_type text NOT NULL DEFAULT 'shared' CHECK (device_type IN ('personal','shared','dedicated')), status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','revoked')), registered_by uuid REFERENCES restora_users(id) ON DELETE SET NULL, approved_by uuid REFERENCES restora_users(id) ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now(), approved_at timestamptz, last_seen_at timestamptz, UNIQUE(restaurant_id,device_key_hash))",
  "CREATE INDEX IF NOT EXISTS restora_devices_status_idx ON restora_devices(restaurant_id,status,created_at DESC)",
  "CREATE TABLE IF NOT EXISTS restora_device_policies (restaurant_id uuid PRIMARY KEY REFERENCES restora_restaurants(id) ON DELETE CASCADE, access_mode text NOT NULL DEFAULT 'hybrid' CHECK (access_mode IN ('dedicated','shared_pin','shared_nfc','hybrid','personal_phone')), allow_personal_devices boolean NOT NULL DEFAULT true, allow_shared_devices boolean NOT NULL DEFAULT true, require_pin_on_shared boolean NOT NULL DEFAULT true, nfc_enabled boolean NOT NULL DEFAULT true, idle_lock_minutes integer NOT NULL DEFAULT 5 CHECK (idle_lock_minutes BETWEEN 0 AND 120), session_timeout_minutes integer NOT NULL DEFAULT 480 CHECK (session_timeout_minutes BETWEEN 15 AND 1440), device_profiles jsonb NOT NULL DEFAULT '[]'::jsonb, role_preferences jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())",

  "ALTER TABLE restora_restaurants ADD COLUMN IF NOT EXISTS business_type text NOT NULL DEFAULT 'restaurant'",
  "ALTER TABLE restora_restaurants ADD COLUMN IF NOT EXISTS has_tables boolean NOT NULL DEFAULT true",
  "ALTER TABLE restora_restaurants ADD COLUMN IF NOT EXISTS prep_mode text NOT NULL DEFAULT 'made_to_order' CHECK (prep_mode IN ('made_to_order','pre_prepared'))",
  "ALTER TABLE restora_restaurants ADD COLUMN IF NOT EXISTS kitchen_output text NOT NULL DEFAULT 'screen' CHECK (kitchen_output IN ('screen','printer'))",
  "ALTER TABLE restora_restaurants ADD COLUMN IF NOT EXISTS low_stock_threshold numeric(12,2) NOT NULL DEFAULT 5",
  "DO $role_migration$ BEGIN ALTER TABLE restora_users DROP CONSTRAINT IF EXISTS restora_users_role_check; ALTER TABLE restora_users ADD CONSTRAINT restora_users_role_check CHECK (role IN ('owner','admin','manager','waiter','kitchen','cashier')); END $role_migration$",

  "CREATE UNIQUE INDEX IF NOT EXISTS restora_users_username_uq ON restora_users(restaurant_id, lower(username))",
  "CREATE UNIQUE INDEX IF NOT EXISTS restora_users_username_global_uq ON restora_users(lower(username))",
  "CREATE UNIQUE INDEX IF NOT EXISTS restora_users_email_global_uq ON restora_users(lower(email)) WHERE email IS NOT NULL",
  "CREATE UNIQUE INDEX IF NOT EXISTS restora_users_email_uq ON restora_users(restaurant_id, lower(email)) WHERE email IS NOT NULL",
  "CREATE TABLE IF NOT EXISTS restora_tables (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid NOT NULL REFERENCES restora_restaurants(id) ON DELETE CASCADE, label text NOT NULL, section text NOT NULL DEFAULT 'Main floor', seats integer NOT NULL DEFAULT 4, sort_order integer NOT NULL DEFAULT 0, active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now())",
  "CREATE TABLE IF NOT EXISTS restora_categories (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid NOT NULL REFERENCES restora_restaurants(id) ON DELETE CASCADE, name text NOT NULL, sort_order integer NOT NULL DEFAULT 0, active boolean NOT NULL DEFAULT true)",
  "CREATE TABLE IF NOT EXISTS restora_products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid NOT NULL REFERENCES restora_restaurants(id) ON DELETE CASCADE, category_id uuid REFERENCES restora_categories(id) ON DELETE SET NULL, name text NOT NULL, sku text NOT NULL DEFAULT '', price numeric(12,2) NOT NULL DEFAULT 0 CHECK (price >= 0), cost_price numeric(12,2) NOT NULL DEFAULT 0 CHECK (cost_price >= 0), batch_number text NOT NULL DEFAULT '', expires_on date, station text NOT NULL DEFAULT 'General', track_stock boolean NOT NULL DEFAULT false, stock_qty numeric(12,2) NOT NULL DEFAULT 0, available boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now())",
  "ALTER TABLE restora_products ADD COLUMN IF NOT EXISTS cost_price numeric(12,2) NOT NULL DEFAULT 0",
  "ALTER TABLE restora_products ADD COLUMN IF NOT EXISTS batch_number text NOT NULL DEFAULT ''",
  "ALTER TABLE restora_products ADD COLUMN IF NOT EXISTS expires_on date",
  "CREATE UNIQUE INDEX IF NOT EXISTS restora_categories_name_active_uq ON restora_categories(restaurant_id, lower(name)) WHERE active=true",
  "CREATE UNIQUE INDEX IF NOT EXISTS restora_tables_label_active_uq ON restora_tables(restaurant_id, lower(label)) WHERE active=true",
  "CREATE UNIQUE INDEX IF NOT EXISTS restora_products_sku_uq ON restora_products(restaurant_id, lower(sku)) WHERE sku<>''",
  "CREATE TABLE IF NOT EXISTS restora_stock_movements (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid NOT NULL REFERENCES restora_restaurants(id) ON DELETE CASCADE, product_id uuid REFERENCES restora_products(id) ON DELETE SET NULL, user_id uuid REFERENCES restora_users(id) ON DELETE SET NULL, movement_type text NOT NULL, quantity numeric(12,2) NOT NULL, reason text NOT NULL DEFAULT '', reference text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now())",
  "CREATE INDEX IF NOT EXISTS restora_stock_movements_time_idx ON restora_stock_movements(restaurant_id,created_at DESC)",
  "CREATE TABLE IF NOT EXISTS restora_orders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid NOT NULL REFERENCES restora_restaurants(id) ON DELETE CASCADE, table_id uuid REFERENCES restora_tables(id) ON DELETE SET NULL, order_type text NOT NULL DEFAULT 'dine_in' CHECK (order_type IN ('dine_in','takeaway','delivery')), customer_name text NOT NULL DEFAULT '', note text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'open', created_by uuid REFERENCES restora_users(id) ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz)",
  "CREATE TABLE IF NOT EXISTS restora_order_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES restora_orders(id) ON DELETE CASCADE, product_id uuid REFERENCES restora_products(id) ON DELETE SET NULL, name text NOT NULL, price numeric(12,2) NOT NULL, qty numeric(10,2) NOT NULL DEFAULT 1 CHECK (qty > 0), note text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','cooking','ready','served')), plate integer NOT NULL DEFAULT 1, paid boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now())",
  "CREATE TABLE IF NOT EXISTS restora_payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid NOT NULL REFERENCES restora_restaurants(id) ON DELETE CASCADE, order_id uuid NOT NULL REFERENCES restora_orders(id) ON DELETE RESTRICT, amount numeric(12,2) NOT NULL CHECK (amount >= 0), method text NOT NULL, breakdown jsonb NOT NULL DEFAULT '{}'::jsonb, discount numeric(12,2) NOT NULL DEFAULT 0, tip numeric(12,2) NOT NULL DEFAULT 0, tax_amount numeric(12,2) NOT NULL DEFAULT 0, service_amount numeric(12,2) NOT NULL DEFAULT 0, reference text NOT NULL DEFAULT '', created_by uuid REFERENCES restora_users(id) ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now())",
  "ALTER TABLE restora_payments ADD COLUMN IF NOT EXISTS tax_amount numeric(12,2) NOT NULL DEFAULT 0",
  "ALTER TABLE restora_payments ADD COLUMN IF NOT EXISTS service_amount numeric(12,2) NOT NULL DEFAULT 0",
  "CREATE TABLE IF NOT EXISTS restora_payment_allocations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payment_id uuid NOT NULL REFERENCES restora_payments(id) ON DELETE CASCADE, order_item_id uuid NOT NULL REFERENCES restora_order_items(id) ON DELETE RESTRICT, amount numeric(12,2) NOT NULL)",
  "CREATE TABLE IF NOT EXISTS restora_shifts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid NOT NULL REFERENCES restora_restaurants(id) ON DELETE CASCADE, opened_by uuid REFERENCES restora_users(id) ON DELETE SET NULL, closed_by uuid REFERENCES restora_users(id) ON DELETE SET NULL, opened_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz, expected_cash numeric(12,2) NOT NULL DEFAULT 0, counted_cash numeric(12,2) NOT NULL DEFAULT 0, expected_transfer numeric(12,2) NOT NULL DEFAULT 0, counted_transfer numeric(12,2) NOT NULL DEFAULT 0, expected_pos numeric(12,2) NOT NULL DEFAULT 0, counted_pos numeric(12,2) NOT NULL DEFAULT 0, note text NOT NULL DEFAULT '')",
  "CREATE UNIQUE INDEX IF NOT EXISTS restora_one_open_shift_uq ON restora_shifts(restaurant_id) WHERE closed_at IS NULL",
  "CREATE TABLE IF NOT EXISTS restora_audit_events (id bigserial PRIMARY KEY, restaurant_id uuid NOT NULL REFERENCES restora_restaurants(id) ON DELETE CASCADE, user_id uuid REFERENCES restora_users(id) ON DELETE SET NULL, action text NOT NULL, entity text NOT NULL, entity_id text NOT NULL DEFAULT '', details jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now())",
  "CREATE INDEX IF NOT EXISTS restora_orders_open_idx ON restora_orders(restaurant_id, closed_at, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS restora_items_order_idx ON restora_order_items(order_id, created_at)",
  "CREATE INDEX IF NOT EXISTS restora_payments_time_idx ON restora_payments(restaurant_id, created_at DESC)",
  "CREATE UNIQUE INDEX IF NOT EXISTS restora_one_open_shift_uq ON restora_shifts(restaurant_id) WHERE closed_at IS NULL"
];

export function getPool() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not configured. Connect your Neon PostgreSQL database in Vercel.");
  if (!global.restoraPool) {
    const connectionUrl = new URL(process.env.DATABASE_URL);
    const localDatabase = ["localhost","127.0.0.1"].includes(connectionUrl.hostname);
    if (!localDatabase) connectionUrl.searchParams.set("sslmode","verify-full");
    global.restoraPool = new Pool({
      connectionString: connectionUrl.toString(),
      max: 5,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000
    });
  }
  return global.restoraPool;
}

let schemaPromise: Promise<void> | null = null;
export async function initSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const pool = getPool();
      for (const statement of schema) await pool.query(statement);
    })().catch((error) => {
      schemaPromise = null;
      throw error;
    });
  }
  return schemaPromise;
}

export async function query<T extends QueryResultRow = QueryResultRow>(text: string, values: unknown[] = []) {
  return getPool().query<T>(text, values);
}

export async function transaction<T>(fn: (client: PoolClient) => Promise<T>) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const secret = () => {
  const value = process.env.AUTH_SECRET;
  if (!value || value.length < 32) throw new Error("AUTH_SECRET must contain at least 32 characters.");
  return new TextEncoder().encode(value);
};

export async function issueSession(user: { id: string; restaurant_id: string; role: string; name: string }) {
  return new SignJWT({ restaurantId: user.restaurant_id, role: user.role, name: user.name })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime("12h")
    .sign(secret());
}

export async function readSession(request: Request) {
  const cookie = request.headers.get("cookie") || "";
  const entry = cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith("restora_session="));
  if (!entry) return null;
  try {
    const token = decodeURIComponent(entry.slice("restora_session=".length));
    const { payload } = await jwtVerify(token, secret(), { algorithms: ["HS256"] });
    if (!payload.sub || typeof payload.restaurantId !== "string" || typeof payload.role !== "string") return null;
    return { id: payload.sub, restaurantId: payload.restaurantId, role: payload.role, name: String(payload.name || "Staff") };
  } catch {
    return null;
  }
}

export function sessionCookie(token: string, clear = false) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return "restora_session=" + (clear ? "" : encodeURIComponent(token)) + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + (clear ? "0" : "43200") + secure;
}
export const hashSecret = (value: string) => bcrypt.hash(value, 12);
export const compareSecret = (value: string, hash: string) => bcrypt.compare(value, hash);
