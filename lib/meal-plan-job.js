'use strict';
/**
 * FM-01 r5: AI meal-week job store. One row per AI week request.
 *
 * Rules (see the 30 Dec design review):
 *  - The credit is written only in the transaction that marks the job delivered. No reserve, no refund.
 *  - One live job per user, enforced by the database (live_key UNIQUE), not by timing.
 *  - A request key makes a retried tap return the same job (UNIQUE (user_id, request_key)).
 *  - A pending job has a deadline (expires_at, database clock). Past it, it cannot deliver or charge.
 *  - The cap at delivery is the same all-feature SUM under the same advisory lock chat uses.
 *  - The server decides which job is current (week, ack, newer saved plan). The browser never does.
 *
 * Table DDL lives in lib/db-migrate.js.
 */

const crypto = require('crypto');
const aiUsage = require('./ai-usage');
const { ensureSchema, getPool } = require('./db-migrate');

const JOB_TTL_SECONDS = 60;
const DELIVERED_VISIBLE_HOURS = 24;
const ID_RE = /^[a-f0-9]{32}$/;
const KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;

const SUM_SQL = 'SELECT COALESCE(SUM(count),0)::int AS total FROM ai_usage_monthly WHERE user_id=$1 AND month=$2';
const INC_SQL = `INSERT INTO ai_usage_monthly (user_id, month, feature, count, updated_at)
     VALUES ($1,$2,$3,1,now())
     ON CONFLICT (user_id, month, feature)
     DO UPDATE SET count = ai_usage_monthly.count + 1, updated_at = now()`;
const SMOKE_INC_SQL = `INSERT INTO ai_usage_monthly (user_id, month, feature, count, updated_at)
     VALUES ($1,$2,'smoke_calls',1,now())
     ON CONFLICT (user_id, month, feature)
     DO UPDATE SET count = ai_usage_monthly.count + 1, updated_at = now()
     WHERE ai_usage_monthly.count < $3
     RETURNING count`;

/** Live setting. Unset or anything but 1/true/on is off, so the old one-request path runs. */
function enabled() {
  return /^(1|true|on)$/i.test(String(process.env.FM_MEAL_JOBS || '').trim());
}

function newId() { return crypto.randomBytes(16).toString('hex'); }
function cleanKey(k) { return typeof k === 'string' && KEY_RE.test(k) ? k : null; }

/** Monday of the current Sydney week, YYYY-MM-DD. */
function weekStart(d = new Date()) {
  const day = aiUsage.sydneyDay(d);
  const dt = new Date(day + 'T00:00:00Z');
  const back = (dt.getUTCDay() + 6) % 7;
  dt.setUTCDate(dt.getUTCDate() - back);
  return dt.toISOString().slice(0, 10);
}

async function pool() {
  await ensureSchema();
  const p = getPool();
  if (!p) throw new Error('job store unavailable');
  return p;
}

function publicJob(row, extra) {
  if (!row) return null;
  const out = { id: row.id, status: row.status };
  if (row.status === 'delivered' && row.plan) { out.plan = row.plan; out.provider = row.provider || undefined; }
  if (row.notice) out.notice = row.notice;
  return { ...out, ...(extra || {}) };
}

/** Pending jobs past their deadline become expired (no charge existed, so nothing to refund). */
async function expireStale(p, userId) {
  await p.query(
    `UPDATE meal_plan_jobs SET status='expired', live_key=NULL
      WHERE user_id=$1 AND status='pending' AND expires_at <= now()`,
    [userId]
  );
}

/**
 * Take the live slot for this user.
 * Returns { created: true, job } when this request owns the new job and may call the provider,
 * or { created: false, job, replay } when a job already exists (same key replay, or another live job).
 */
async function start(userId, requestKey, ttlSeconds = JOB_TTL_SECONDS) {
  const p = await pool();
  const uid = String(userId);
  const key = cleanKey(requestKey) || newId();
  await expireStale(p, uid);
  const id = newId();
  const ins = await p.query(
    `INSERT INTO meal_plan_jobs (id, user_id, status, live_key, request_key, week_start, expires_at)
     VALUES ($1,$2,'pending',$2,$3,$4, now() + ($5 || ' seconds')::interval)
     ON CONFLICT DO NOTHING RETURNING *`,
    [id, uid, key, weekStart(), String(ttlSeconds)]
  );
  if (ins.rows[0]) return { created: true, job: ins.rows[0] };
  const same = await p.query('SELECT * FROM meal_plan_jobs WHERE user_id=$1 AND request_key=$2', [uid, key]);
  if (same.rows[0]) return { created: false, replay: true, job: same.rows[0] };
  const live = await p.query('SELECT * FROM meal_plan_jobs WHERE live_key=$1', [uid]);
  if (live.rows[0]) return { created: false, replay: false, job: live.rows[0] };
  // The live job finished between the insert and the read: nothing to hand back, caller serves the basic week.
  throw new Error('job latch lost');
}

