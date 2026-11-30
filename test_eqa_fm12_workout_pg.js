'use strict';
/**
 * EQA FM-12/71 locked public tests, real Postgres (owned by Elite QA; commit unchanged; do not edit, skip,
 * loosen or delete). Brief: /workspace/desk/fitmunch/briefs/fm-12-71-workout-save-brief-2026-12-01.md section 3.
 *   W1  persistence after reload: the REAL app.html save code posts the program, the REAL route stores it,
 *       GET /api/portal/me returns it as workoutPlan, and the REAL Home and My Plan code (full reload, nothing
 *       cached) shows the saved plan name, not "No workout plan yet". Run twice.
 *   W4  one fallback rule on /api/portal/me: no active workout assignment means the user's OWN latest
 *       workout_plans row; an active trainer assignment still wins; never another user's row; unauthorised stays 401.
 * Needs TEST_DATABASE_URL (CI runs a postgres service). Skipped locally without it; fails in CI if missing.
 * Resets the public schema, so never point it at a real database. Uses eqa_fm12_client.js (locked harness).
 */
const path = require('path');
const { execFileSync } = require('child_process');

const URL = process.env.TEST_DATABASE_URL;
if (!URL && process.env.CI) throw new Error('test_eqa_fm12_workout_pg: TEST_DATABASE_URL is required in CI');
if (URL && /neon|supabase|amazonaws|vercel|fitmunch\.com/i.test(URL)) throw new Error('TEST_DATABASE_URL looks like a real database');
const maybe = URL ? describe : describe.skip;
if (URL) {
  process.env.DATABASE_URL = URL;
  process.env.DATABASE_SSL = '0';
}
for (const k of Object.keys(process.env)) {
  if (/^(OPENAI|ANTHROPIC|XAI|GROQ|GEMINI|STRIPE|RESEND|SENDGRID|SMTP)_/i.test(k)) delete process.env[k];
}
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';

const A = '00000000-0000-4000-8000-0000000012a1'; // free client, no trainer
const B = '00000000-0000-4000-8000-0000000012b1'; // another free client
const PT = '00000000-0000-4000-8000-0000000012f1';

let app; let pool; let request; let sign;

function harness(mode, extraEnv) {
  const out = execFileSync(process.execPath, [path.join(__dirname, 'eqa_fm12_client.js')], {
    env: { ...process.env, EQA_REPO: __dirname, EQA_MODE: mode, ...extraEnv }, encoding: 'utf8', timeout: 30000,
  });
  const r = JSON.parse(out);
  if (r.fatal) throw new Error('client harness: ' + r.fatal);
  return r;
}
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

async function seed() {
  await pool.query(`
    truncate users, workout_plans, meal_plans, plan_assignments restart identity cascade;
    insert into users(id, email, name, password_hash, role) values
      ('${A}', 'a@example.test', 'Alex Free', 'x', 'client'),
      ('${B}', 'b@example.test', 'Blair Free', 'x', 'client'),
      ('${PT}', 'pt@example.test', 'Pat Trainer', 'x', 'pt');
  `);
}
async function me(user) {
  const r = await request(app).get('/api/portal/me').set('Authorization', sign(user, 'client'));
  expect(r.status).toBe(200);
  expect(r.body.success).toBe(true);
  return r.body;
}
async function ownPlan(user, name, createdAt) {
  const r = await pool.query(
    `insert into workout_plans(user_id, name, description, level, frequency, workouts, created_at)
     values ($1, $2, 'eqa', 'intermediate', 3, $3, $4) returning id`,
    [user, name, JSON.stringify([{ day: 1, name: 'Goblet squat', sets: 3, reps: '10' }]), createdAt]);
  return r.rows[0].id;
}
const woName = (body) => (body.workoutPlan ? body.workoutPlan.workout_plan_name : null);

beforeAll(async () => {
  if (!URL) return;
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: URL });
  await pool.query('drop schema if exists public cascade; create schema public;');
  await pool.query(require('./lib/db-migrate').DDL);
  request = require('supertest');
  const jwt = require('jsonwebtoken');
  sign = (userId, role) => `Bearer ${jwt.sign({ userId, role }, process.env.JWT_SECRET)}`;
  app = require('./server');
  await pool.query(`insert into users(id, email, name, password_hash, role) values ('${PT}', 'pt@example.test', 'P', 'x', 'pt')`);
  await request(app).get('/api/clients').set('Authorization', sign(PT, 'pt')); // runs the API's own migrations
}, 60000);
beforeEach(async () => { if (URL) await seed(); });
afterAll(async () => { if (pool) await pool.end(); });

