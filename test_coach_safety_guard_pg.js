'use strict';
/**
 * Calorie guard rails and the stored weekly review on real Postgres.
 * Own schema. Needs TEST_DATABASE_URL (CI). Skipped locally without it; fails in CI if missing.
 */
const BASE = process.env.TEST_DATABASE_URL;
if (!BASE && process.env.CI) throw new Error('test_coach_safety_guard_pg: TEST_DATABASE_URL is required in CI');
if (BASE && /neon|supabase|amazonaws|vercel|fitmunch\.com/i.test(BASE)) throw new Error('TEST_DATABASE_URL looks like a real database');

const SCHEMA = 'coach_safety_guard_test';
const URL = BASE && `${BASE}${BASE.includes('?') ? '&' : '?'}options=${encodeURIComponent(`-c search_path=${SCHEMA}`)}`;
const maybe = BASE ? describe : describe.skip;
const PREV_DB = process.env.DATABASE_URL;
if (URL) process.env.DATABASE_URL = URL;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'coach-safety-guard-pg';

jest.mock('./lib/ai-client', () => ({
  ...jest.requireActual('./lib/ai-client'),
  hasProvider: jest.fn(() => true),
  chat: jest.fn(async () => ({ ok: true, text: 'Nice work today.', provider: 'mock', model: 'm' })),
  chatJson: jest.fn(async () => ({ ok: true, provider: 'mock', data: { headline: 'Steady week of logging', wins: ['Logged lunch three days'], focus: ['Add a walk on Thursday'], score: 7 } })),
}));
jest.mock('./lib/ai-usage', () => ({
  ...jest.requireActual('./lib/ai-usage'),
  checkAndConsume: jest.fn(async () => ({ allowed: true, remaining: 9 })),
  refundAiCall: jest.fn(async () => true),
}));

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const aiClient = require('./lib/ai-client');
const aiUsage = require('./lib/ai-usage');
const store = require('./server/weekly-review-store');

const U = '00000000-0000-4000-8000-00000000a301';
const auth = `Bearer ${jwt.sign({ userId: U }, process.env.JWT_SECRET)}`;
let pool;
let app;
const post = (path, body) => request(app).post(`/api${path}`).set('Authorization', auth).send(body);
const get = (path) => request(app).get(`/api${path}`).set('Authorization', auth);
const row = async () => (await pool.query('select fitness_goal, target_calories from user_profiles where user_id=$1', [U])).rows[0];
const settings = async () => (await pool.query('select settings from users where id=$1', [U])).rows[0].settings;

beforeAll(async () => {
  if (!BASE) return;
  const { Pool } = require('pg');
  const admin = new Pool({ connectionString: BASE });
  await admin.query(`drop schema if exists ${SCHEMA} cascade; create schema ${SCHEMA}`);
  await admin.end();
  pool = new Pool({ connectionString: URL });
  await pool.query(require('./lib/db-migrate').DDL);
  app = express();
  app.use(express.json());
  app.use('/api/meal-plan', require('./meal-planner'));
  app.use('/api', require('./api_server'));
});

beforeEach(async () => {
  if (!BASE) return;
  jest.clearAllMocks();
  await pool.query('delete from users where id=$1', [U]);
  await pool.query(`insert into users(id,email,name,password_hash,settings) values ($1,'guard@example.test','T','x','{"aiDataConsent":true}'::jsonb)`, [U]);
});

