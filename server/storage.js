// FitMunch Database Storage Layer
const { drizzle } = require('drizzle-orm/node-postgres');
const { eq, and, gte, lte, desc, sql } = require('drizzle-orm');
const { Pool } = require('pg');
const pgSsl = require('../lib/pg-ssl');
const schema = require('../shared/schema.js');
const { summarizeFunnel } = require('../lib/funnel-events');

// Initialize PostgreSQL connection pool
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: pgSsl(),
  max: 20, // Maximum number of clients in the pool
  idleTimeoutMillis: 30000, // Close idle clients after 30 seconds
  // Receipt scan reads the user here before vision. Vision's worst case is
  // 45s + 20s. maxDuration is 90s, so 30s connect + 60s statement does not fit.
  connectionTimeoutMillis: 5000,
  statement_timeout: 8000,
  // An idle client must not hold the process open after tests. The server
  // stays up on its listen socket.
  allowExitOnIdle: true,
});

// Initialize Drizzle ORM
const db = drizzle(pool, { schema });

// Self-healing schema — ensures all tables exist on first DB use (cached).
const { ensureSchema } = require('../lib/db-migrate');

// User operations
async function createUser(email, name, passwordHash, extras = {}) {
  await ensureSchema();
  const [user] = await db.insert(schema.users).values({
    email,
    name,
    passwordHash,
  }).returning();
  // Role/pt_id are raw SQL columns (not in drizzle schema yet) — set immediately after insert.
  if (extras.role || extras.ptId != null || extras.trialExpiresAt) {
    await pool.query(
      `UPDATE users SET
         role = COALESCE($1, role),
         pt_id = COALESCE($2, pt_id),
         subscription_expires_at = COALESCE($3, subscription_expires_at),
         updated_at = NOW()
       WHERE id = $4`,
      [extras.role || null, extras.ptId || null, extras.trialExpiresAt || null, user.id]
    );
    if (extras.role) user.role = extras.role;
  }
  return user;
}

async function getUserByEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return undefined;
  await ensureSchema();
  const [user] = await db.select().from(schema.users).where(
    sql`lower(trim(${schema.users.email})) = ${normalized}`
  );
  return user;
}

async function getUserById(id, opts) {
  // Receipt scan passes ensureSchema:false. The migrate pool is not on that
  // hot path; login has already created the tables.
  if (!opts || opts.ensureSchema !== false) await ensureSchema();
  const run = () => db.select().from(schema.users).where(eq(schema.users.id, id));
  let rows;
  try {
    rows = await run();
  } catch (err) {
    // Hot reads skip the DDL; a missing table or column self-heals once.
    // drizzle-orm wraps Postgres errors in DrizzleQueryError, so the SQLSTATE is on err.cause.code.
    const pgCode = err && (err.code || (err.cause && err.cause.code));
    if (opts && opts.ensureSchema === false && (pgCode === '42P01' || pgCode === '42703')) {
      await ensureSchema();
      rows = await run();
    } else throw err;
  }
  return rows[0];
}

async function setAIDataConsent(userId, allowed) {
  const { mergeChoice } = require('../lib/ai-data-consent');
  const user = await getUserById(userId);
  if (!user) return null;
  const settings = mergeChoice(user.settings, allowed);
  if (settings.aiDataConsent !== true) delete settings.weeklyReview;
  await db.update(schema.users)
    .set({
      settings,
      updatedAt: new Date(),
    })
    .where(eq(schema.users.id, userId));
  return settings.aiDataConsent === true;
}

async function updateUserSubscription(userId, tier, expiresAt) {
  await db.update(schema.users)
    .set({ 
      subscriptionTier: tier,
      subscriptionExpiresAt: expiresAt,
      updatedAt: new Date(),
    })
    .where(eq(schema.users.id, userId));
}

// Quiet comp. Stored tier stays 'free'. Premium access lasts until
// settings.compPremiumUntil, then drops on the next read. No cron, email, or Stripe.
// Do not read subscriptionExpiresAt here: RevenueCat and Stripe sync do not refresh it,
// so a paying user would look expired.
function readUserSettings(user) {
  const raw = user && user.settings;
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }
  return typeof raw === 'object' ? raw : {};
}

