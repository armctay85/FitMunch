'use strict';
/**
 * Self-healing schema migration.
 *
 * Runs `CREATE TABLE IF NOT EXISTS` for the full FitMunch schema against the
 * live DATABASE_URL. This fixes environments where some tables (e.g.
 * user_profiles) were never created, without needing to know the connection
 * string out-of-band. Idempotent and cached — only runs once per process.
 *
 * Column names mirror shared/schema.js exactly so Drizzle queries line up.
 */

const { Pool } = require('pg');
const pgSsl = require('./pg-ssl');

let _pool = null;
function getPool() {
  if (_pool) return _pool;
  if (!process.env.DATABASE_URL) return null;
  _pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    // DATABASE_SSL=0 is the local and CI Postgres (no TLS). Production leaves it unset.
    ssl: pgSsl(),
    // Not on the receipt-scan user read (that skips ensureSchema). A failed
    // smoke scan may read vision_diag here, and that read races at 400ms, so
    // the response does not wait out this ceiling. Was 15s connect + 30s
    // statement. Ceiling is now 3s connect + 8s statement.
    connectionTimeoutMillis: 3000,
    statement_timeout: 8000,
    allowExitOnIdle: true,
  });
  return _pool;
}

const DDL = `
DO $$ BEGIN CREATE EXTENSION IF NOT EXISTS pgcrypto; EXCEPTION WHEN OTHERS THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ,
  email_verified BOOLEAN DEFAULT FALSE,
  subscription_tier VARCHAR(50) DEFAULT 'free',
  subscription_expires_at TIMESTAMPTZ,
  stripe_customer_id VARCHAR(255),
  settings JSONB DEFAULT '{}'::jsonb,
  profile_image TEXT
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT DEFAULT 'client';
-- Existing installs may still have DEFAULT 'pt' from older migrate; force consumer-first.
ALTER TABLE users ALTER COLUMN role SET DEFAULT 'client';
ALTER TABLE users ADD COLUMN IF NOT EXISTS pt_id UUID;
-- One Stripe customer id per row. Existing duplicates must not fail boot.
DO $$
DECLARE
  dup_count integer;
BEGIN
  SELECT COUNT(*) INTO dup_count FROM (
    SELECT stripe_customer_id
    FROM users
    WHERE stripe_customer_id IS NOT NULL AND btrim(stripe_customer_id) <> ''
    GROUP BY stripe_customer_id
    HAVING COUNT(*) > 1
  ) d;
  IF dup_count > 0 THEN
    RAISE WARNING 'users.stripe_customer_id has duplicates; unique index not created';
    RETURN;
  END IF;
  CREATE UNIQUE INDEX IF NOT EXISTS users_stripe_customer_id_uidx
    ON users (stripe_customer_id)
    WHERE stripe_customer_id IS NOT NULL AND stripe_customer_id <> '';
EXCEPTION
  WHEN unique_violation THEN
    RAISE WARNING 'users.stripe_customer_id has duplicates; unique index not created';
  WHEN OTHERS THEN
    RAISE WARNING 'users.stripe_customer_id unique index skipped: %', SQLERRM;
END $$;

CREATE TABLE IF NOT EXISTS user_profiles (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  height REAL,
  weight REAL,
  age INTEGER,
  gender VARCHAR(20),
  activity_level VARCHAR(50),
  fitness_goal VARCHAR(100),
  dietary_preferences JSONB DEFAULT '[]'::jsonb,
  allergies JSONB DEFAULT '[]'::jsonb,
  target_calories INTEGER DEFAULT 2000,
  target_steps INTEGER DEFAULT 10000,
  target_protein INTEGER,
  target_carbs INTEGER,
  target_fat INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS meal_logs (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TIMESTAMPTZ NOT NULL DEFAULT now(),
  meal_type VARCHAR(50) NOT NULL,
  food_name TEXT NOT NULL,
  calories INTEGER NOT NULL,
  protein REAL DEFAULT 0,
  carbs REAL DEFAULT 0,
  fat REAL DEFAULT 0,
  fiber REAL DEFAULT 0,
  serving_size TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workout_logs (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TIMESTAMPTZ NOT NULL DEFAULT now(),
  workout_type VARCHAR(100) NOT NULL,
  duration INTEGER,
  calories_burned INTEGER,
  exercises JSONB DEFAULT '[]'::jsonb,
  notes TEXT,
  rating INTEGER,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS progress_logs (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TIMESTAMPTZ NOT NULL DEFAULT now(),
  weight REAL,
  body_fat_percentage REAL,
  measurements JSONB DEFAULT '{}'::jsonb,
  photos JSONB DEFAULT '[]'::jsonb,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS meal_plans (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  goal_type VARCHAR(50),
  meals JSONB NOT NULL DEFAULT '{}'::jsonb,
  total_calories INTEGER,
  total_protein REAL,
  total_carbs REAL,
  total_fat REAL,
  is_active BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- An edited "Your first week" is kept. A later onboarding pass saves a new row.
ALTER TABLE meal_plans ADD COLUMN IF NOT EXISTS user_edited BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS workout_plans (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  level VARCHAR(50),
  frequency INTEGER,
  workouts JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Owner's original program title. The name column stays stripped of angle
-- brackets so a plan assigned to someone else cannot carry markup.
ALTER TABLE workout_plans ADD COLUMN IF NOT EXISTS owner_title TEXT;

CREATE TABLE IF NOT EXISTS achievements (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  achievement_type VARCHAR(100) NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  icon TEXT,
  earned_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS analytics_events (
  id SERIAL PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  event_type VARCHAR(100) NOT NULL,
  event_data JSONB DEFAULT '{}'::jsonb,
  session_id VARCHAR(255),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One activation row per user per event. A repeat webhook, meal log, or
-- API call inserts nothing (ON CONFLICT DO NOTHING).
CREATE TABLE IF NOT EXISTS activation_events (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_name VARCHAR(64) NOT NULL,
  source VARCHAR(64) NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT activation_events_user_event_key UNIQUE (user_id, event_name),
  CONSTRAINT activation_events_name_chk CHECK (
    event_name IN ('trial_started', 'first_meal_logged', 'day7_return')
  )
);

CREATE TABLE IF NOT EXISTS client_invitations (
  id SERIAL PRIMARY KEY,
  pt_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email VARCHAR(255),
  token VARCHAR(64) NOT NULL UNIQUE,
  accepted BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS pt_clients (
  id SERIAL PRIMARY KEY,
  pt_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status VARCHAR(20) DEFAULT 'active',
  phase VARCHAR(50),
  notes TEXT,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Heal legacy pt_clients shapes (some envs only had pt_id/client_id/status).
ALTER TABLE pt_clients ADD COLUMN IF NOT EXISTS phase VARCHAR(50);
ALTER TABLE pt_clients ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE pt_clients ADD COLUMN IF NOT EXISTS joined_at TIMESTAMPTZ DEFAULT now();
ALTER TABLE pt_clients ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT 'active';

CREATE TABLE IF NOT EXISTS shopping_lists (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  meal_plan_id INTEGER REFERENCES meal_plans(id),
  name TEXT NOT NULL,
  items JSONB DEFAULT '[]'::jsonb,
  completed BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS favourites (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_type VARCHAR(50) NOT NULL,
  item_id TEXT NOT NULL,
  item_data JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS favourites_user_type_item_uidx
  ON favourites (user_id, item_type, item_id);

CREATE TABLE IF NOT EXISTS pt_referrals (
  id SERIAL PRIMARY KEY,
  pt_id UUID UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT UNIQUE NOT NULL,
  uses INTEGER DEFAULT 0,
  credits INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);
-- One claim per code and claimer. A second claim inserts nothing and credits nothing.
CREATE TABLE IF NOT EXISTS pt_referral_claims (
  code TEXT NOT NULL,
  claimer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (code, claimer_id)
);
-- A table created out of band has no key. Dedupe by normalised code, then add one.
-- Null codes are not duplicates of each other and are left in place. Safe to run again.

CREATE TABLE IF NOT EXISTS plan_assignments (
  id SERIAL PRIMARY KEY,
  pt_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_type VARCHAR(20) NOT NULL,
  plan_id INTEGER NOT NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  active BOOLEAN DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS ai_usage_monthly (
  user_id TEXT NOT NULL,
  month TEXT NOT NULL,
  feature TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, month, feature)
);

-- FM-01 r5: one row per AI meal-week request. live_key is the user id while the job is pending and NULL once it
-- finishes, so the database allows one live job per user. request_key makes a retried tap return the same job.
-- A credit is written in the same transaction that sets status to delivered (lib/meal-plan-job.js).
CREATE TABLE IF NOT EXISTS meal_plan_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL,
  live_key TEXT UNIQUE,
  request_key TEXT NOT NULL,
  week_start DATE NOT NULL,
  plan JSONB,
  notice TEXT,
  provider TEXT,
  billed_at TIMESTAMPTZ,
  acked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, request_key)
);

CREATE TABLE IF NOT EXISTS password_resets (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_password_resets_hash ON password_resets(token_hash);

-- Email confirmation links: random single-use tokens, stored as SHA-256 only.
CREATE TABLE IF NOT EXISTS email_verifications (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_verifications_user ON email_verifications(user_id);

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS coach_branding (
  pt_id TEXT PRIMARY KEY,
  practice_name TEXT,
  accent TEXT,
  logo_data_url TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS coach_plans (
  id TEXT PRIMARY KEY,
  pt_id TEXT NOT NULL,
  client_id TEXT,
  client_label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  token TEXT UNIQUE,
  payload JSONB NOT NULL,
  sent_at TIMESTAMPTZ,
  viewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS coach_plans_pt_idx ON coach_plans (pt_id);

CREATE TABLE IF NOT EXISTS stripe_events (
  event_id TEXT PRIMARY KEY,
  type TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS stripe_events_received_idx ON stripe_events (received_at);

CREATE TABLE IF NOT EXISTS stripe_welcome_sends (
  send_key TEXT PRIMARY KEY,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'sent',
  claimed_at TIMESTAMPTZ,
  claim_token TEXT
);
-- Existing welcome rows stay sent. Notification claims set status to pending.
-- claim_token is the current holder. A stale takeover changes it, so the
-- previous holder cannot mark sent or delete the row.
ALTER TABLE stripe_welcome_sends ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'sent';
ALTER TABLE stripe_welcome_sends ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
ALTER TABLE stripe_welcome_sends ADD COLUMN IF NOT EXISTS claim_token TEXT;

CREATE TABLE IF NOT EXISTS stripe_claim_tokens (
  token_hash TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  used_at TIMESTAMPTZ,
  user_id TEXT
);

-- Shared fixed-window rate limits (claim-resend per IP and per email).
-- key_hash is SHA-256 of scope and key, so no IP or email is stored.
CREATE TABLE IF NOT EXISTS rate_limit_counters (
  scope TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (scope, key_hash, window_start)
);
CREATE INDEX IF NOT EXISTS rate_limit_counters_expires_idx ON rate_limit_counters (expires_at);

-- WEBHOOK_RETRY count per Stripe event, so repeated retries raise one alert.
CREATE TABLE IF NOT EXISTS stripe_webhook_retries (
  event_id TEXT PRIMARY KEY,
  event_type TEXT,
  retries INTEGER NOT NULL DEFAULT 0,
  first_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  alerted_at TIMESTAMPTZ
);

-- One dry-run retention or win-back row per send key
-- (user, threshold, Sydney streak start). A second pass does not queue again.
CREATE TABLE IF NOT EXISTS retention_nudge_sends (
  send_key TEXT PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  threshold_days INTEGER,
  streak_start DATE,
  sydney_day DATE,
  status TEXT NOT NULL DEFAULT 'logged',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS retention_nudge_sends_user_day_idx
  ON retention_nudge_sends (user_id, sydney_day);

-- Rolling receipt-vision diagnostic. One row, last 20 attempts, no keys or images.
CREATE TABLE IF NOT EXISTS vision_diag (
  id TEXT PRIMARY KEY,
  attempts JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Help-centre form. One row per accepted submit. Statuses are sent or failed.
CREATE TABLE IF NOT EXISTS support_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  email TEXT NOT NULL,
  name TEXT,
  subject TEXT,
  message TEXT NOT NULL,
  forward_status TEXT NOT NULL,
  ack_status TEXT NOT NULL,
  forward_provider_id TEXT,
  topic VARCHAR(20),
  user_id UUID,
  resend_id TEXT,
  team_sent_at TIMESTAMPTZ,
  receipt_sent_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS support_messages_created_idx ON support_messages (created_at);
CREATE TABLE IF NOT EXISTS user_item_prices (id BIGSERIAL PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, item_key TEXT NOT NULL, item_name TEXT NOT NULL, price_cents INTEGER, quantity_label TEXT, unit_price_cents INTEGER, receipt_date DATE NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS user_item_prices_user_item_date_idx ON user_item_prices (user_id, item_key, receipt_date DESC);
CREATE TABLE IF NOT EXISTS user_pantry (id BIGSERIAL PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, item_key TEXT NOT NULL, item_name TEXT NOT NULL, in_pantry BOOLEAN NOT NULL DEFAULT true, source TEXT NOT NULL DEFAULT 'manual', updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (user_id, item_key));

-- Commitment programs (streaks A1). Additive. Everything cascades from users.
CREATE TABLE IF NOT EXISTS commitment_programs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  length_weeks SMALLINT NOT NULL CHECK (length_weeks IN (4, 12)),
  timezone TEXT NOT NULL DEFAULT 'Australia/Melbourne',
  warm_up_start DATE,
  start_week DATE NOT NULL CHECK (EXTRACT(ISODOW FROM start_week) = 1),
  status TEXT NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming', 'active', 'completed', 'ended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS commitment_programs_one_open_uidx
  ON commitment_programs (user_id) WHERE status IN ('upcoming', 'active');
CREATE INDEX IF NOT EXISTS commitment_programs_user_idx ON commitment_programs (user_id, start_week DESC);
CREATE TABLE IF NOT EXISTS commitment_weeks (
  program_id UUID NOT NULL REFERENCES commitment_programs(id) ON DELETE CASCADE,
  week_start DATE NOT NULL CHECK (EXTRACT(ISODOW FROM week_start) = 1),
  target_n SMALLINT NOT NULL CHECK (target_n BETWEEN 1 AND 7),
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'kept', 'grace', 'missed', 'paused')),
  counted_sessions SMALLINT NOT NULL DEFAULT 0,
  finalised_at TIMESTAMPTZ,
  PRIMARY KEY (program_id, week_start)
);
CREATE TABLE IF NOT EXISTS commitment_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  program_id UUID NOT NULL REFERENCES commitment_programs(id) ON DELETE CASCADE,
  local_date DATE NOT NULL,
  activity_type TEXT NOT NULL,
  duration_min INTEGER NOT NULL CHECK (duration_min >= 10),
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'health')),
  dedupe_key TEXT NOT NULL,
  linked_manual BOOLEAN NOT NULL DEFAULT FALSE,
  is_primary BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  UNIQUE (user_id, dedupe_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS commitment_sessions_one_primary_day_uidx
  ON commitment_sessions (user_id, local_date) WHERE is_primary AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS commitment_sessions_program_idx ON commitment_sessions (program_id, local_date);
CREATE TABLE IF NOT EXISTS user_badges (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge_key TEXT NOT NULL,
  earned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  seen_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, badge_key)
);
CREATE TABLE IF NOT EXISTS commitment_shares (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  coach_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  consent_version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, coach_user_id)
);
`;

