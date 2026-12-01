'use strict';
/**
 * Background meal-plan jobs.
 *
 * The row lives in meal_plan_jobs so a later request, including one on
 * another instance, can read pending or done. This process also keeps a
 * copy in memory: the generate response must not wait on a database, and
 * a mocked or missing pool still has to serve the job it just created.
 *
 * The AI work is not awaited by the request. On Vercel, waitUntil holds
 * the function open until that work settles. If the function froze anyway,
 * the next status read starts the same job again from the stored input.
 */

const crypto = require('crypto');

const memory = new Map();
const running = new Set();
let tableReady = false;

function keepAlive(promise) {
  const tracked = Promise.resolve(promise).catch(() => {});
  try {
    const mod = require('@vercel/functions');
    if (mod && typeof mod.waitUntil === 'function') mod.waitUntil(tracked);
  } catch (_) { /* off Vercel the promise still runs in this process */ }
  return tracked;
}

function pool() {
  try {
    const migrate = require('./db-migrate');
    return migrate.getPool ? migrate.getPool() : null;
  } catch (_) {
    return null;
  }
}

async function ensureTable(db) {
  if (tableReady || !db) return;
  await db.query(`CREATE TABLE IF NOT EXISTS meal_plan_jobs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    source TEXT,
    notice TEXT,
    tier TEXT,
    input JSONB,
    plan JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  tableReady = true;
}

function remember(job) {
  memory.set(job.id, job);
  return job;
}

function createPending({ userId, notice, input, tier }) {
  return remember({
    id: crypto.randomBytes(16).toString('hex'),
    userId: String(userId),
    status: 'pending',
    source: 'builder',
    notice: notice || null,
    tier: tier || 'free',
    input: input || null,
    plan: null,
  });
}

async function writeJob(job) {
  remember(job);
  const db = pool();
  // No database in this process: the memory copy is the store (tests, single process).
  if (!db) return 'memory';
  try {
    await ensureTable(db);
    await db.query(
      `INSERT INTO meal_plan_jobs (id, user_id, status, source, notice, tier, input, plan)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         source = EXCLUDED.source,
         notice = EXCLUDED.notice,
         tier = EXCLUDED.tier,
         input = EXCLUDED.input,
         plan = EXCLUDED.plan,
         updated_at = now()`,
      [
        job.id,
        job.userId,
        job.status,
        job.source,
        job.notice,
        job.tier,
        job.input ? JSON.stringify(job.input) : null,
        job.plan ? JSON.stringify(job.plan) : null,
      ]
    );
    return 'stored';
  } catch (_) {
    return 'failed';
  }
}

/**
 * One instance may run a pending job. true: this process owns it.
 * false: a real database gave it to someone else. null: no pool, or a driver
 * that does not report rowCount (the lock's mock). Callers run on true or null.
 */
async function claim(job) {
  const db = pool();
  if (!db) return null;
  try {
    await ensureTable(db);
    const r = await db.query(
      `UPDATE meal_plan_jobs SET status = 'running', updated_at = now()
       WHERE id = $1 AND status = 'pending'
       RETURNING id`,
      [job.id]
    );
    if (r && Array.isArray(r.rows) && r.rows.length > 0) return true;
    if (r && r.rowCount === 0) return false;
    return null;
  } catch (_) {
    return null;
  }
}

/**
 * Mark the job done only if it is not already done.
 * true: this write won. false: a real database says another worker finished it.
 * null: no pool, or a driver that does not report rowCount (treat as local).
 */
async function finish(job) {
  remember(job);
  const db = pool();
  if (!db) return null;
  try {
    await ensureTable(db);
    const r = await db.query(
      `UPDATE meal_plan_jobs
         SET status = 'done', source = $2, notice = $3, tier = $4, input = $5::jsonb, plan = $6::jsonb, updated_at = now()
       WHERE id = $1 AND status <> 'done'
       RETURNING id`,
      [
        job.id,
        job.source,
        job.notice,
        job.tier,
        job.input ? JSON.stringify(job.input) : null,
        job.plan ? JSON.stringify(job.plan) : null,
      ]
    );
    if (r && Array.isArray(r.rows) && r.rows.length > 0) return true;
    if (r && r.rowCount === 0) return false;
    return null;
  } catch (_) {
    return null;
  }
}

function fromRow(row) {
  if (!row || !row.id) return null;
  return {
    id: String(row.id),
    userId: String(row.user_id),
    status: row.status === 'done' ? 'done' : (row.status === 'running' ? 'running' : 'pending'),
    source: row.source === 'ai' ? 'ai' : 'builder',
    notice: row.notice || null,
    tier: row.tier || 'free',
    input: row.input || null,
    plan: row.plan || null,
  };
}

async function readDb(id) {
  const db = pool();
  if (!db) return null;
  try {
    await ensureTable(db);
    const r = await db.query(
      'SELECT id, user_id, status, source, notice, tier, input, plan FROM meal_plan_jobs WHERE id = $1',
      [id]
    );
    const job = fromRow(r && r.rows && r.rows[0]);
    if (job) remember(job);
    return job;
  } catch (_) {
    return null;
  }
}

async function getForUser(id, userId) {
  if (!id || typeof id !== 'string' || id.length > 80) return null;
  let job = memory.get(id) || null;
  // A pending row we are not running may have been finished, or claimed, on
  // another instance. Re-read it. A local worker keeps its own copy.
  if (!job || (job.status !== 'done' && !running.has(job.id))) {
    const fresh = await readDb(id);
    if (fresh) job = fresh;
  }
  if (!job || String(job.userId) !== String(userId)) return null;
  return job;
}

function retireUser(userId) {
  const id = String(userId);
  for (const existing of memory.values()) {
    if (!existing || existing.userId !== id || existing.status === 'done') continue;
    existing.superseded = true;
    existing.status = 'done';
    existing.source = 'builder';
    existing.plan = null;
    if (existing.controller) {
      try { existing.controller.abort(); } catch (_) {}
    }
    finish(existing).catch(() => {});
  }
}

function retireOthers(job) {
  for (const existing of memory.values()) {
    if (!existing || existing.id === job.id || existing.userId !== job.userId) continue;
    if (existing.status === 'done') continue;
    existing.superseded = true;
    existing.status = 'done';
    existing.source = 'builder';
    existing.plan = null;
    if (existing.controller) {
      try { existing.controller.abort(); } catch (_) {}
    }
  }
}

function start(job, work, opts) {
  if (!job) return;
  if (opts && opts.supersede) retireOthers(job);
  if (job.status === 'done' || running.has(job.id)) return;
  running.add(job.id);
  keepAlive((async () => {
    try {
      const owned = await claim(job);
      if (owned === false || job.superseded) return;
      await work(job);
      if (job.status !== 'done') {
        job.status = 'done';
        job.source = 'builder';
        job.plan = null;
        await finish(job);
      }
    } catch (_) {
      job.status = 'done';
      job.source = 'builder';
      job.plan = null;
      await finish(job);
    } finally {
      running.delete(job.id);
    }
  })());
}

function view(job) {
  const body = { success: true, status: job.status === 'done' ? 'done' : 'pending' };
  if (job.status === 'done') {
    body.source = job.source === 'ai' ? 'ai' : 'builder';
    if (body.source === 'ai' && job.plan) body.plan = job.plan;
    if (body.source === 'builder' && job.notice) body.notice = job.notice;
  }
  return body;
}

module.exports = {
  createPending,
  writeJob,
  finish,
  getForUser,
  retireUser,
  start,
  view,
};