// Coach tier lives on settings.coach. Consumer subscription_tier stays untouched.
async function updateUserCoachBilling(userId, coach, existingSettings) {
  const settings = { ...readUserSettings({ settings: existingSettings }) };
  settings.coach = {
    tier: coach && coach.tier ? coach.tier : 'cancelled',
    plan: coach && coach.plan ? coach.plan : null,
    priceId: coach && coach.priceId ? coach.priceId : null,
    subscriptionId: coach && coach.subscriptionId ? coach.subscriptionId : null,
    updatedAt: new Date().toISOString(),
  };
  await db.update(schema.users)
    .set({
      settings,
      updatedAt: new Date(),
    })
    .where(eq(schema.users.id, userId));
  // A confirmed Coach subscription (trial or active) makes the account a trainer.
  if (settings.coach.tier === 'trial' || settings.coach.tier === 'active') {
    await promoteUserToPt(userId);
  }
  return settings.coach;
}

// Promote a client (or unset role) to 'pt'. Never demotes: pt, admin and any other role are left alone.
// role is a raw SQL column (not in the drizzle schema), so this goes through the pool.
async function promoteUserToPt(userId) {
  const result = await pool.query(
    `UPDATE users SET role = 'pt', updated_at = NOW()
     WHERE id = $1 AND (role IS NULL OR role = 'client')`,
    [userId]
  );
  return (result && result.rowCount) > 0;
}

const memoryConsumerBilling = new Map();

function consumerBillingSnapshot(billing) {
  const status = billing && typeof billing.status === 'string' ? billing.status : '';
  const trialEnd = billing && typeof billing.trialEnd === 'string' ? billing.trialEnd : null;
  return {
    status: status || 'free',
    trialEnd: trialEnd || null,
  };
}

function consumerBillingFromUser(user) {
  const stored = readUserSettings(user).consumerBilling;
  if (stored && typeof stored === 'object' && stored.status) return consumerBillingSnapshot(stored);
  if (user && user.id && memoryConsumerBilling.has(String(user.id))) {
    return memoryConsumerBilling.get(String(user.id));
  }
  return { status: '', trialEnd: null };
}

// Trial banner data. settings.consumerBilling only. The subscription id stays
// in the email claim row, not on the user. No database: the memory map is
// what tests read. A database error must not fail the webhook or sync.
async function rememberConsumerBilling(userId, billing) {
  if (!userId) return null;
  const snapshot = consumerBillingSnapshot(billing);
  memoryConsumerBilling.set(String(userId), snapshot);
  if (!process.env.DATABASE_URL) return snapshot;
  try {
    const user = await getUserById(userId);
    if (!user) return snapshot;
    const settings = { ...readUserSettings(user), consumerBilling: snapshot };
    await db.update(schema.users)
      .set({ settings, updatedAt: new Date() })
      .where(eq(schema.users.id, userId));
  } catch (err) {
    console.error('[billing] trial snapshot failed');
  }
  return snapshot;
}

function futureInstant(raw) {
  if (!raw) return false;
  const until = raw instanceof Date ? raw : new Date(raw);
  return !Number.isNaN(until.getTime()) && until.getTime() > Date.now();
}

// Sandbox (TestFlight, App Review) RevenueCat purchases never touch the Stripe
// tier or billing fields. They only set settings.sandboxPremiumUntil, which ends
// at read time like compPremiumUntil. A null untilMs clears it.
async function setSandboxPremiumUntil(userId, untilMs) {
  if (!userId) return;
  if (Number.isFinite(untilMs) && untilMs > Date.now()) {
    await pool.query(
      `UPDATE users SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object('sandboxPremiumUntil', $2::text), updated_at = NOW() WHERE id = $1`,
      [userId, new Date(untilMs).toISOString()]
    );
    return;
  }
  await pool.query(
    `UPDATE users SET settings = COALESCE(settings, '{}'::jsonb) - 'sandboxPremiumUntil', updated_at = NOW() WHERE id = $1 AND settings ? 'sandboxPremiumUntil'`,
    [userId]
  );
}