/** Finish a pending job with no AI week and no charge. Only moves pending jobs. */
async function finishBuilder(jobId, status = 'done_builder', notice = null) {
  const p = await pool();
  await p.query(
    `UPDATE meal_plan_jobs SET status=$2, live_key=NULL, notice=$3 WHERE id=$1 AND status='pending'`,
    [jobId, status, notice]
  );
}

/**
 * Deliver the AI week and take the credit in one transaction.
 * Outcomes: delivered (remaining set), lost (job no longer pending), expired, capped (cap used up since the tap).
 * Capped and expired give the basic week and charge nothing. Any throw rolls everything back.
 */
async function deliver({ jobId, userId, tier, plan, provider }) {
  const uid = String(userId);
  const month = aiUsage.monthKey();
  return aiUsage.withAllowanceTx(uid, async (client) => {
    const cur = await client.query(
      'SELECT status, (expires_at > now()) AS fresh FROM meal_plan_jobs WHERE id=$1 AND user_id=$2 FOR UPDATE',
      [jobId, uid]
    );
    const row = cur.rows[0];
    if (!row || row.status !== 'pending') return { outcome: 'lost' };
    if (!row.fresh) {
      await client.query(`UPDATE meal_plan_jobs SET status='expired', live_key=NULL WHERE id=$1`, [jobId]);
      return { outcome: 'expired' };
    }
    let remaining = null;
    if (aiUsage.isSmokeAccount({ userId: uid })) {
      const r = await client.query(SMOKE_INC_SQL, [uid, aiUsage.dayKey(), aiUsage.smokeDailyCap()]);
      if (!r.rows[0]) {
        await client.query(`UPDATE meal_plan_jobs SET status='done_builder', live_key=NULL WHERE id=$1`, [jobId]);
        return { outcome: 'capped' };
      }
      remaining = Math.max(0, aiUsage.smokeDailyCap() - Number(r.rows[0].count));
    } else if (!tier || tier === 'free') {
      const limit = aiUsage.freeMonthlyLimit();
      const s = await client.query(SUM_SQL, [uid, month]);
      const total = (s.rows[0] && s.rows[0].total) || 0;
      if (limit === 0 || total >= limit) {
        // Cap used up between the tap and delivery: the basic week, no charge.
        await client.query(`UPDATE meal_plan_jobs SET status='done_builder', live_key=NULL WHERE id=$1`, [jobId]);
        return { outcome: 'capped' };
      }
      await client.query(INC_SQL, [uid, month, 'meal_plan']);
      remaining = Math.max(0, limit - total - 1);
    } else {
      await client.query(INC_SQL, [uid, month, 'meal_plan']);
    }
    await client.query(
      `UPDATE meal_plan_jobs SET status='delivered', live_key=NULL, billed_at=now(), plan=$2::jsonb, provider=$3
        WHERE id=$1 AND status='pending'`,
      [jobId, JSON.stringify(plan), provider || null]
    );
    return { outcome: 'delivered', remaining };
  });
}

/**
 * The one job the app may show, or null. Pending (not past deadline), or delivered and not yet acknowledged
 * and under 24 hours; for the current Sydney week; and no meal plan saved after the job began.
 */
async function current(userId) {
  const p = await pool();
  const uid = String(userId);
  await expireStale(p, uid);
  const r = await p.query(
    `SELECT j.* FROM meal_plan_jobs j
      WHERE j.user_id=$1
        AND j.week_start=$2
        AND ( (j.status='pending' AND j.expires_at > now())
           OR (j.status='delivered' AND j.acked_at IS NULL AND j.billed_at > now() - ($3 || ' hours')::interval) )
        AND NOT EXISTS (SELECT 1 FROM meal_plans mp WHERE mp.user_id::text = j.user_id AND mp.updated_at > j.created_at)
      ORDER BY j.created_at DESC LIMIT 1`,
    [uid, weekStart(), String(DELIVERED_VISIBLE_HOURS)]
  );
  return r.rows[0] || null;
}

/** Idempotent, user-scoped. Returns true when the job exists for this user. */
async function ack(userId, jobId) {
  if (!ID_RE.test(String(jobId))) return false;
  const p = await pool();
  const r = await p.query(
    `UPDATE meal_plan_jobs SET acked_at = COALESCE(acked_at, now()) WHERE id=$1 AND user_id=$2 RETURNING id`,
    [jobId, String(userId)]
  );
  return !!r.rows[0];
}

/** A filter or allergy appeared: retire any live or unacknowledged job without a plan being shown. */
async function retire(userId) {
  const p = await pool();
  await p.query(
    `UPDATE meal_plan_jobs SET status = CASE WHEN status='pending' THEN 'superseded' ELSE status END,
        live_key=NULL, acked_at = COALESCE(acked_at, now())
      WHERE user_id=$1 AND (status='pending' OR (status='delivered' AND acked_at IS NULL))`,
    [String(userId)]
  );
}

module.exports = { enabled, weekStart, start, finishBuilder, deliver, current, ack, retire, publicJob, cleanKey, ID_RE, JOB_TTL_SECONDS };
