'use strict';
/**
 * FM-01 r5: charge exactly once, on delivery. Real Postgres rows, real ai-usage ledger, real routes.
 * Only the AI provider is mocked.
 *
 * Covers the three r4 Musts: M1 (second tap later than 0.5s double charges), M2 (stale job week resurfaces),
 * M3 (free cap counted meal plans only), plus D-A (cap used up between tap and delivery), D-B (every delivered
 * week costs 1 credit), expiry, replay by request key, and the FM_MEAL_JOBS off switch.
 *
 * Needs TEST_DATABASE_URL (CI's postgres service). Skipped locally without it; fails in CI if missing.
 * Writes rows for its own users only. Never point it at a real database.
 */
const URL = process.env.TEST_DATABASE_URL;
if (!URL && process.env.CI) throw new Error('test_fm01_r5_jobs_pg: TEST_DATABASE_URL is required in CI');
if (URL && /neon|supabase|amazonaws|vercel|railway|rlwy|fitmunch\.com/i.test(URL)) throw new Error('TEST_DATABASE_URL looks like a real database');
const maybe = URL ? describe : describe.skip;
if (URL) { process.env.DATABASE_URL = URL; process.env.DATABASE_SSL = '0'; }
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';

jest.mock('./lib/ai-client', () => {
  const actual = jest.requireActual('./lib/ai-client');
  return { ...actual, hasProvider: jest.fn(() => true), chat: jest.fn(), chatJson: jest.fn() };
});

const fs = require('fs');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const aiClient = require('./lib/ai-client');
const usage = require('./lib/ai-usage');
const jobs = require('./lib/meal-plan-job');