// The App Store billing source, written from RevenueCat PRODUCTION events only:
// settings.appStoreBilling = { active, expiresAt, productId }. Merged into settings so other
// keys survive. Sandbox events never call this (they use setSandboxPremiumUntil).
async function setAppStoreBilling(userId, { active, expiresAtMs, productId } = {}) {
  if (!userId) return;
  const value = {
    active: active === true,
    expiresAt: Number.isFinite(expiresAtMs) ? new Date(expiresAtMs).toISOString() : null,
    productId: typeof productId === 'string' && productId ? productId.slice(0, 120) : null,
  };
  await pool.query(
    `UPDATE users SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object('appStoreBilling', $2::jsonb), updated_at = NOW() WHERE id = $1`,
    [userId, JSON.stringify(value)]
  );
}

// Which kind of paid subscription an account holds, from stored data only (no Stripe call).
// Stripe: a live consumer status (active, trialing, past_due), or a Coach subscription id with
// a live Coach tier (trial, active, past_due). A Stripe customer id alone never counts.
// App Store: settings.appStoreBilling.active true and not past expiresAt. Accounts that predate
// the field (appStoreBilling absent): paid stored tier with no live Stripe status. An explicit
// active false is not active. Comped and sandbox access keep the stored tier 'free', so neither.
function billingSources(user) {
  const settings = readUserSettings(user);
  const storedTier = user && user.subscriptionTier ? String(user.subscriptionTier) : 'free';
  const paid = storedTier !== 'free';
  const status = consumerBillingFromUser(user).status;
  const coach = settings.coach && typeof settings.coach === 'object' ? settings.coach : {};
  const consumerLive = ['active', 'trialing', 'past_due'].includes(status);
  const coachLive = !!coach.subscriptionId && ['trial', 'active', 'past_due'].includes(coach.tier);
  const hasStripeSubscription = consumerLive || coachLive;
  const ab = settings.appStoreBilling;
  let hasAppStoreSubscription;
  if (ab && typeof ab === 'object') {
    const notExpired = !ab.expiresAt || futureInstant(ab.expiresAt);
    hasAppStoreSubscription = ab.active === true && notExpired;
  } else {
    hasAppStoreSubscription = paid && !hasStripeSubscription;
  }
  return { hasStripeSubscription, hasAppStoreSubscription };
}

function effectiveTier(user) {
  const stored = user && user.subscriptionTier ? String(user.subscriptionTier) : 'free';
  if (stored !== 'free') return stored;
  const s = readUserSettings(user);
  if (futureInstant(s.compPremiumUntil) || futureInstant(s.sandboxPremiumUntil)) return 'premium';
  return 'free';
}

async function ensureUserExists(userId, email = null, name = 'Anonymous User') {
  try {
    const existing = await getUserById(userId);
    if (existing) {
      return existing;
    }
    
    // ON CONFLICT: two first requests at once must not throw (EQA #141 r2 L1).
    const [user] = await db.insert(schema.users).values({
      id: userId,
      email: email || `user_${userId}@fitmunch.app`,
      name: name,
      passwordHash: 'not_set',
    }).onConflictDoNothing().returning();
    if (!user) return getUserById(userId);
    
    console.log('✅ Auto-provisioned user:', userId);
    return user;
  } catch (error) {
    console.error('Error ensuring user exists:', error);
    throw error;
  }
}

// Profile operations
// Every profile write takes this per-user lock (two-key form: own namespace, no clash with other locks),
// then the row lock, so a generate's filter merge and a profile save never interleave (EQA #141 r2 M1).
const PROFILE_LOCK_NS = 1410141;
const lockProfile = (client, userId) => client.query('select pg_advisory_xact_lock($1, hashtext($2::text))', [PROFILE_LOCK_NS, String(userId)]);

async function inProfileTx(userId, fn) {
  const client = await pool.connect();
  let broken = null;
  // A backend killed mid-transaction emits 'error' on the checked-out client; without a listener
  // Node crashes. The broken client is then destroyed, never returned to the pool (EQA #142 S2).
  const onError = (e) => { broken = broken || e || new Error('connection error'); };
  client.on('error', onError);
  try {
    await client.query('BEGIN');
    await lockProfile(client, userId);
    const { rows } = await client.query('select * from user_profiles where user_id = $1 order by id limit 1 for update', [userId]);
    const out = await fn(client, rows[0] || null);
    await client.query(out && out.rollback ? 'ROLLBACK' : 'COMMIT');
    return out ? out.value : undefined;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (e) { broken = e; }
    throw err;
  } finally {
    client.off('error', onError);
    client.release(broken || undefined);
  }
}