const STRIPE_CUSTOMER_INDEX = 'users_stripe_customer_id_uidx';

/**
 * The DO block above only RAISEs a WARNING when duplicates stop the unique
 * index, and Postgres notices never reach the app log. Check for the index
 * and shout if it is missing, with the duplicate count (no ids or emails).
 */
async function checkStripeCustomerIndex(query) {
  try {
    const found = await query(
      'SELECT 1 FROM pg_indexes WHERE indexname = $1 LIMIT 1',
      [STRIPE_CUSTOMER_INDEX]
    );
    if (found && found.rows && found.rows.length) return { ok: true, duplicates: 0 };
    const dup = await query(
      `SELECT COUNT(*)::int AS n FROM (
         SELECT stripe_customer_id FROM users
         WHERE stripe_customer_id IS NOT NULL AND btrim(stripe_customer_id) <> ''
         GROUP BY stripe_customer_id HAVING COUNT(*) > 1
       ) d`
    );
    const duplicates = Number(dup && dup.rows && dup.rows[0] && dup.rows[0].n) || 0;
    console.error(
      `[db-migrate] STRIPE_CUSTOMER_INDEX_MISSING: ${STRIPE_CUSTOMER_INDEX} was not created; ` +
      `duplicate stripe_customer_id groups=${duplicates}. One Stripe customer can sit on two accounts until this is fixed.`
    );
    return { ok: false, duplicates };
  } catch (err) {
    console.error('[db-migrate] STRIPE_CUSTOMER_INDEX_CHECK_FAILED:', err && err.code);
    return { ok: false, duplicates: null };
  }
}

