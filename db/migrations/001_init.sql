-- 001_init.sql — Phase 1 backend foundation (ARCHITECTURE.md §6.2).
-- Creates 13 of the 14 tables plus schema_migrations, rate_limits and the
-- password_resets.purpose column (see DEVIATIONS note in README.md).
-- The chapters table is 002_chapters.sql; the least-privilege app role is
-- 003_roles.sql. Apply with scripts/migrate.mjs. Never edit after applying.
-- Idempotent: every statement uses IF NOT EXISTS / ON CONFLICT, so
-- re-running the migration is a no-op.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- Users. Email is stored lower-cased by the application; the UNIQUE
-- constraint is on the stored value. Passwords are scrypt hashes only
-- (api/_lib/passwords.js); a NULL password_hash means "no password set yet"
-- (owner account before first-setup completion). Never store plain text.
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text,
  display_name text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'owner')),
  email_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_sign_in_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);
CREATE INDEX IF NOT EXISTS idx_users_role ON users (role);

-- Server-side sessions. Only the SHA-256 hash of the random token is stored;
-- the raw token is never written to the database or any log.
CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  user_agent text,
  ip inet
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);

-- Products. Exactly one product at launch: all-phases-2-20, 99900 paise.
-- The price is read from this table by the server, never from the browser.
CREATE TABLE IF NOT EXISTS products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  price_paise integer NOT NULL CHECK (price_paise > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  description text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One row per checkout attempt. razorpay_order_id is unique so a repeated
-- order creation can never create a second order row for the same Razorpay order.
CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products (id),
  razorpay_order_id text UNIQUE,
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  currency text NOT NULL DEFAULT 'INR',
  status text NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'paid', 'failed', 'refunded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders (user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders (status);

-- One row per Razorpay payment. razorpay_payment_id is unique: a replayed
-- webhook for the same payment can never be recorded twice.
CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  razorpay_payment_id text UNIQUE,
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  method text,
  status text NOT NULL DEFAULT 'captured'
    CHECK (status IN ('captured', 'failed', 'refunded')),
  raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments (order_id);

-- Entitlements. The entitlement check reads this table. The partial unique
-- index means one user + one product can have at most one ACTIVE unlock.
CREATE TABLE IF NOT EXISTS unlocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products (id),
  order_id uuid REFERENCES orders (id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  granted_by text NOT NULL DEFAULT 'payment' CHECK (granted_by IN ('payment', 'admin')),
  revoked_at timestamptz,
  revoked_reason text
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_unlocks_active_unique
  ON unlocks (user_id, product_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_unlocks_user_id ON unlocks (user_id);

-- Progress: mirrors localStorage key lpa-phase1-preview-v132 (done list).
-- One row per completed chapter per user. The key is never renamed.
CREATE TABLE IF NOT EXISTS progress (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  chapter_no integer NOT NULL CHECK (chapter_no BETWEEN 1 AND 200),
  completed boolean NOT NULL DEFAULT true,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, chapter_no)
);

-- Bookmarks: mirrors localStorage key lpa-bookmarks.
CREATE TABLE IF NOT EXISTS bookmarks (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  chapter_no integer NOT NULL CHECK (chapter_no BETWEEN 1 AND 200),
  section_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, chapter_no, section_id)
);

-- Notes: mirrors localStorage key lpa-notes. One note per chapter per user.
CREATE TABLE IF NOT EXISTS notes (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  chapter_no integer NOT NULL CHECK (chapter_no BETWEEN 1 AND 200),
  body text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, chapter_no)
);

-- Study stats: mirrors localStorage key lpa-civil-study-v1 (per-day seconds).
-- Streaks and goals are computed from this, never stored as magic numbers.
CREATE TABLE IF NOT EXISTS study_stats (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day date NOT NULL,
  seconds_studied integer NOT NULL DEFAULT 0 CHECK (seconds_studied >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day)
);

-- Single-use tokens. purpose distinguishes the three uses:
-- 'verify' (email verification, 24h), 'reset' (password reset, 1h),
-- 'setup' (first-owner setup, 24h). Only the SHA-256 hash is stored.
CREATE TABLE IF NOT EXISTS password_resets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose text NOT NULL DEFAULT 'reset' CHECK (purpose IN ('verify', 'reset', 'setup')),
  token_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_password_resets_token_hash ON password_resets (token_hash);
CREATE INDEX IF NOT EXISTS idx_password_resets_user_id ON password_resets (user_id);

-- Backs the sign-in lockout (ARCHITECTURE.md §7.1). Old rows are pruned daily.
CREATE TABLE IF NOT EXISTS login_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  ip inet,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  success boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_email_time ON login_attempts (email, attempted_at);
CREATE INDEX IF NOT EXISTS idx_login_attempts_ip_time ON login_attempts (ip, attempted_at);

-- Append-only audit log. Every admin action, unlock grant/revoke, refund and
-- failed signature verification writes a row. Nobody edits it through the app.
CREATE TABLE IF NOT EXISTS audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  action text NOT NULL,
  target_type text,
  target_id text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_log_action_time ON audit_log (action, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_log_actor ON audit_log (actor_user_id);

-- DB-backed rate-limit counters (ARCHITECTURE.md §7.1, §9.5). Serverless
-- functions share no memory, so counters must live in the database.
-- key examples: "user:<uuid>:me" or "ip:<ip>:content". One row per key per
-- window; windows are fixed 60-second buckets.
CREATE TABLE IF NOT EXISTS rate_limits (
  key text NOT NULL,
  window_start timestamptz NOT NULL,
  count integer NOT NULL DEFAULT 1 CHECK (count >= 0),
  PRIMARY KEY (key, window_start)
);