const PROFILE_COLUMNS = {
  height: 'height', weight: 'weight', age: 'age', gender: 'gender', activityLevel: 'activity_level',
  fitnessGoal: 'fitness_goal', dietaryPreferences: 'dietary_preferences', allergies: 'allergies',
  targetCalories: 'target_calories', targetSteps: 'target_steps', targetProtein: 'target_protein',
  targetCarbs: 'target_carbs', targetFat: 'target_fat',
};
const JSON_COLUMNS = new Set(['dietary_preferences', 'allergies']);

async function writeProfileRow(client, userId, row, patch) {
  const cols = Object.keys(patch).filter((k) => Object.hasOwn(PROFILE_COLUMNS, k) && patch[k] !== undefined);
  const vals = cols.map((k) => (JSON_COLUMNS.has(PROFILE_COLUMNS[k]) ? JSON.stringify(patch[k]) : patch[k]));
  const cast = (k, i) => `$${i + 2}${JSON_COLUMNS.has(PROFILE_COLUMNS[k]) ? '::jsonb' : ''}`;
  if (row) {
    const set = cols.map((k, i) => `${PROFILE_COLUMNS[k]} = ${cast(k, i)}`).concat('updated_at = now()').join(', ');
    await client.query(`update user_profiles set ${set} where id = $1`, [row.id, ...vals]);
  } else {
    const names = ['user_id', ...cols.map((k) => PROFILE_COLUMNS[k])].join(', ');
    const params = ['$1', ...cols.map(cast)].join(', ');
    await client.query(`insert into user_profiles(${names}) values (${params})`, [userId, ...vals]);
  }
}

/**
 * Save a profile under the profile lock. opts.ifUpdatedAt (the updated_at the form loaded) makes a
 * save that sends filters fail with code PROFILE_STALE if the profile changed since, so a stale form
 * can't silently drop a filter a generate just added.
 */
async function createOrUpdateProfile(userId, profileData, opts = {}) {
  await ensureSchema();
  await ensureUserExists(userId);
  return inProfileTx(userId, async (client, row) => {
    // Compared in SQL at millisecond precision (JSON dates carry ms; Postgres stores µs).
    const stale = row && opts.ifUpdatedAt != null && !(await client.query(
      "select date_trunc('milliseconds', $2::timestamptz) = date_trunc('milliseconds', updated_at) as same from user_profiles where id = $1",
      [row.id, opts.ifUpdatedAt])).rows[0].same;
    // A filter save must name the version it edits once a row exists (EQA #142 follow-up).
    if (row && opts.requireVersion && opts.ifUpdatedAt == null) {
      const err = new Error('Profile version required'); err.code = 'PROFILE_VERSION_REQUIRED'; throw err;
    }
    if (stale) {
      const err = new Error('Profile changed since it was loaded'); err.code = 'PROFILE_STALE'; throw err;
    }
    const patch = profileData || {};
    const stored = row ? Object.fromEntries(Object.entries(PROFILE_COLUMNS).map(([k, col]) => [k, row[col]])) : null;
    const guarded = require('./target-guard').guardProfileWrite(stored, patch);
    const sent = Object.fromEntries(Object.keys(PROFILE_COLUMNS).filter((k) => patch[k] !== undefined).map((k) => [k, patch[k]]));
    const flag = await require('./safety-gate').storeProfileFlag(client, userId, { ...(stored || {}), ...sent }, sent);
    const flagged = flag && require('./safety-gate').profileCrisis(sent) ? { safety: flag.category } : null;
    if (!guarded) {
      await writeProfileRow(client, userId, row, patch);
      return { value: flagged || undefined };
    }
    const { note, ...targets } = guarded;
    await writeProfileRow(client, userId, row, { ...patch, ...targets });
    return { value: { targets, note, ...flagged } };
  });
}

/**
 * Atomically merge ticked filters into a profile. Under the profile lock, merge({ dietaryPreferences,
 * allergies }) of the stored row returns a patch ({ dietaryPreferences } or { allergies }) or null for no
 * write. Returns true if written.
 */