let _promise = null;
/** Idempotent, cached. Resolves true on success, false if no DB or failure. */
function ensureSchema() {
  if (_promise) return _promise;
  const pool = getPool();
  if (!pool) return Promise.resolve(false);
  _promise = pool
    .query(DDL + CLAIMS_HEAL)
    .then(async () => {
      try {
        const { scheduleSecurityBoot } = require('./security-boot');
        await scheduleSecurityBoot((sql, params) => pool.query(sql, params));
      } catch (err) {
        console.error('[db-migrate] security boot failed:', err.message);
      }
      await checkStripeCustomerIndex((sql, params) => pool.query(sql, params));
      console.log('[db-migrate] schema ensured');
      return true;
    })
    .catch((err) => {
      console.error('[db-migrate] failed:', err.message);
      _promise = null; // allow retry on next call
      return false;
    });
  return _promise;
}

/** Tests only. Closes the migrate pool so the next file does not inherit its clients. */
async function endPoolForTests() {
  const p = _pool;
  _pool = null;
  _promise = null;
  if (p && typeof p.end === 'function') {
    try { await p.end(); } catch (_) { /* already closed */ }
  }
}

async function _endPoolForTests() {
  const pool = _pool;
  _pool = null;
  _promise = null;
  if (pool && typeof pool.end === 'function') await pool.end();
}

