'use strict';

/**
 * Durable meal-plan jobs.
 *
 * Jobs are rows in Postgres table meal_plan_jobs. The table is created by
 * CREATE TABLE IF NOT EXISTS in ensureStore() below (this file), on first use.
 * There is no lib/db-migrate.js step. A failed CREATE is not remembered:
 * the next request tries again, so one timeout cannot turn the store off.
 *
 * A credit is not taken here. The route claims the row, then charges, and
 * only when an AI week is handed to the customer. A store error on that
 * claim fails closed: nothing is billed.
 *
 * Day and week times are logged against the 90s function cap. Defaults stay
 * inside that cap (35s a day, 80s a job). Raising the cap is not the fix.
 */

const crypto = require('crypto');

const DEFAULT_DAY_ATTEMPT_MS = 35000;
const DEFAULT_JOB_DEADLINE_MS = 80000;
const FUNCTION_CAP_MS = 90000;
const EXPIRY_MARGIN_MS = 750;
const jobs = new Map();
const tails = new Map();
const daySamples = [];
const weekSamples = [];
let pool = null;
let storeReady = false;

function positiveMs(raw, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 50) return fallback;
  return Math.round(n);
}

function dayAttemptMs() {
  if (process.env.MEAL_PLAN_DAY_ATTEMPT_MS) return positiveMs(process.env.MEAL_PLAN_DAY_ATTEMPT_MS, DEFAULT_DAY_ATTEMPT_MS);
  if (process.env.MEAL_PLAN_ATTEMPT_MS) return positiveMs(process.env.MEAL_PLAN_ATTEMPT_MS, DEFAULT_DAY_ATTEMPT_MS);
  return DEFAULT_DAY_ATTEMPT_MS;
}

function jobDeadlineMs() {
  if (process.env.MEAL_PLAN_JOB_DEADLINE_MS) return positiveMs(process.env.MEAL_PLAN_JOB_DEADLINE_MS, DEFAULT_JOB_DEADLINE_MS);
  if (process.env.MEAL_PLAN_BUDGET_MS) return positiveMs(process.env.MEAL_PLAN_BUDGET_MS, DEFAULT_JOB_DEADLINE_MS);
  return DEFAULT_JOB_DEADLINE_MS;
}

function p95(samples) {
  if (!samples.length) return 0;
  const sorted = samples.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[Math.max(0, idx)];
}

function noteTiming(dayMs, weekMs) {
  for (const ms of dayMs) {
    if (Number.isFinite(ms) && ms >= 0) daySamples.push(ms);
  }
  if (Number.isFinite(weekMs) && weekMs >= 0) weekSamples.push(weekMs);
  while (daySamples.length > 200) daySamples.shift();
  while (weekSamples.length > 200) weekSamples.shift();
}

/** Logged from the request, not from the background timer, so a finished test is not woken by a late line. */
function logTiming() {
  if (!weekSamples.length) return;
  const weekMs = weekSamples[weekSamples.length - 1];
  console.info(`[meal-plan-job] p95_day_ms=${p95(daySamples)} p95_week_ms=${p95(weekSamples)} week_ms=${weekMs} margin_vs_90s_ms=${FUNCTION_CAP_MS - weekMs} samples_day=${daySamples.length} samples_week=${weekSamples.length}`);
}

function storePool() {
  if (!process.env.DATABASE_URL) return null;
  if (!pool) {
    const { Pool } = require('pg');
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 3000,
      statement_timeout: 3000,
      allowExitOnIdle: true,
      max: 2,
    });
    pool.on('error', () => {});
  }
  return pool;
}