const RUN = 'r5' + process.pid.toString(16);
const RUNHEX = require('crypto').randomBytes(4).toString('hex');
const mkUid = (n) => `00000000-0000-4000-8000-${RUNHEX}${n.length === 2 ? '00' : ''}${(n + '0000').slice(0, 2)}`.replace(/[^0-9a-f-]/g, '0');
const U = mkUid('a1'); const U2 = mkUid('b2'); const UP = mkUid('c3'); const UF = mkUid('d4');
const tok = (u) => `Bearer ${jwt.sign({ userId: u }, process.env.JWT_SECRET)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let app; let pool; let storage;

const meal = (name, items, kcal, prot) => ({ name, ingredients: items.map((item) => ({ item, qty: '100g' })), calories: kcal, protein: prot, carbs: Math.round(kcal * 0.45 / 4), fat: Math.round(kcal * 0.3 / 9) });
const DAY = { breakfast: meal('Oats and banana', ['Oats', 'Banana', 'Milk'], 500, 35), lunch: meal('Chicken rice bowl', ['Chicken breast', 'Rice', 'Broccoli'], 600, 50), dinner: meal('Beef and potato tray', ['Beef mince', 'Potato', 'Carrot'], 700, 50), snack: meal('Yoghurt and apple', ['Greek yoghurt', 'Apple'], 200, 15) };
const WEEK = { planName: 'MOCKAI week', summary: 's', days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((day) => ({ day, meals: DAY })) };
const okProvider = () => ({ ok: true, data: WEEK, json: WEEK, text: JSON.stringify(WEEK), provider: 'mock' });

const gen = (u, body = {}) => request(app).post('/api/meal-plan/generate').set('Authorization', tok(u)).send({ goal: 'maintain', days: 7, calories: 2000, protein: 150, ...body });
const current = (u) => request(app).get('/api/meal-plan/jobs/current').set('Authorization', tok(u));
const total = async (u) => (await pool.query('SELECT COALESCE(SUM(count),0)::int n FROM ai_usage_monthly WHERE user_id=$1 AND month=$2', [u, usage.monthKey()])).rows[0].n;
const rows = async (u) => (await pool.query('SELECT * FROM meal_plan_jobs WHERE user_id=$1 ORDER BY created_at', [u])).rows;
const seed = async (u, feature, count) => { await pool.query('INSERT INTO ai_usage_monthly (user_id, month, feature, count) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id, month, feature) DO UPDATE SET count=$4', [u, usage.monthKey(), feature, count]); };
const isAi = (res) => res.body.source === 'ai' || res.body.source === 'ai_retry';

beforeAll(async () => {
  if (!URL) return;
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: URL });
  const { ensureSchema } = require('./lib/db-migrate');
  await ensureSchema();
  storage = require('./server/storage.js');
  for (const [u, tier] of [[U, 'free'], [U2, 'free'], [UP, 'premium'], [UF, 'free']]) {
    await pool.query("INSERT INTO users(id, email, name, password_hash, subscription_tier, settings) VALUES ($1,$2,'T','x',$3,'{\"aiDataConsent\":true}') ON CONFLICT DO NOTHING", [u, `${RUN}-${u.slice(-4)}@example.com`, tier]);
  }
  app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/meal-plan', require('./meal-planner'));
});
beforeEach(async () => {
  if (!URL) return;
  process.env.FM_MEAL_JOBS = '1';
  aiClient.hasProvider.mockReturnValue(true);
  aiClient.chatJson.mockReset();
  aiClient.chatJson.mockImplementation(async () => okProvider());
  for (const u of [U, U2, UP, UF]) {
    await pool.query('DELETE FROM meal_plan_jobs WHERE user_id=$1', [u]);
    await pool.query('DELETE FROM ai_usage_monthly WHERE user_id=$1', [u]);
    await pool.query('DELETE FROM meal_plans WHERE user_id=$1', [u]);
    await storage.createOrUpdateProfile(u, { dietaryPreferences: [], allergies: [] });
  }
});
afterAll(async () => {
  delete process.env.FM_MEAL_JOBS;
  if (pool) {
    for (const u of [U, U2, UP, UF]) {
      await pool.query('DELETE FROM meal_plan_jobs WHERE user_id=$1', [u]);
      await pool.query('DELETE FROM ai_usage_monthly WHERE user_id=$1', [u]);
    }
    await pool.end();
  }
  await usage.endPoolForTests();
  try { await require('./lib/db-migrate').endPoolForTests(); } catch (_) { /* closed */ }
});

maybe('FM-01 r5 on real Postgres', () => {
  const T = 60000;

  it('T1: one tap, AI delivers: net +1 exactly, 7 provider calls, one delivered row', async () => {
    const res = await gen(U, { requestKey: 'key-t1-aaaaaa' });
    expect(res.status).toBe(200);
    expect(isAi(res)).toBe(true);
    expect(res.body.job).toMatchObject({ status: 'delivered', deliveredNow: true });
    expect(await total(U)).toBe(1);
    expect(aiClient.chatJson).toHaveBeenCalledTimes(7);
    const r = await rows(U);
    expect(r.length).toBe(1);
    expect(r[0].status).toBe('delivered');
    expect(r[0].live_key).toBeNull();
    expect(r[0].billed_at).not.toBeNull();
  }, T);

  it('T2 (M1): a second tap 0.2s, 0.7s and 1.5s later while the first is building returns the same job and takes no credit', async () => {
    let release; const gate = new Promise((r) => { release = r; });
    aiClient.chatJson.mockImplementation(async () => { await gate; return okProvider(); });
    const first = gen(U, { requestKey: 'key-t2-first-1' }).then((r) => r);
    const later = [];
    for (const wait of [200, 500, 800]) { await sleep(wait); later.push(await gen(U, { requestKey: 'key-t2-tap-' + wait })); }
    for (const r of later) {
      expect(r.status).toBe(200);
      expect(r.body.source).toBe('builder');
      expect(r.body.job).toMatchObject({ status: 'pending', reused: true });
    }
    expect(await total(U)).toBe(0);
    release();
    const done = await first;
    expect(isAi(done)).toBe(true);
    expect(await total(U)).toBe(1);
    expect(aiClient.chatJson).toHaveBeenCalledTimes(7);
    expect((await rows(U)).length).toBe(1);
    expect(new Set(later.map((r) => r.body.job.id)).size).toBe(1);
    expect(later[0].body.job.id).toBe(done.body.job.id);
  }, T);

  it('T3: five concurrent taps with different keys make one job and one credit', async () => {
    aiClient.chatJson.mockImplementation(async () => { await sleep(600); return okProvider(); });
    const out = await Promise.all([1, 2, 3, 4, 5].map((i) => gen(U, { requestKey: 'key-t3-conc-' + i })));
    expect(out.every((r) => r.status === 200)).toBe(true);
    expect(out.filter(isAi).length).toBe(1);
    expect((await rows(U)).length).toBe(1);
    expect(await total(U)).toBe(1);
    expect(aiClient.chatJson).toHaveBeenCalledTimes(7);
  }, T);

  it('T4: the same request key replayed after delivery returns the same week, no new row, no credit', async () => {
    const a = await gen(U, { requestKey: 'key-t4-replay-1' });
    const b = await gen(U, { requestKey: 'key-t4-replay-1' });
    expect(b.status).toBe(200);
    expect(b.body.job.id).toBe(a.body.job.id);
    expect(b.body.plan).toEqual(a.body.plan);
    expect((await rows(U)).length).toBe(1);
    expect(await total(U)).toBe(1);
    expect(aiClient.chatJson).toHaveBeenCalledTimes(7);
  }, T);

  it('T4b (D-B): a deliberate second tap with a new key after delivery is a new week and costs 1 more credit', async () => {
    await gen(U, { requestKey: 'key-t4b-one-aa' });
    const b = await gen(U, { requestKey: 'key-t4b-two-aa' });
    expect(isAi(b)).toBe(true);
    expect(await total(U)).toBe(2);
    expect((await rows(U)).length).toBe(2);
  }, T);

  it('T5: six concurrent deliveries of one pending job charge once', async () => {
    const s = await jobs.start(U, 'key-t5-deliver-1');
    const out = await Promise.all([1, 2, 3, 4, 5, 6].map(() => jobs.deliver({ jobId: s.job.id, userId: U, tier: 'free', plan: WEEK, provider: 'mock' })));
    expect(out.filter((o) => o.outcome === 'delivered').length).toBe(1);
    expect(out.filter((o) => o.outcome === 'lost').length).toBe(5);
    expect(await total(U)).toBe(1);
  }, T);

  it('T6: provider fails: basic week, net 0, no refund call needed, a new tap works', async () => {
    aiClient.chatJson.mockImplementation(async () => ({ ok: false, error: 'down', provider: 'mock' }));
    const res = await gen(U, { requestKey: 'key-t6-fail-aaa' });
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('builder');
    expect(await total(U)).toBe(0);
    expect((await rows(U))[0].status).toBe('done_builder');
    aiClient.chatJson.mockImplementation(async () => okProvider());
    const again = await gen(U, { requestKey: 'key-t6-again-aa' });
    expect(isAi(again)).toBe(true);
    expect(await total(U)).toBe(1);
  }, T);

  it('T7: a pending job past its deadline cannot deliver or charge, and a new Generate works after', async () => {
    const s = await jobs.start(U, 'key-t7-expire-a', -5);
    const late = await jobs.deliver({ jobId: s.job.id, userId: U, tier: 'free', plan: WEEK, provider: 'mock' });
    expect(late.outcome).toBe('expired');
    expect(await total(U)).toBe(0);
    expect((await rows(U))[0].status).toBe('expired');
    const res = await gen(U, { requestKey: 'key-t7-fresh-aa' });
    expect(isAi(res)).toBe(true);
    expect(await total(U)).toBe(1);
  }, T);

  it('T7b: a stale pending row is expired by the next tap, never reused', async () => {
    await jobs.start(U, 'key-t7b-stale-a', -5);
    const res = await gen(U, { requestKey: 'key-t7b-next-aa' });
    expect(isAi(res)).toBe(true);
    const r = await rows(U);
    expect(r.map((x) => x.status).sort()).toEqual(['delivered', 'expired']);
  }, T);

  it('T8: store unavailable: basic week, no job, no provider call, no credit', async () => {
    await pool.query('ALTER TABLE meal_plan_jobs RENAME TO meal_plan_jobs_off');
    try {
      const res = await gen(U, { requestKey: 'key-t8-down-aaa' });
      expect(res.status).toBe(200);
      expect(res.body.source).toBe('builder');
      expect(res.body.job).toBeUndefined();
      expect(aiClient.chatJson).not.toHaveBeenCalled();
      expect(await total(U)).toBe(0);
    } finally { await pool.query('ALTER TABLE meal_plan_jobs_off RENAME TO meal_plan_jobs'); }
  }, T);

  it('T9 (M3): chat takes the user to 10/10, then Generate is a 429 with no job, no provider call, no credit', async () => {
    await seed(U, 'chat', 10);
    const res = await gen(U, { requestKey: 'key-t9-capped-a' });
    expect(res.status).toBe(429);
    expect(res.body.upgrade).toBe(true);
    expect((await rows(U)).length).toBe(0);
    expect(aiClient.chatJson).not.toHaveBeenCalled();
    expect(await total(U)).toBe(10);
  }, T);

  it('T10 (D-A): cap used up between the tap and delivery: basic week, no credit, no 11th use', async () => {
    await seed(U, 'chat', 9);
    aiClient.chatJson.mockImplementation(async () => { await seed(U, 'chat', 10); return okProvider(); });
    const res = await gen(U, { requestKey: 'key-t10-capdrop' });
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('builder');
    expect(await total(U)).toBe(10);
    expect((await rows(U))[0].status).toBe('done_builder');
  }, T);

  it('T11: at 9/10 two concurrent Generates and one chat never pass 10 in total', async () => {
    await seed(U, 'chat', 9);
    const chatTake = usage.checkAndConsume({ userId: U, tier: 'free', feature: 'chat' });
    const out = await Promise.all([gen(U, { requestKey: 'key-t11-one-aaa' }), gen(U, { requestKey: 'key-t11-two-aaa' }), chatTake]);
    expect(await total(U)).toBeLessThanOrEqual(10);
    expect([200, 429]).toContain(out[0].status);
    expect([200, 429]).toContain(out[1].status);
    expect(await total(U)).toBe(10);
  }, T);

  it('T12: paid accounts are counted, not capped, and charged once on delivery', async () => {
    const res = await gen(UP, { requestKey: 'key-t12-paid-aaa' });
    expect(isAi(res)).toBe(true);
    expect(await total(UP)).toBe(1);
  }, T);

  it('T13: a fault in the delivery write rolls back the credit and the job state; the customer gets the basic week', async () => {
    await pool.query(`CREATE OR REPLACE FUNCTION fm01_boom() RETURNS trigger AS $$ BEGIN IF NEW.status='delivered' THEN RAISE EXCEPTION 'boom'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await pool.query('CREATE TRIGGER fm01_boom_t BEFORE UPDATE ON meal_plan_jobs FOR EACH ROW EXECUTE FUNCTION fm01_boom()');
    try {
      const res = await gen(U, { requestKey: 'key-t13-fault-a' });
      expect(res.status).toBe(200);
      expect(res.body.source).toBe('builder');
      expect(await total(U)).toBe(0);
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS fm01_boom_t ON meal_plan_jobs');
      await pool.query('DROP FUNCTION IF EXISTS fm01_boom()');
    }
  }, T);

  it('T14: an allergy saved while the week is building: basic week, no credit', async () => {
    aiClient.chatJson.mockImplementation(async () => { await storage.createOrUpdateProfile(U, { allergies: ['peanuts'] }); return okProvider(); });
    const res = await gen(U, { requestKey: 'key-t14-allergy-' });
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('builder');
    expect(await total(U)).toBe(0);
  }, T);

  it('T15 (M2): /jobs/current shows a delivered week once, then nothing after ack', async () => {
    const res = await gen(U, { requestKey: 'key-t15-cur-aaa' });
    const c = await current(U);
    expect(c.body.current).toBe(true);
    expect(c.body.job.status).toBe('delivered');
    expect(c.body.job.plan.days.length).toBe(7);
    const ack = await request(app).post(`/api/meal-plan/jobs/${res.body.job.id}/ack`).set('Authorization', tok(U)).send({});
    expect(ack.status).toBe(200);
    expect((await current(U)).body.current).toBe(false);
    expect(await total(U)).toBe(1);
  }, T);

  it('T16 (M2): an old delivered week from a past week is never current', async () => {
    await gen(U, { requestKey: 'key-t16-old-aaa' });
    await pool.query("UPDATE meal_plan_jobs SET week_start = week_start - 14 WHERE user_id=$1", [U]);
    expect((await current(U)).body.current).toBe(false);
  }, T);

  it('T17 (M2): a meal plan saved after the job began hides the job', async () => {
    await gen(U, { requestKey: 'key-t17-saved-a' });
    await pool.query("INSERT INTO meal_plans (user_id, name, meals, updated_at) VALUES ($1,'Saved','{}'::jsonb, now() + interval '1 second')", [U]);
    expect((await current(U)).body.current).toBe(false);
  }, T);

  it('T18 (M2): a delivered week older than 24 hours is not current', async () => {
    await gen(U, { requestKey: 'key-t18-aged-aa' });
    await pool.query("UPDATE meal_plan_jobs SET billed_at = now() - interval '25 hours' WHERE user_id=$1", [U]);
    expect((await current(U)).body.current).toBe(false);
  }, T);

  it('T19: another account sees no job and cannot ack it; bad id and no token are refused', async () => {
    const res = await gen(U, { requestKey: 'key-t19-owner-a' });
    expect((await current(U2)).body.current).toBe(false);
    const bad = await request(app).post(`/api/meal-plan/jobs/${res.body.job.id}/ack`).set('Authorization', tok(U2)).send({});
    expect(bad.status).toBe(404);
    expect((await request(app).post('/api/meal-plan/jobs/nothex/ack').set('Authorization', tok(U)).send({})).status).toBe(404);
    expect((await request(app).get('/api/meal-plan/jobs/current')).status).toBe(401);
    expect((await current(U)).body.current).toBe(true);
  }, T);

  it('T20: a saved filter retires the delivered week; /jobs/current shows nothing', async () => {
    await gen(U, { requestKey: 'key-t20-filter-a' });
    await storage.createOrUpdateProfile(U, { allergies: ['peanuts'] });
    expect((await current(U)).body.current).toBe(false);
  }, T);

  it('T21: old aliases return the same answer as /jobs/current', async () => {
    await gen(U, { requestKey: 'key-t21-alias-a' });
    for (const p of ['jobs', 'jobs/active', 'jobs/latest']) {
      const r = await request(app).get('/api/meal-plan/' + p).set('Authorization', tok(U));
      expect(r.body.current).toBe(true);
    }
  }, T);

  it('T22: FM_MEAL_JOBS unset: the old one-request path runs, no job rows', async () => {
    delete process.env.FM_MEAL_JOBS;
    const res = await gen(UF, { requestKey: 'key-t22-off-aaaa' });
    expect(res.status).toBe(200);
    expect(isAi(res)).toBe(true);
    expect((await rows(UF)).length).toBe(0);
    expect(await total(UF)).toBe(1);
    expect((await current(UF)).body.current).toBe(false);
  }, T);

  it('T23: week_start is the Sydney Monday', () => {
    expect(jobs.weekStart(new Date('2026-12-30T05:00:00Z'))).toBe('2026-12-28');
    expect(jobs.weekStart(new Date('2026-12-27T14:00:00Z'))).toBe('2026-12-28');
    expect(jobs.weekStart(new Date('2026-12-27T12:00:00Z'))).toBe('2026-12-21');
  });
});