async function mergeProfileFilters(userId, merge) {
  await ensureSchema();
  await ensureUserExists(userId);
  return inProfileTx(userId, async (client, row) => {
    const patch = merge(row ? { dietaryPreferences: row.dietary_preferences, allergies: row.allergies } : { dietaryPreferences: null, allergies: null });
    if (!patch) return { rollback: true, value: false };
    await writeProfileRow(client, userId, row, patch);
    return { value: true };
  });
}

async function getProfile(userId, opts) {
  if (!opts || opts.ensureSchema !== false) await ensureSchema();
  // Lowest id first, the same row every write targets (old duplicate rows read deterministically).
  const run = () => db.select().from(schema.userProfiles).where(eq(schema.userProfiles.userId, userId)).orderBy(schema.userProfiles.id).limit(1);
  let rows;
  try {
    rows = await run();
  } catch (err) {
    const pgCode = err && (err.code || (err.cause && err.cause.code));
    if (opts && opts.ensureSchema === false && (pgCode === '42P01' || pgCode === '42703')) {
      await ensureSchema();
      rows = await run();
    } else throw err;
  }
  return rows[0];
}

// Meal logging operations
const MEAL_LOG_DEDUPE_MS = 12000;
async function logMeal(userId, mealData) {
  await ensureUserExists(userId);
  const foodName = typeof mealData.foodName === 'string' ? mealData.foodName.trim() : '';
  const mealType = typeof mealData.mealType === 'string' ? mealData.mealType.trim() : '';
  const calories = Math.round(Number(mealData.calories));
  if (foodName && Number.isFinite(calories)) {
    const since = new Date(Date.now() - MEAL_LOG_DEDUPE_MS);
    const [existing] = await db.select().from(schema.mealLogs).where(and(
      eq(schema.mealLogs.userId, userId),
      eq(schema.mealLogs.calories, calories),
      sql`lower(${schema.mealLogs.foodName}) = lower(${foodName})`,
      sql`lower(${schema.mealLogs.mealType}) = lower(${mealType})`,
      gte(schema.mealLogs.createdAt, since),
    )).orderBy(desc(schema.mealLogs.id)).limit(1);
    if (existing) return existing;
  }

  const [meal] = await db.insert(schema.mealLogs).values({
    userId,
    ...mealData,
  }).returning();
  // After the row is committed. Not awaited: a tracking failure must not
  // fail or slow the meal the user just logged.
  try {
    require('../lib/activation-events').scheduleFirstMealLogged(userId, meal && meal.id);
  } catch (_) {
    console.error('[activation] first_meal_logged schedule');
  }
  return meal;
}

async function getMealLogsByDate(userId, date) {
  const startOfDay = new Date(date);
  startOfDay.setHours(0, 0, 0, 0);
  const endOfDay = new Date(date);
  endOfDay.setHours(23, 59, 59, 999);

  return await db.select()
    .from(schema.mealLogs)
    .where(
      and(
        eq(schema.mealLogs.userId, userId),
        gte(schema.mealLogs.date, startOfDay),
        lte(schema.mealLogs.date, endOfDay)
      )
    );
}

async function getMealLogsForPeriod(userId, startDate, endDate) {
  return await db.select()
    .from(schema.mealLogs)
    .where(
      and(
        eq(schema.mealLogs.userId, userId),
        gte(schema.mealLogs.date, startDate),
        lte(schema.mealLogs.date, endDate)
      )
    )
    .orderBy(desc(schema.mealLogs.date));
}

// Workout logging operations
async function logWorkout(userId, workoutData) {
  await ensureUserExists(userId);
  
  const [workout] = await db.insert(schema.workoutLogs).values({
    userId,
    ...workoutData,
  }).returning();
  return workout;
}

async function getWorkoutLogsByDate(userId, date) {
  const startOfDay = new Date(date);
  startOfDay.setHours(0, 0, 0, 0);
  const endOfDay = new Date(date);
  endOfDay.setHours(23, 59, 59, 999);

  return await db.select()
    .from(schema.workoutLogs)
    .where(
      and(
        eq(schema.workoutLogs.userId, userId),
        gte(schema.workoutLogs.date, startOfDay),
        lte(schema.workoutLogs.date, endOfDay)
      )
    );
}