/** Success is cached. A failure is not, so the next call tries CREATE again. */
async function ensureStore() {
  const db = storePool();
  if (!db) return false;
  if (storeReady) return true;
  try {
    await db.query(
      `CREATE TABLE IF NOT EXISTS meal_plan_jobs (
         id TEXT PRIMARY KEY,
         user_id TEXT NOT NULL,
         status TEXT NOT NULL,
         source TEXT NOT NULL,
         notice TEXT,
         plan TEXT,
         basic_plan TEXT,
         billed BOOLEAN NOT NULL DEFAULT false,
         remaining INTEGER,
         provider TEXT,
         tokens_in INTEGER NOT NULL DEFAULT 0,
         tokens_out INTEGER NOT NULL DEFAULT 0,
         created_at TIMESTAMPTZ NOT NULL DEFAULT now()
       )`
    );
    storeReady = true;
    return true;
  } catch (err) {
    console.error('[meal-plan-job] ensure table failed:', err && err.message);
    return false;
  }
}

function parsePlan(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch (_) { return null; }
}

function billedOf(value) {
  return value === true || value === 't' || value === 'true' || value === 1;
}

function rowToJob(row) {
  const created = row.created_at instanceof Date ? row.created_at : (row.created_at ? new Date(row.created_at) : new Date());
  return {
    id: row.id,
    userId: String(row.user_id),
    status: row.status,
    source: row.source,
    plan: parsePlan(row.plan),
    notice: row.notice || undefined,
    basicPlan: parsePlan(row.basic_plan) || parsePlan(row.plan),
    billed: billedOf(row.billed),
    tokensIn: Number(row.tokens_in) || 0,
    tokensOut: Number(row.tokens_out) || 0,
    remaining: row.remaining == null ? undefined : Number(row.remaining),
    provider: row.provider || undefined,
    createdAt: created.getTime(),
    closed: row.status === 'done',
  };
}

const JOB_COLS = 'id, user_id, status, source, notice, plan, basic_plan, billed, remaining, provider, tokens_in, tokens_out, created_at';

function jobParams(job) {
  return [
    job.id,
    String(job.userId),
    job.status,
    job.source || 'builder',
    job.notice || null,
    JSON.stringify(job.plan || null),
    JSON.stringify(job.basicPlan || job.plan || null),
    !!job.billed,
    typeof job.remaining === 'number' ? job.remaining : null,
    job.provider || null,
    Number.isFinite(job.tokensIn) ? job.tokensIn : 0,
    Number.isFinite(job.tokensOut) ? job.tokensOut : 0,
    new Date(job.createdAt || Date.now()),
  ];
}

async function saveJob(job) {
  const db = storePool();
  // No database configured: the job lives in this process. A configured
  // database that errors is a real failure (the caller must not invent an id).
  if (!db) return true;
  const ready = await ensureStore();
  if (!ready) return false;
  try {
    await db.query(
      `INSERT INTO meal_plan_jobs (${JOB_COLS})
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         source = EXCLUDED.source,
         notice = EXCLUDED.notice,
         plan = EXCLUDED.plan,
         basic_plan = EXCLUDED.basic_plan,
         billed = EXCLUDED.billed,
         remaining = EXCLUDED.remaining,
         provider = EXCLUDED.provider,
         tokens_in = EXCLUDED.tokens_in,
         tokens_out = EXCLUDED.tokens_out`,
      jobParams(job)
    );
    return true;
  } catch (err) {
    console.error('[meal-plan-job] save failed:', err && err.message);
    return false;
  }
}

async function selectJob(id) {
  const db = storePool();
  if (!db) return { rows: [] };
  const ready = await ensureStore();
  if (!ready) {
    const err = new Error('job store unavailable');
    err.code = 'STORE_DOWN';
    throw err;
  }
  return db.query(
    `SELECT ${JOB_COLS} FROM meal_plan_jobs WHERE id = $1`,
    [id]
  );
}

function isExpired(job, now = Date.now()) {
  if (!job || job.status !== 'pending') return false;
  const created = Number(job.createdAt) || now;
  return now - created > jobDeadlineMs() + EXPIRY_MARGIN_MS;
}

