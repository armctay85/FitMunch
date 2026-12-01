'use strict';

/**
 * Background AI meal weeks.
 *
 * The generate request does not wait. This module keeps the job and runs the
 * day calls: one wave, then one retry of the days that missed, inside a job
 * deadline. A week is AI only when every requested day came back as AI.
 *
 * First-slice budget (1 Dec 2026). r2 cut days off at about 19.6s, and only
 * 1 to 5 of 7 finished. A parallel week is as slow as the slowest day, then
 * one retry. Live p95 is still unmeasured, and there is no unit price, so
 * cost is not invented. Defaults sit inside the 90s function cap:
 *   day attempt 35s, job deadline 80s (two waves plus 10s).
 * MEAL_PLAN_DAY_ATTEMPT_MS and MEAL_PLAN_JOB_DEADLINE_MS override them.
 * The old 20s / 25s request budgets are not read here.
 */

const crypto = require('crypto');

const DEFAULT_DAY_ATTEMPT_MS = 35000;
const DEFAULT_JOB_DEADLINE_MS = 80000;
const jobs = new Map();
const MAX_JOBS = 200;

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

function prune(now = Date.now()) {
  for (const [id, job] of jobs) {
    if (now - job.createdAt > 30 * 60 * 1000) jobs.delete(id);
  }
  while (jobs.size > MAX_JOBS) {
    const oldest = jobs.keys().next().value;
    jobs.delete(oldest);
  }
}

function createJob({ userId, plan, notice }) {
  prune();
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
    remaining: undefined,
    provider: undefined,
    createdAt: Date.now(),
    done: null,
  };
  jobs.set(id, job);
  return job;
}

function getJob(id, userId) {
  if (!/^[a-f0-9]{32}$/.test(String(id || ''))) return null;
  const job = jobs.get(String(id));
  if (!job || job.userId !== String(userId)) return null;
  return job;
}

function publicJob(job) {
  const body = {
    success: true,
    jobId: job.id,
    status: job.status,
    source: job.source,
    plan: job.plan,
    tokensIn: job.tokensIn,
    tokensOut: job.tokensOut,
  };
  if (job.source !== 'ai' && job.notice) body.notice = job.notice;
  if (job.source === 'ai' && job.provider) body.provider = job.provider;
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

/**
 * callDay(dayName, attempt, signal) starts immediately (the caller can fire
 * the provider before this function awaits) and resolves to
 * { ok, day, tokensIn, tokensOut, provider }.
 */
async function fillDays({ dayNames, callDay, attemptMs, deadlineMs, now = Date.now }) {
  const started = now();
  const slots = dayNames.map(() => null);
  const hits = {};
  const tokens = { in: 0, out: 0 };
  let provider = null;

  async function once(index, attempt) {
    const left = deadlineMs - (now() - started);
    if (left < 50) return;
    const timeoutMs = Math.min(attemptMs, left);
    const controller = new AbortController();
    const name = dayNames[index];
    hits[name] = (hits[name] || 0) + 1;
    const pending = callDay(name, attempt, controller.signal);
    const r = await withTimeout(pending, timeoutMs, controller);
    if (r && Number.isFinite(Number(r.tokensIn))) tokens.in += Number(r.tokensIn);
    if (r && Number.isFinite(Number(r.tokensOut))) tokens.out += Number(r.tokensOut);
    if (r && r.provider) provider = r.provider;
    if (r && r.ok && r.day) slots[index] = r.day;
  }

  await Promise.all(dayNames.map((_, i) => once(i, 1)));
  const missing = [];
  for (let i = 0; i < dayNames.length; i += 1) if (!slots[i]) missing.push(i);
  // One retry, only when a full attempt still fits. A wave that used the
  // attempt up does not start another call in the leftover scrap of time.
  const left = deadlineMs - (now() - started);
  if (missing.length && left >= Math.min(attemptMs, deadlineMs) && left >= 50) {
    await Promise.all(missing.map((i) => once(i, 2)));
  }
  return {
    complete: dayNames.length > 0 && slots.every(Boolean),
    days: slots,
    tokensIn: tokens.in,
    tokensOut: tokens.out,
    provider,
    hits,
  };
}

function attach(job, promise) {
  job.done = Promise.resolve(promise).then((patch) => {
    const p = patch && typeof patch === 'object' ? patch : {};
    if (Number.isFinite(p.tokensIn)) job.tokensIn = p.tokensIn;
    if (Number.isFinite(p.tokensOut)) job.tokensOut = p.tokensOut;
    if (p.complete && p.plan && p.source === 'ai') {
      job.status = 'done';
      job.source = 'ai';
      job.plan = p.plan;
      job.notice = undefined;
      job.provider = p.provider;
      if (typeof p.remaining === 'number') job.remaining = p.remaining;
    } else {
      job.status = 'done';
      job.source = 'builder';
      if (typeof p.remaining === 'number') job.remaining = p.remaining;
    }
    return job;
  }).catch(() => {
    job.status = 'done';
    job.source = 'builder';
    return job;
  });
  return job.done;
}

function _resetForTests() {
  jobs.clear();
}

module.exports = {
  DEFAULT_DAY_ATTEMPT_MS,
  DEFAULT_JOB_DEADLINE_MS,
  dayAttemptMs,
  jobDeadlineMs,
  createJob,
  getJob,
  publicJob,
  fillDays,
  attach,
  withTimeout,
  _resetForTests,
};