maybe('EQA FM-12/71 W1: a saved AI workout program is on Home and My Plan after a full reload (real Postgres)', () => {
  const { buildWorkoutPlan } = require('./lib/workout-builder');
  for (const [run, goal] of [[1, 'muscle_gain'], [2, 'lose_weight']]) {
    it(`W1 run ${run} (${goal}): save, reload, Home and My Plan show the saved plan name`, async () => {
      const plan = buildWorkoutPlan({ goal, level: 'intermediate', daysPerWeek: 3 }).plan;
      plan.planName = `EQA run ${run} ${goal} <program> & co`;
      const saved = harness('save', { EQA_PLAN: JSON.stringify(plan) });
      expect(saved.body && saved.body.name).toBe(plan.planName);
      const post = await request(app).post('/api/workout-plans').set('Authorization', sign(A, 'client')).send(saved.body);
      expect(post.status).toBe(200);
      expect(post.body.success).toBe(true);

      const body = await me(A);
      expect(woName(body)).toBe(plan.planName);
      const wos = body.workoutPlan.workouts;
      expect((typeof wos === 'string' ? JSON.parse(wos) : wos).length).toBe(plan.workouts.length);

      const view = harness('render', { EQA_PORTAL: JSON.stringify(body) });
      expect(view.homeError || null).toBeNull();
      expect(view.planError || null).toBeNull();
      expect(view.homeWorkoutHtml).toContain(esc(plan.planName));
      expect(view.myPlanHtml).toContain(esc(plan.planName));
      expect(view.myPlanHtml).not.toMatch(/No workout plan yet/);
    });
  }
  it('W1c a second save replaces the first on Home and My Plan (newest own plan wins)', async () => {
    for (const name of ['EQA first program', 'EQA second program']) {
      const r = await request(app).post('/api/workout-plans').set('Authorization', sign(A, 'client'))
        .send({ name, description: 'eqa', level: 'beginner', frequency: 2, workouts: [{ day: 1, name: 'Row', sets: 3, reps: '10' }] });
      expect(r.status).toBe(200);
      await new Promise((res) => setTimeout(res, 20));
    }
    const body = await me(A);
    expect(woName(body)).toBe('EQA second program');
    const view = harness('render', { EQA_PORTAL: JSON.stringify(body) });
    expect(view.homeWorkoutHtml).toContain('EQA second program');
    expect(view.myPlanHtml).toContain('EQA second program');
  });
});

maybe('EQA FM-12/71 W4: one fallback rule on /api/portal/me (real Postgres)', () => {
  it('W4a no assignment: the user\'s own LATEST workout_plans row is workoutPlan', async () => {
    await ownPlan(A, 'EQA old', '2026-11-01T00:00:00Z');
    await ownPlan(A, 'EQA newest', '2026-11-30T00:00:00Z');
    await ownPlan(A, 'EQA middle', '2026-11-15T00:00:00Z');
    expect(woName(await me(A))).toBe('EQA newest');
  });
  it('W4b never another user\'s plan: B\'s newer plan is not A\'s, and a user with no plan gets none', async () => {
    await ownPlan(A, 'EQA A plan', '2026-11-10T00:00:00Z');
    await ownPlan(B, 'EQA B plan', '2026-11-30T00:00:00Z');
    expect(woName(await me(A))).toBe('EQA A plan');
    expect(woName(await me(B))).toBe('EQA B plan');
    await pool.query('delete from workout_plans where user_id=$1', [B]);
    const empty = await me(B);
    expect(empty.workoutPlan == null).toBe(true);
    const view = harness('render', { EQA_PORTAL: JSON.stringify(empty) });
    expect(view.myPlanHtml).toMatch(/No workout plan yet/);
  });
  it('W4c an active trainer assignment still wins over a newer own plan', async () => {
    const assigned = await ownPlan(PT, 'EQA trainer plan', '2026-11-01T00:00:00Z');
    await ownPlan(A, 'EQA own newer', '2026-11-30T00:00:00Z');
    await pool.query(`insert into plan_assignments(pt_id, client_id, plan_type, plan_id, active) values ($1, $2, 'workout', $3, true)`, [PT, A, assigned]);
    expect(woName(await me(A))).toBe('EQA trainer plan');
  });
  it('W4d an INACTIVE assignment is not active: the own latest plan is used', async () => {
    const assigned = await ownPlan(PT, 'EQA old trainer plan', '2026-11-01T00:00:00Z');
    await ownPlan(A, 'EQA own after trainer', '2026-11-20T00:00:00Z');
    await pool.query(`insert into plan_assignments(pt_id, client_id, plan_type, plan_id, active) values ($1, $2, 'workout', $3, false)`, [PT, A, assigned]);
    expect(woName(await me(A))).toBe('EQA own after trainer');
  });
  it('W4e unauthorised and malformed tokens stay 401 with no plan', async () => {
    await ownPlan(A, 'EQA private', '2026-11-30T00:00:00Z');
    const none = await request(app).get('/api/portal/me');
    expect(none.status).toBe(401);
    expect(JSON.stringify(none.body)).not.toContain('EQA private');
    const bad = await request(app).get('/api/portal/me').set('Authorization', sign('not-a-uuid', 'client'));
    expect(bad.status).toBe(401);
    expect(JSON.stringify(bad.body)).not.toContain('EQA private');
  });
});