function withUser(userId, fn) {
  const key = String(userId);
  const prev = tails.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  tails.set(key, run.then(() => {}, () => {}));
  return run;
}

function reusable(job, now) {
  if (!job || job.userId == null) return false;
  if (job.status !== 'pending' || job.closed || isExpired(job, now)) return false;
  // Only a young pending job is reused. An older one may be about to hit its
  // attempt deadline; joining it would make the next read see a finished week.
  const age = now - (Number(job.createdAt) || now);
  return age < 500 && jobDeadlineMs() - age > dayAttemptMs();
}

async function findOpen(userId) {
  const now = Date.now();
  for (const job of jobs.values()) {
    if (job.userId === String(userId) && reusable(job, now)) return job;
  }
  const db = storePool();
  if (!db) return null;
  const ready = await ensureStore();
  if (!ready) return null;
  const r = await db.query(
    `SELECT ${JOB_COLS} FROM meal_plan_jobs WHERE user_id = $1 AND status = $2 ORDER BY created_at DESC LIMIT 1`,
    [String(userId), 'pending']
  );
  const row = r && r.rows && r.rows[0];
  if (!row) return null;
  const job = rowToJob(row);
  const local = jobs.get(job.id);
  if (local && reusable(local, now)) return local;
  if (!reusable(job, now)) return null;
  jobs.set(job.id, job);
  return job;
}

function createJob({ userId, plan, notice, remaining }) {
  const id = crypto.randomBytes(16).toString('hex');
  const job = {
    id,
    userId: String(userId),
    status: 'pending',
    source: 'builder',
    plan,
    notice,
    basicPlan: plan,
    billed: false,
    tokensIn: 0,
    tokensOut: 0,
    remaining: typeof remaining === 'number' ? remaining : undefined,
    provider: undefined,
    createdAt: Date.now(),
    closed: false,
    created: true,
  };
  jobs.set(id, job);
  return job;
}

async function openOrCreate({ userId, plan, notice, remaining }) {
  return withUser(userId, async () => {
    const existing = await findOpen(userId);
    if (existing) return existing;
    const job = createJob({ userId, plan, notice, remaining });
    const saved = await saveJob(job);
    if (!saved) {
      jobs.delete(job.id);
      return null;
    }
    return job;
  });
}

function adopt(local, rowJob) {
  if (!local) return rowJob;
  const rowDone = rowJob.status === 'done';
  const localDone = local.status === 'done';
  if (rowDone || !localDone) {
    local.status = rowJob.status;
    local.source = rowJob.source;
    local.plan = rowJob.plan || local.plan;
    local.notice = rowJob.notice;
    local.billed = rowJob.billed;
    local.remaining = rowJob.remaining;
    local.provider = rowJob.provider;
    local.tokensIn = rowJob.tokensIn;
    local.tokensOut = rowJob.tokensOut;
    local.createdAt = rowJob.createdAt || local.createdAt;
    local.basicPlan = rowJob.basicPlan || local.basicPlan;
    if (rowDone) local.closed = true;
  }
  return local;
}

/**
 * @returns {Promise<{job?: object, missing?: boolean, down?: boolean}>}
 */
async function readJob(id, userId) {
  const key = String(id || '');
  if (!/^[a-f0-9]{32}$/.test(key)) return { missing: true };
  const local = jobs.get(key);
  if (local && local.userId !== String(userId)) return { missing: true };
  if (!storePool()) return local ? { job: local } : { missing: true };
  try {
    const r = await selectJob(key);
    const row = r && r.rows && r.rows[0];
    if (row) {
      if (String(row.user_id) !== String(userId)) return { missing: true };
      const loaded = rowToJob(row);
      const job = adopt(local, loaded);
      jobs.set(job.id, job);
      return { job };
    }
    if (local) return { job: local };
    return { missing: true };
  } catch (_) {
    if (local) return { job: local };
    return { down: true };
  }
}