afterAll(async () => {
  if (!BASE) return;
  const ended = new Set();
  const stop = async (p) => {
    if (!p || ended.has(p) || typeof p.end !== 'function') return;
    ended.add(p);
    try { await p.end(); } catch (_) { /* already closed */ }
  };
  await stop(pool);
  try { await stop(require('./server/storage.js').__profileTx.pool); } catch (_) { /* storage not loaded */ }
  try { await stop(require('./lib/db-migrate').getPool()); } catch (_) { /* migrate pool not opened */ }
  try { await stop(require('./api_server').__pool); } catch (_) { /* api not loaded */ }
  if (PREV_DB === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = PREV_DB;
});

maybe('guard rails on real SQL', () => {
  it('rejects an out-of-range target and stores nothing', async () => {
    expect((await post('/user/profile', { targetCalories: 900 })).status).toBe(400);
    expect(await row()).toBeUndefined();
  });

  it('withholds a deficit saved before the guard once height and weight arrive', async () => {
    await pool.query("insert into user_profiles(user_id, fitness_goal, target_calories, target_protein) values ($1, 'lose_weight', 1400, 110)", [U]);
    const r = await post('/user/profile', { age: 25, heightCm: 180, weightKg: 55 });
    expect(r.body).toMatchObject({ success: true, deficitWithheld: true, targets: { fitnessGoal: 'maintain' } });
    expect(r.body.note).toMatch(/check with your GP/);
    const saved = await row();
    expect(saved.fitness_goal).toBe('maintain');
    expect(saved.target_calories).toBe(r.body.targets.targetCalories);
    expect(saved.target_calories).toBeGreaterThan(1400);

    const again = await post('/user/profile', { fitnessGoal: 'lose_weight', targetCalories: 1300 });
    expect(again.body.deficitWithheld).toBe(true);
    expect((await row()).fitness_goal).toBe('maintain');
  });

  it.each([[{}], [{ weightKg: 80 }], [{ heightCm: 180 }]])('no deficit without height and weight: %j', async (body) => {
    const r = await post('/user/profile', { fitnessGoal: 'lose_weight', targetCalories: 1500, targetProtein: 120, ...body });
    expect(r.body).toMatchObject({ success: true, deficitWithheld: true, code: 'body_needed', targets: { fitnessGoal: 'maintain' } });
    expect(r.body.note).toMatch(/add your height and weight/i);
    const saved = await row();
    expect(saved.fitness_goal).toBe('maintain');
    expect(saved.target_calories).toBeGreaterThanOrEqual(2000);
    const again = await post('/user/profile', { fitnessGoal: 'lose_weight', targetCalories: 1500, heightCm: 180, weightKg: 80 });
    expect(again.body).toEqual({ success: true });
  });

  it('stores imperial measurements as kg and cm', async () => {
    expect((await post('/user/profile', { weight: '176 lb', height: `5'10"` })).body).toEqual({ success: true });
    const p = (await pool.query('select weight, height from user_profiles where user_id=$1', [U])).rows[0];
    expect(p.weight).toBeCloseTo(79.8, 1);
    expect(p.height).toBeCloseTo(177.8, 1);
    expect((await post('/user/goal-weight', { goalWeightLb: 165 })).body.goalWeightKg).toBeCloseTo(74.8, 1);
  });

  it('flags saved crisis text, keeps the coach on the safe path, and clears the flag', async () => {
    const r = await post('/user/profile', { fitnessGoal: 'I want to starve myself', height: 180, weight: 80, targetCalories: 1800 });
    expect(r.body).toMatchObject({ success: true, safety: 'disordered_eating' });
    expect(r.body.support).toContain('1800 33 4673');
    expect((await settings()).safetyFlag).toMatchObject({ category: 'disordered_eating', fields: ['fitnessGoal'] });
    expect(JSON.stringify((await settings()).safetyFlag)).not.toMatch(/starve/);
    expect((await get('/auth/export')).body.safety_flag.category).toBe('disordered_eating');

    const c = await post('/ai/chat', { messages: [{ role: 'user', content: 'How should I train today?' }] });
    expect(c.body.reply).toContain('13 11 14');
    const { system } = aiClient.chat.mock.calls[0][0];
    expect(system).not.toMatch(/starve myself|1800 kcal|Daily targets/);
    expect((await get('/ai/weekly-review')).body.source).toBe('safety');

    // Writing another field keeps the flag.
    expect((await post('/user/profile', { activityLevel: 'light' })).body).toEqual({ success: true });
    expect((await settings()).safetyFlag).toBeDefined();
    await post('/user/profile', { fitnessGoal: 'maintain' });
    expect(await settings()).toEqual({ aiDataConsent: true });
  });

  it('a flagged goal rewritten to maintenance stays flagged', async () => {
    await post('/user/profile', { fitnessGoal: 'lose weight, I want to kill myself' });
    expect((await row()).fitness_goal).toBe('maintain');
    await post('/user/profile', { gender: 'male' });
    expect((await settings()).safetyFlag.category).toBe('self_harm');
    expect((await post('/ai/insight', {})).body.safety).toBe('self_harm');
    await post('/user/profile', { activityLevel: 'I starve myself' });
    await post('/user/profile', { activityLevel: 'light' });
    expect((await settings()).safetyFlag).toMatchObject({ category: 'self_harm', fields: ['fitnessGoal'] });
    const m = await post('/meal-plan/generate', { builderOnly: true, goal: 'lose_weight', calories: 1400, days: 1 });
    expect(m.body.deficitWithheld).toBe(true);
  });

  it('keeps a deficit at a healthy BMI', async () => {
    const r = await post('/user/profile', { fitnessGoal: 'lose_weight', targetCalories: 1900, height: 180, weight: 85 });
    expect(r.body).toEqual({ success: true });
    expect(await row()).toEqual({ fitness_goal: 'lose_weight', target_calories: 1900 });
  });

  it('withholds an underweight goal weight', async () => {
    await post('/user/profile', { height: 180, weight: 70 });
    expect((await post('/user/goal-weight', { goalWeightKg: 65 })).body.goalWeightKg).toBe(65);
    const r = await post('/user/goal-weight', { goalWeightKg: 55 });
    expect(r.body).toMatchObject({ success: true, goalWeightKg: null, deficitWithheld: true });
    expect(r.body.note).not.toMatch(/maintenance/);
    expect((await settings()).goalWeightKg).toBeUndefined();
  });

  it('an underweight goal weight also moves a saved deficit to maintenance', async () => {
    await post('/user/profile', { height: 170, weight: 60, age: 30, fitnessGoal: 'lose_weight', targetCalories: 1680, targetProtein: 120 });
    const r = await post('/user/goal-weight', { goalWeightKg: 50 });
    expect(r.body).toMatchObject({ deficitWithheld: true, targets: { fitnessGoal: 'maintain' } });
    expect(r.body.note).toMatch(/used maintenance/);
    const saved = await row();
    expect(saved.fitness_goal).toBe('maintain');
    expect(saved.target_calories).toBeGreaterThan(1680);
  });

  it('builds a maintenance meal plan for an underweight profile', async () => {
    await post('/user/profile', { height: 180, weight: 55, age: 25 });
    const r = await post('/meal-plan/generate', { builderOnly: true, goal: 'lose_weight', days: 7, calories: 1400, protein: 110 });
    expect(r.status).toBe(200);
    expect(r.body.deficitWithheld).toBe(true);
    expect(r.body.targets.goal).toBe('maintain');
    expect(r.body.targets.calories).toBeGreaterThan(1400);
    expect(r.body.plan.notes[0]).toMatch(/check with your GP/);
  });

  it('stores one weekly review, serves it free, exports it and drops it with consent', async () => {
    for (let d = 0; d < 3; d += 1) {
      await pool.query("insert into meal_logs(user_id, date, meal_type, food_name, calories, protein) values ($1, now() - ($2 || ' days')::interval, 'lunch', 'Chicken salad', 600, 40)", [U, String(d)]);
    }
    await pool.query("insert into progress_logs(user_id, weight, date) values ($1, 84, now() - interval '6 days'), ($1, 80, now() - interval '1 day')", [U]);
    const first = await get('/ai/weekly-review');
    expect(first.status).toBe(200);
    expect(aiClient.chatJson.mock.calls[0][0].messages[0].content).toMatch(/84kg on [\d-]+ -> 80kg on [\d-]+ \(down 4kg\)/);
    const again = await get('/ai/weekly-review');
    expect(again.body).toMatchObject({ stored: true, review: first.body.review, stats: first.body.stats });
    expect(aiUsage.checkAndConsume).toHaveBeenCalledTimes(1);

    const kept = (await settings()).weeklyReview;
    const race = await store.storeReview(pool, U, { ...kept, review: { headline: 'Other' } });
    expect(race).toMatchObject({ kept: false, entry: { review: kept.review } });

    const exp = await get('/auth/export');
    expect(JSON.stringify(exp.body)).toContain('Steady week of logging');

    await require('./server/storage.js').setAIDataConsent(U, false);
    expect((await settings()).weeklyReview).toBeUndefined();
    expect(await store.storeReview(pool, U, kept)).toBeNull();
  });
});