// Keeps the earliest row for each upper(trim(code)), claimer_id. Null codes are skipped.
const CLAIMS_HEAL = `
ALTER TABLE pt_referral_claims ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now();
UPDATE pt_referral_claims
  SET code = upper(btrim(normalize(code, NFKC)))
  WHERE code IS NOT NULL;
WITH ranked AS (
  SELECT ctid,
         row_number() OVER (
           PARTITION BY upper(btrim(normalize(code, NFKC))), claimer_id
           ORDER BY created_at ASC NULLS LAST, ctid
         ) AS n
  FROM pt_referral_claims
  WHERE code IS NOT NULL
)
DELETE FROM pt_referral_claims
WHERE ctid IN (SELECT ctid FROM ranked WHERE n > 1);
DROP INDEX IF EXISTS pt_referral_claims_norm_uidx;
CREATE UNIQUE INDEX pt_referral_claims_norm_uidx
  ON pt_referral_claims (upper(btrim(normalize(code, NFKC))), claimer_id);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = current_schema()
      AND t.relname = 'pt_referral_claims'
      AND c.contype IN ('p', 'u')
      AND (
        SELECT array_agg(a.attname::text ORDER BY k.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
      ) = ARRAY['code', 'claimer_id']
  ) THEN
    ALTER TABLE pt_referral_claims
      ADD CONSTRAINT pt_referral_claims_code_claimer_key UNIQUE (code, claimer_id);
  END IF;
END $$;
`;

module.exports = { ensureSchema, getPool, endPoolForTests, checkStripeCustomerIndex, STRIPE_CUSTOMER_INDEX, DDL: DDL + CLAIMS_HEAL, CLAIMS_HEAL, _endPoolForTests };