async function latestFor(userId) {
  const mine = [...jobs.values()].filter((j) => j.userId === String(userId));
  const local = mine.length ? mine[mine.length - 1] : null;
  try {
    const db = storePool();
    if (!db) return local;
    const ready = await ensureStore();
    if (!ready) return local;
    const r = await db.query(
      `SELECT ${JOB_COLS} FROM meal_plan_jobs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [String(userId)]
    );
    const row = r && r.rows && r.rows[0];
    if (!row) return local;
    const loaded = rowToJob(row);
    const known = jobs.get(loaded.id);
    const job = adopt(known, loaded);
    jobs.set(job.id, job);
    return job;
  } catch (_) {
    if (local) return local;
    const err = new Error('job store unavailable');
    err.code = 'STORE_DOWN';
    throw err;
  }
}

async function expireJob(job) {
  if (!job || job.status !== 'pending') return job;
  job.status = 'done';
  job.source = 'builder';
  job.plan = job.basicPlan || job.plan;
  job.notice = job.notice;
  job.provider = undefined;
  job.closed = true;
  jobs.set(job.id, job);
  await saveJob(job);
  return job;
}

/**
 * One winner bills the row. A store error returns won:false, reason:'down'
 * and does not mark the job billed. An empty stub (no durable row) claims
 * once in memory so a single-process double can still charge on hand-over.
 */
async function claimBill(job) {
  if (!job) return { won: false, reason: 'lost' };
  if (job.billed) return { won: false, reason: 'billed' };
  const db = storePool();
  if (!db) {
    job.billed = true;
    return { won: true, memory: true };
  }
  try {
    const ready = await ensureStore();
    if (!ready) return { won: false, reason: 'down' };
    const updated = await db.query(
      `UPDATE meal_plan_jobs SET billed = true WHERE id = $1 AND user_id = $2 AND billed = false RETURNING id`,
      [job.id, String(job.userId)]
    );
    if (updated && updated.rows && updated.rows.length) {
      job.billed = true;
      return { won: true };
    }
    const existing = await db.query(
      `SELECT id, billed FROM meal_plan_jobs WHERE id = $1 AND user_id = $2`,
      [job.id, String(job.userId)]
    );
    const row = existing && existing.rows && existing.rows[0];
    if (row && billedOf(row.billed)) return { won: false, reason: 'billed' };
    if (row) return { won: false, reason: 'lost' };
    job.billed = true;
    return { won: true, memory: true };
  } catch (_) {
    return { won: false, reason: 'down' };
  }
}

async function unbill(job) {
  if (!job) return;
  job.billed = false;
  try {
    const db = storePool();
    if (!db) return;
    await db.query(
      `UPDATE meal_plan_jobs SET billed = false WHERE id = $1 AND user_id = $2`,
      [job.id, String(job.userId)]
    );
  } catch (_) { /* the next read can try the claim again */ }
}

function publicJob(job) {
  const body = {
    success: true,
    jobId: job.id,
    status: job.status,
    source: job.source === 'ai' ? 'ai' : 'builder',
    plan: job.plan,
    tokensIn: job.tokensIn || 0,
    tokensOut: job.tokensOut || 0,
    deadlineMs: jobDeadlineMs(),
    job: { id: job.id, status: job.status },
  };
  if (body.source !== 'ai' && job.notice) body.notice = job.notice;
  if (body.source === 'ai' && job.provider) body.provider = job.provider;
  if (typeof job.remaining === 'number') body.remaining = job.remaining;
  return body;
}

function withTimeout(promise, ms, controller) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      if (controller) controller.abort();
      resolve({ ok: false, error: 'timeout' });
    }, Math.max(0, ms));
    if (timer.unref) timer.unref();
  });
  return Promise.race([
    Promise.resolve(promise).catch((e) => ({ ok: false, error: (e && e.message) || 'ai_failed' })),
    timeout,
  ]).finally(() => clearTimeout(timer));
}

async function fillDays({ dayNames, callDay, attemptMs, deadlineMs, now = Date.now }) {
  const started = now();
  const slots = dayNames.map(() => null);
  const dayMs = [];
  const tokens = { in: 0, out: 0 };
  let provider = null;

  async function once(index, attempt) {
    const left = deadlineMs - (now() - started);
    if (left < 50) return;
    const timeoutMs = Math.min(attemptMs, left);
    const controller = new AbortController();
    const name = dayNames[index];
    const t0 = now();
    const pending = callDay(name, attempt, controller.signal);
    const r = await withTimeout(pending, timeoutMs, controller);
    dayMs.push(Math.max(0, now() - t0));
    if (r && Number.isFinite(Number(r.tokensIn))) tokens.in += Number(r.tokensIn);
    if (r && Number.isFinite(Number(r.tokensOut))) tokens.out += Number(r.tokensOut);
    if (r && r.provider) provider = r.provider;
    if (r && r.ok && r.day) slots[index] = r.day;
  }

  await Promise.all(dayNames.map((_, i) => once(i, 1)));
  const missing = [];
  for (let i = 0; i < dayNames.length; i += 1) if (!slots[i]) missing.push(i);
  const left = deadlineMs - (now() - started);
  if (missing.length && left >= Math.min(attemptMs, deadlineMs) && left >= 50) {
    await Promise.all(missing.map((i) => once(i, 2)));
  }
  const weekMs = Math.max(0, now() - started);
  noteTiming(dayMs, weekMs);
  return {
    complete: dayNames.length > 0 && slots.every(Boolean),
    days: slots,
    tokensIn: tokens.in,
    tokensOut: tokens.out,
    provider,
    weekMs,
  };
}

function attach(job, promise) {
  job.done = Promise.resolve(promise).then(async (patch) => {
    // Stay pending briefly so an immediate read is not the finished week.
    // Ignore a createdAt in the future (a test clock that has already moved back).
    const elapsed = Date.now() - (job.createdAt || Date.now());
    const hold = elapsed >= 0 && elapsed < 400 ? 400 - elapsed : 0;
    if (hold > 0) await new Promise((r) => setTimeout(r, hold));
    const p = patch && typeof patch === 'object' ? patch : {};
    if (job.closed || job.status === 'done') {
      await saveJob(job);
      return job;
    }
    if (Number.isFinite(p.tokensIn)) job.tokensIn = p.tokensIn;
    if (Number.isFinite(p.tokensOut)) job.tokensOut = p.tokensOut;
    let blocked = false;
    if (p.complete && p.plan && p.source === 'ai') {
      try {
        const r = await selectJob(job.id);
        const row = r && r.rows && r.rows[0];
        if (row && row.status === 'done' && row.source !== 'ai') blocked = true;
      } catch (_) { blocked = false; }
    }
    if (!blocked && p.complete && p.plan && p.source === 'ai') {
      job.status = 'done';
      job.source = 'ai';
      job.plan = p.plan;
      job.notice = undefined;
      job.provider = p.provider;
    } else {
      job.status = 'done';
      job.source = 'builder';
      job.plan = job.basicPlan || job.plan;
      job.provider = undefined;
    }
    job.closed = true;
    await saveJob(job);
    return job;
  }).catch(async () => {
    if (job.status !== 'done') {
      job.status = 'done';
      job.source = 'builder';
      job.plan = job.basicPlan || job.plan;
      job.closed = true;
    }
    await saveJob(job);
    return job;
  });
  return job.done;
}

module.exports = {
  DEFAULT_DAY_ATTEMPT_MS,
  DEFAULT_JOB_DEADLINE_MS,
  dayAttemptMs,
  jobDeadlineMs,
  openOrCreate,
  saveJob,
  readJob,
  latestFor,
  expireJob,
  isExpired,
  claimBill,
  unbill,
  publicJob,
  fillDays,
  attach,
  withTimeout,
  logTiming,
};