describe('FM-01 r5 static checks', () => {
  const read = (f) => fs.readFileSync(require('path').join(__dirname, f), 'utf8');
  it('S1: no test-double branches or per-feature cap reads in the job code', () => {
    for (const f of ['meal-planner.js', 'lib/meal-plan-job.js']) {
      const src = read(f);
      expect(src).not.toMatch(/typeof aiUsage\.\w+\s*===/);
      expect(src).not.toMatch(/previewAiAllowance|skipLog|getUsed\([^)]*meal_plan/);
    }
  });
  it('S2 (M2): the app never stores or polls a stored job id; logout clears the request key', () => {
    const html = read('public/app.html');
    expect(html).not.toMatch(/fmMealJobId/);
    expect(html).toMatch(/function logout\(\) \{[\s\S]{0,300}mealGenKeyClear\(\)/);
    expect(html).toMatch(/\/meal-plan\/jobs\/current/);
  });
  it('S3 (D-B): the 1 credit/week text is set only when the server reports the flag on, without banned words', () => {
    const html = read('public/app.html');
    const m = html.match(/id="mp-gen-btn"[^>]*>([\s\S]*?)<\/button>/);
    expect(m[1]).not.toMatch(/1 credit/);
    expect(html).toMatch(/function mealApplyJobsFlag[\s\S]{0,300}1 credit\/week/);
    expect(m[1]).not.toMatch(/saving|cheap|special|budget/i);
  });
  it('S4: the table is created in db-migrate DDL and the job lib never creates it', () => {
    expect(read('lib/db-migrate.js')).toMatch(/CREATE TABLE IF NOT EXISTS meal_plan_jobs/);
    expect(read('lib/meal-plan-job.js')).not.toMatch(/CREATE TABLE/);
  });
  it('S5: the job path takes no refund and the flag name is FM_MEAL_JOBS', () => {
    expect(read('lib/meal-plan-job.js')).not.toMatch(/refundAiCall/);
    expect(read('lib/meal-plan-job.js')).toMatch(/FM_MEAL_JOBS/);
  });
});