async function getRecentWorkouts(userId, limit = 10) {
  return await db.select()
    .from(schema.workoutLogs)
    .where(eq(schema.workoutLogs.userId, userId))
    .orderBy(desc(schema.workoutLogs.date))
    .limit(limit);
}

// Progress tracking operations
async function logProgress(userId, progressData) {
  await ensureUserExists(userId);
  
  const [progress] = await db.insert(schema.progressLogs).values({
    userId,
    ...progressData,
  }).returning();
  return progress;
}

async function getProgressHistory(userId, limit = 30) {
  return await db.select()
    .from(schema.progressLogs)
    .where(eq(schema.progressLogs.userId, userId))
    .orderBy(desc(schema.progressLogs.date))
    .limit(limit);
}

// Analytics operations
async function trackEvent(userId, eventType, eventData, sessionId) {
  // Anonymous analytics must not try to auto-provision a users row.
  const uid = userId || null;
  if (uid) {
    try { await ensureUserExists(uid); } catch (_) { /* non-fatal */ }
  }

  await db.insert(schema.analyticsEvents).values({
    userId: uid,
    eventType,
    eventData: eventData || {},
    sessionId: sessionId || null,
  });
}

async function getFunnelStats(days = 14) {
  const d = Math.min(90, Math.max(1, Number(days) || 14));
  const since = new Date(Date.now() - d * 24 * 60 * 60 * 1000);
  const rows = await db.select({
    eventType: schema.analyticsEvents.eventType,
    sessionId: schema.analyticsEvents.sessionId,
    eventData: schema.analyticsEvents.eventData,
  })
    .from(schema.analyticsEvents)
    .where(gte(schema.analyticsEvents.createdAt, since))
    .limit(20000);

  return summarizeFunnel(rows, d);
}

// In-process critical section for checkout customer create. Production also takes a
// Postgres advisory lock when DATABASE_URL is set, so two app processes cannot
// both insert a Stripe customer for the same user or email.
const checkoutMemoryLocks = new Map();

function withMemoryLock(key, fn) {
  const prev = checkoutMemoryLocks.get(key) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const tail = prev.then(() => gate, () => gate);
  checkoutMemoryLocks.set(key, tail);
  return prev.then(fn, fn).finally(() => {
    release();
    if (checkoutMemoryLocks.get(key) === tail) checkoutMemoryLocks.delete(key);
  });
}

async function withStripeCustomerLock(lockKey, fn) {
  const key = String(lockKey || 'checkout');
  return withMemoryLock(key, async () => {
    if (!process.env.DATABASE_URL) return fn();
    let client = null;
    try {
      client = await pool.connect();
    } catch (err) {
      console.warn('[checkout] db lock unavailable, using process lock:', err.message);
      return fn();
    }
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`fm-checkout:${key}`]);
      const result = await fn();
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch (_) { /* already closed */ }
      throw err;
    } finally {
      client.release();
    }
  });
}

/** Tests only. Closes the storage pool so the next Jest file does not inherit its clients. */
async function endPoolForTests() {
  if (pool && typeof pool.end === 'function') {
    try { await pool.end(); } catch (_) { /* already closed */ }
  }
}

// Export all functions and database instance
module.exports = {
  endPoolForTests,
  db,
  getPool: () => pool,
  // Test seam only: lets a test hand inProfileTx a fake client (EQA #142 S2).
  __profileTx: { pool, inProfileTx },
  mergeProfileFilters,
  createUser,
  getUserByEmail,
  getUserById,
  updateUserSubscription,
  setAIDataConsent,
  updateUserCoachBilling,
  promoteUserToPt,
  rememberConsumerBilling,
  consumerBillingFromUser,
  effectiveTier,
  setSandboxPremiumUntil,
  setAppStoreBilling,
  billingSources,
  withStripeCustomerLock,
  ensureUserExists,
  createOrUpdateProfile,
  getProfile,
  logMeal,
  getMealLogsByDate,
  getMealLogsForPeriod,
  logWorkout,
  getWorkoutLogsByDate,
  getRecentWorkouts,
  logProgress,
  getProgressHistory,
  trackEvent,
  getFunnelStats,
  schema,
};
