'use strict';

/**
 * DELETE /api/meal-logs/:id, /api/workout-logs/:id and /api/progress-logs/:id
 * against real Postgres. The user id is the session, never the request body.
 * (a) own row returns 200 and is gone
 * (b) another user's id returns 404 and that row stays
 * (c) no session returns 401 and the row stays
 * (d) a missing id returns 404
 *
 * Needs TEST_DATABASE_URL (CI runs a postgres service). Skipped locally without it; fails in CI if missing.
 */
const BASE = process.env.TEST_DATABASE_URL;
if (!BASE && process.env.CI) throw new Error('test_log_delete_pg: TEST_DATABASE_URL is required in CI');
if (BASE && /neon|supabase|amazonaws|vercel|fitmunch\.com/i.test(BASE)) throw new Error('TEST_DATABASE_URL looks like a real database');
const SCHEMA = 'log_delete_test';
const URL = BASE && `${BASE}${BASE.includes('?') ? '&' : '?'}options=${encodeURIComponent(`-c search_path=${SCHEMA}`)}`;
const maybe = BASE ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;

const U1 = '00000000-0000-4000-8000-000000000d01';
const U2 = '00000000-0000-4000-8000-000000000d02';
let pool;
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
const auth = (id) => `Bearer ${jwt.sign({ userId: id }, process.env.JWT_SECRET)}`;
let app;

const TABLES = [
  ['meal-logs', 'meal_logs', `insert into meal_logs(user_id, meal_type, food_name, calories) values ($1, 'lunch', 'Oats', 400)`],
  ['workout-logs', 'workout_logs', `insert into workout_logs(user_id, workout_type) values ($1, 'walk')`],
  ['progress-logs', 'progress_logs', `insert into progress_logs(user_id, weight) values ($1, 80)`],
];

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
  app.use('/api', require('./api_server'));
});
beforeEach(async () => {
  if (!BASE) return;
  await pool.query('truncate meal_logs, workout_logs, progress_logs restart identity cascade');
  await pool.query('delete from users where id in ($1, $2)', [U1, U2]);
  await pool.query(`insert into users(id, email, name, password_hash) values ($1,'a@example.test','A','x'), ($2,'b@example.test','B','x')`, [U1, U2]);
});
afterAll(async () => { if (pool) await pool.end(); });

async function insert(sql, userId) {
  const r = await pool.query(sql + ' returning id', [userId]);
  return r.rows[0].id;
}
async function count(table, id) {
  const r = await pool.query(`select count(*)::int as n from ${table} where id=$1`, [id]);
  return r.rows[0].n;
}

describe('DELETE owned logs reject a bad id before SQL', () => {
  const express = require('express');
  const request = require('supertest');
  const jwt = require('jsonwebtoken');
  const gate = express();
  gate.use(express.json());
  gate.use('/api', require('./api_server'));
  const token = `Bearer ${jwt.sign({ userId: '00000000-0000-4000-8000-000000000d01' }, process.env.JWT_SECRET || 'fitmunch-dev-secret')}`;

  it.each([
    '/api/meal-logs/abc',
    '/api/workout-logs/1.5',
    '/api/progress-logs/0',
    '/api/meal-logs/-1',
    '/api/workout-logs/2147483648',
    '/api/progress-logs/99999999999',
  ])('%s is 404', async (route) => {
    const res = await request(gate).delete(route).set('Authorization', token);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not found' });
  });

  it('a digits-only id inside int32 is accepted and then asks for a session when none is sent', async () => {
    const res = await request(gate).delete('/api/meal-logs/2147483647');
    expect(res.status).toBe(401);
  });
});

maybe('DELETE owned logs (real SQL)', () => {
  it.each(TABLES)('(a) %s: own log delete is 200 and the row is gone', async (route, table, sql) => {
    const id = await insert(sql, U1);
    const res = await request(app).delete(`/api/${route}/${id}`).set('Authorization', auth(U1)).send({ userId: U2 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true });
    expect(await count(table, id)).toBe(0);
  });

  it.each(TABLES)('(b) %s: another user id is 404 and that row stays', async (route, table, sql) => {
    const id = await insert(sql, U2);
    const res = await request(app).delete(`/api/${route}/${id}`).set('Authorization', auth(U1)).send({ userId: U2 });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not found' });
    expect(await count(table, id)).toBe(1);
    const owner = await pool.query(`select user_id from ${table} where id=$1`, [id]);
    expect(owner.rows[0].user_id).toBe(U2);
  });

  it.each(TABLES)('(c) %s: unauthenticated is 401 and the row stays', async (route, table, sql) => {
    const id = await insert(sql, U1);
    const res = await request(app).delete(`/api/${route}/${id}`);
    expect(res.status).toBe(401);
    expect(await count(table, id)).toBe(1);
  });

  it.each(TABLES)('(d) %s: a missing id is 404', async (route) => {
    const res = await request(app).delete(`/api/${route}/999999`).set('Authorization', auth(U1));
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not found' });
  });
});
